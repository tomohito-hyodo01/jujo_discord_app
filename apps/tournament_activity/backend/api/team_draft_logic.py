#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
チーム分けドラフト（くじ引き）の進行ロジック

DBを使わない純粋な関数だけを置く。ルーター（api/routers/team_draft.py）は
状態(JSON)を読み、ここの apply_action で次の状態を作って保存する。

流れ:
  lobby          参加受付。参加者が自分の名前で参加し、進行役がリーダー候補を決める
  leader_lottery リーダーをくじで選ぶ。結果はサーバーで決め、画面は時刻に合わせて演出する
  order_roulette 指名の順番をルーレットで決める
  drafting       プロ野球のドラフトに近いやり方で指名する
                   1〜3巡目（SIM_ROUNDS）: 全リーダーが同時に指名し（bids）、そろったら一斉に公開する
                          （r1_events。名前は1巡目だけだった頃のまま。各回に round を持つ）。
                          被った選手はくじで交渉権を決め、外れたリーダーは再指名する（外れ1位・外れ2位…）。
                          その巡の全員が決まるまで繰り返す
                   4巡目以降: 同時指名が終わったら、進行役が残りの選手をランダムに前衛・後衛のペアにする
                          （make_pairs。前衛・後衛がそろわない余りは同じポジションどうし、最後の1人は1人のまま）。
                          そのあと1チームずつ、ペアを1組指名する（1回の番で2人）。
                          順番は、同時指名のくじで外れた回数が多いチームから。
                          同じ回数のチームどうしはルーレットで決めた順番。毎巡同じ順番
                          （ペアの2人は同じ turn を持つ。turn は同時指名のあとの番の通し番号）
  done           全員の所属が決まった

1巡目の指名（bids）は公開まで画面に返さない（ルーターで「指名済みのリーダー」だけにする）。

参加した端末には合言葉（seat token）を渡し、seats に「参加者ID → 合言葉」で持つ。
指名はこの合言葉で本人の端末か確かめる。seats は画面には返さない（ルーターで外す）。

演出は「いつ始まったか」（*_at, サーバー時刻のミリ秒）をもとに各端末で再生する。
途中から開いた人も同じ場面から見られる。演出の長さは画面側（utils/teamDraft.ts）と揃える。

リーダー抽選・指名順ルーレット・1巡目の一斉公開は、進行役がボタンを押すたびに1人分ずつ進める。
押した時刻を *_steps（リーダー抽選は lottery_steps、ルーレットは roulette_steps、
一斉公開は r1_events[].steps）に1つずつ足し、画面はその時刻から1人分の演出を再生する。
"""

import hmac
import random
import time
from typing import Any, Dict, List, Optional

PHASES = ('lobby', 'leader_lottery', 'order_roulette', 'drafting', 'done')

MAX_PARTICIPANTS = 80
MAX_TEAMS = 12
MAX_NAME_LENGTH = 30

# 参加者のポジション（前衛・後衛）。前の版で参加した人は None（どちらとしても扱う）
POSITIONS = ('front', 'back')
POSITION_LABEL = {'front': '前衛', 'back': '後衛'}

# 演出の開始までの待ち時間。全員の画面が次の状態を受け取るまでの猶予で、画面ではカウントダウンを出す
START_DELAY_MS = 3000
# 全リーダーが同時に指名する巡の数（参加者が少なく、全チームが指名できない巡は1人ずつにする）
SIM_ROUNDS = 3
# 2人目以降を進めたときの待ち時間。各端末がポーリング（1秒ごと）で受け取ってから一斉に動かすため
STEP_DELAY_MS = 1500


class DraftError(Exception):
    """利用者に見せる理由つきの失敗"""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


def now_ms() -> int:
    return int(time.time() * 1000)


def clean_title(title: Optional[str]) -> str:
    return ' '.join(str(title or '').split())[:60] or 'チーム分けドラフト'


def check_team_count(team_count: int) -> int:
    team_count = int(team_count)
    if team_count < 2 or team_count > MAX_TEAMS:
        raise DraftError(f'チーム数は2〜{MAX_TEAMS}にしてください')
    return team_count


def clean_name(raw: Any) -> str:
    name = ' '.join(str(raw or '').split())
    if not name:
        raise DraftError('名前を入れてください')
    if len(name) > MAX_NAME_LENGTH:
        raise DraftError(f'名前が長すぎます（{MAX_NAME_LENGTH}文字まで）')
    return name


MAX_PASSCODE_LENGTH = 20


def clean_passcode(raw: Any) -> str:
    """パスコードは前後の空白を除いた文字列。空なら設定しない（だれでも参加できる）"""
    code = str(raw or '').strip()
    if len(code) > MAX_PASSCODE_LENGTH:
        raise DraftError(f'パスコードが長すぎます（{MAX_PASSCODE_LENGTH}文字まで）')
    return code


def passcode_ok(state: Dict[str, Any], raw: Any) -> bool:
    """パスコードが設定されていなければ常に通す"""
    code = state.get('passcode') or ''
    return not code or hmac.compare_digest(str(raw or '').strip().encode(), code.encode())


def new_state(title: Optional[str], team_count: int) -> Dict[str, Any]:
    """参加者0人の受付中の状態を作る"""
    state = {
        'phase': 'lobby',
        'title': clean_title(title),
        'team_count': check_team_count(team_count),
        'participants': [],
        'leader_candidates': [],
        'seats': {},
        'next_pid': 1,
        # 進行役が事前に決めておくペア。2人とも最後まで残っていれば（余ったら）ペアにする
        'preset_pairs': [],
    }
    _clear_results(state)
    return state


def start_problems(state: Dict[str, Any]) -> List[str]:
    """抽選を始められない理由（画面にも同じ判定がある）"""
    T = state['team_count']
    n = len(state['participants'])
    problems = []
    if n < T * 2:
        problems.append(f'{T}チームに分けるには参加者が{T * 2}人以上必要です（いま{n}人）')
    if len(state['leader_candidates']) < T:
        problems.append(f'リーダー候補が{T}人以上必要です（いま{len(state["leader_candidates"])}人）')
    return problems


def clean_position(raw: Any) -> str:
    if raw not in POSITIONS:
        raise DraftError('前衛か後衛を選んでください')
    return raw


def _add_participant(s: Dict[str, Any], raw_name: Any, token: Optional[str], raw_position: Any = None) -> str:
    name = clean_name(raw_name)
    position = clean_position(raw_position)
    if any(p['name'] == name for p in s['participants']):
        raise DraftError(f'「{name}」さんはもう参加しています', status=409)
    if len(s['participants']) >= MAX_PARTICIPANTS:
        raise DraftError(f'参加者は{MAX_PARTICIPANTS}人までです')
    pid = f"p{s['next_pid']}"
    s['next_pid'] += 1
    s['participants'] = s['participants'] + [{'id': pid, 'name': name, 'position': position}]
    # 最初は全員リーダー候補にし、やらない人は進行役が外す
    s['leader_candidates'] = s['leader_candidates'] + [pid]
    if token:
        s['seats'] = {**s['seats'], pid: token}
    return pid


def _remove_participant(s: Dict[str, Any], pid: Any) -> None:
    if not any(p['id'] == pid for p in s['participants']):
        raise DraftError('その参加者は見つかりません', status=404)
    s['participants'] = [p for p in s['participants'] if p['id'] != pid]
    s['leader_candidates'] = [c for c in s['leader_candidates'] if c != pid]
    s['seats'] = {k: v for k, v in s['seats'].items() if k != pid}
    s['preset_pairs'] = [pp for pp in s.get('preset_pairs', []) if pid not in pp]


def _clear_results(state: Dict[str, Any]) -> None:
    state['phase'] = 'lobby'
    state['leaders'] = []
    state['leader_lottery_at'] = None
    state['lottery_steps'] = []
    state['order'] = []
    state['order_roulette_at'] = None
    state['roulette_steps'] = []
    state['picks'] = []
    state['bids'] = {}
    state['r1_events'] = []
    state['pairs'] = []
    state['pairing_at'] = None
    state['draft_started_at'] = None
    state['done_at'] = None


def total_picks(state: Dict[str, Any]) -> int:
    """リーダー以外の全員が指名されたら終わり"""
    return len(state['participants']) - state['team_count']


def sim_rounds(state: Dict[str, Any]) -> int:
    """同時指名にする巡の数。全チームが1人ずつ指名できる巡だけ（参加者が少なければ減らす）"""
    return min(SIM_ROUNDS, total_picks(state) // state['team_count'])


def current_sim_round(state: Dict[str, Any]) -> Optional[int]:
    """いま同時指名をしている巡（1から）。同時指名の巡が全部終わっていれば None"""
    T = state['team_count']
    for r in range(1, sim_rounds(state) + 1):
        if sum(1 for p in state['picks'] if p['round'] == r) < T:
            return r
    return None


def sim_done(state: Dict[str, Any]) -> bool:
    return current_sim_round(state) is None


def pending_bidders(state: Dict[str, Any]) -> List[str]:
    """いまの同時指名の巡で、指名がまだ決まっていないリーダー（指名順の並び）"""
    r = current_sim_round(state)
    if r is None:
        return []
    done = {p['leader'] for p in state['picks'] if p['round'] == r}
    return [lid for lid in (state['order'] or state['leaders']) if lid not in done]


def loss_counts(state: Dict[str, Any]) -> Dict[str, int]:
    """同時指名のくじで外れた回数（リーダーごと）"""
    counts = {lid: 0 for lid in state['leaders']}
    for e in state.get('r1_events') or []:
        for c in e['contests']:
            for lid in c['leaders']:
                if lid != c['winner']:
                    counts[lid] = counts.get(lid, 0) + 1
    return counts


def priority_order(state: Dict[str, Any]) -> List[str]:
    """1人ずつ指名する巡の順番。外れが多いチームから、同じならルーレットの順"""
    losses = loss_counts(state)
    order = state['order'] or state['leaders']
    return sorted(order, key=lambda lid: (-losses.get(lid, 0), order.index(lid)))


def sequential_leader(state: Dict[str, Any], k: int) -> str:
    """同時指名のあとの k 番目（0から）の指名をするリーダー。毎巡同じ順番"""
    prio = priority_order(state)
    return prio[k % len(prio)]


def turns_taken(state: Dict[str, Any]) -> int:
    """同時指名のあとに済んだ番の数（ペアは2人で1回）"""
    nsim = sim_rounds(state)
    seq = [p for p in state['picks'] if p['round'] > nsim]
    # turn を持たない指名（ペア指名ができる前の版）は1人1回として数える
    return len({p.get('turn', ('old', i)) for i, p in enumerate(seq)})


def current_leader(state: Dict[str, Any]) -> Optional[str]:
    """同時指名のあとで、いま指名する番のリーダーID（同時指名の間やドラフト中でなければ None）"""
    if state['phase'] != 'drafting' or not state['order']:
        return None
    if len(state['picks']) >= total_picks(state) or not sim_done(state):
        return None
    return sequential_leader(state, turns_taken(state))


def position_of(state: Dict[str, Any], pid: str) -> Optional[str]:
    return next((p.get('position') for p in state['participants'] if p['id'] == pid), None)


def make_pairs(state: Dict[str, Any], rng: random.Random) -> List[List[str]]:
    """残りの選手をランダムに前衛・後衛のペアにする。各ペアは前衛を先に並べる。

    前衛と後衛をそれぞれ混ぜて組み、足りない側はポジション未設定の人で埋める。
    それでも余った人は同じポジションどうしで組み、最後に1人残ればその人だけの組にする。
    進行役が事前に決めたペアは、2人とも残っていればそのまま使う（片方が指名済みなら使わない）。
    """
    avail = available_ids(state)
    presets = [list(pp) for pp in state.get('preset_pairs', []) if pp[0] in avail and pp[1] in avail]
    fixed = {pid for pp in presets for pid in pp}
    avail = [a for a in avail if a not in fixed]
    fronts = [a for a in avail if position_of(state, a) == 'front']
    backs = [a for a in avail if position_of(state, a) == 'back']
    free = [a for a in avail if position_of(state, a) not in ('front', 'back')]
    for group in (fronts, backs, free):
        rng.shuffle(group)
    pairs: List[List[str]] = []
    while fronts and backs:
        pairs.append([fronts.pop(), backs.pop()])
    while fronts and free:
        pairs.append([fronts.pop(), free.pop()])
    while backs and free:
        pairs.append([free.pop(), backs.pop()])
    rest = fronts + backs + free
    while len(rest) >= 2:
        pairs.append([rest.pop(), rest.pop()])
    if rest:
        pairs.append([rest.pop()])
    for a, b in presets:
        # 前衛を先に並べる（画面の並びと揃える）
        pairs.append([b, a] if position_of(state, a) == 'back' or position_of(state, b) == 'front' else [a, b])
    rng.shuffle(pairs)
    return pairs


def open_pairs(state: Dict[str, Any]) -> List[List[str]]:
    """まだ指名されていないペア"""
    taken = {p['player'] for p in state['picks']}
    return [pair for pair in state.get('pairs', []) if not any(pid in taken for pid in pair)]


def _resolve_round(s: Dict[str, Any], at: int, rng: random.Random) -> None:
    """そろった同時指名を公開する。被った選手はくじで交渉権を決め、外れた人は次の再指名に回す"""
    rnd = current_sim_round(s)
    bidders = pending_bidders(s)
    entries = [{'leader': lid, 'player': s['bids'][lid]} for lid in bidders]
    by_player: Dict[str, List[str]] = {}
    for e in entries:
        by_player.setdefault(e['player'], []).append(e['leader'])
    contests = []
    winners = {}
    for player, leaders in by_player.items():
        if len(leaders) == 1:
            winners[leaders[0]] = player
        else:
            win = rng.choice(leaders)
            winners[win] = player
            contests.append({'player': player, 'leaders': leaders, 'winner': win})
    s['picks'] = s['picks'] + [
        {'leader': lid, 'player': winners[lid], 'round': rnd, 'at': at} for lid in bidders if lid in winners
    ]
    s['r1_events'] = s['r1_events'] + [{
        'attempt': len(s['r1_events']) + 1,
        'round': rnd,
        'at': at,
        'bids': entries,
        'contests': contests,
        # 進行役が押すたびに、1チームずつめくり、続いて重複のくじを1件ずつ回す
        'steps': [],
    }]
    s['bids'] = {}


def available_ids(state: Dict[str, Any]) -> List[str]:
    taken = set(state['leaders']) | {p['player'] for p in state['picks']}
    return [p['id'] for p in state['participants'] if p['id'] not in taken]


def reveal_step_count(event: Dict[str, Any]) -> int:
    """一斉公開1回分で、進行役が押す回数（めくる枚数 + 重複のくじの件数）"""
    return len(event['bids']) + len(event['contests'])


def reveal_pending(state: Dict[str, Any]) -> bool:
    """1巡目の一斉公開で、まだめくり終わっていないものがあるか"""
    events = state.get('r1_events') or []
    return bool(events) and len(events[-1].get('steps', [])) < reveal_step_count(events[-1])


def _check_step(payload: Dict[str, Any], current: int) -> None:
    """二重に押したときに2人分進まないよう、画面が見ていた段階と合っているか確かめる"""
    expected = payload.get('step')
    if expected is not None and int(expected) != current:
        raise DraftError('もう進んでいます。画面を確認してください', status=409)


def apply_action(
    state: Dict[str, Any],
    action: str,
    *,
    is_host: bool,
    seat: Optional[str] = None,
    payload: Optional[Dict[str, Any]] = None,
    now: Optional[int] = None,
    rng: Optional[random.Random] = None,
) -> Dict[str, Any]:
    """操作を1つ適用した新しい状態を返す（引数の state は変えない）

    seat は操作した端末が参加している参加者ID（合言葉から判定したもの。参加していなければ None）。
    join のときは、ルーターが作った合言葉を payload['token'] に入れて渡す。
    """
    payload = payload or {}
    now = now if now is not None else now_ms()
    rng = rng or random.SystemRandom()
    s = {k: (list(v) if isinstance(v, list) else dict(v) if isinstance(v, dict) else v) for k, v in state.items()}
    # 参加受付ができる前に作ったドラフトには seats / next_pid が無いので補う
    s.setdefault('seats', {})
    # プロ野球式の1巡目ができる前に作ったドラフトには bids / r1_events が無いので補う
    s.setdefault('bids', {})
    s.setdefault('r1_events', [])
    # 進行役が1人ずつ進める形にする前のドラフトには *_steps が無いので補う
    s.setdefault('lottery_steps', [])
    s.setdefault('roulette_steps', [])
    # ペア指名ができる前のドラフトには pairs が無いので補う
    s.setdefault('pairs', [])
    s.setdefault('pairing_at', None)
    s.setdefault('preset_pairs', [])
    s['preset_pairs'] = [list(pp) for pp in s['preset_pairs']]
    s['pairs'] = [list(p) for p in s['pairs']]
    s['r1_events'] = [{**e, 'steps': list(e.get('steps', [])), 'round': e.get('round', 1)} for e in s['r1_events']]
    if 'next_pid' not in s:
        s['next_pid'] = max([int(p['id'][1:]) for p in s['participants'] if p['id'][1:].isdigit()] or [0]) + 1
    phase = s['phase']

    def require_host():
        if not is_host:
            raise DraftError('進行役の端末でだけ操作できます', status=403)

    def require_lobby(message: str):
        if phase != 'lobby':
            raise DraftError(message)

    if action == 'join':
        require_lobby('参加の受付は締め切りました')
        if seat:
            name = next((p['name'] for p in s['participants'] if p['id'] == seat), '')
            raise DraftError(f'この端末は「{name}」さんとして参加しています', status=409)
        if not passcode_ok(s, payload.get('passcode')):
            raise DraftError('パスコードが違います。進行役に確かめてください', status=403)
        _add_participant(s, payload.get('name'), payload.get('token'), payload.get('position'))
        return s

    if action == 'set_passcode':
        # 参加者用URLから参加するときのパスコード。空にすると外す（進行役が代わりに追加する人には要らない）
        require_host()
        s['passcode'] = clean_passcode(payload.get('passcode'))
        return s

    if action == 'leave':
        require_lobby('抽選が始まったので、参加をやめられません。進行役に伝えてください')
        if not seat:
            raise DraftError('この端末では参加していません', status=403)
        _remove_participant(s, seat)
        return s

    if action == 'add':
        # スマホを持っていない人などを、進行役が代わりに参加させる
        require_host()
        require_lobby('参加者を変えられるのは、くじ引きを始める前だけです')
        _add_participant(s, payload.get('name'), None, payload.get('position'))
        return s

    if action == 'remove':
        require_host()
        require_lobby('参加者を変えられるのは、くじ引きを始める前だけです')
        _remove_participant(s, payload.get('player'))
        return s

    if action == 'set_photo':
        # 顔写真を登録した印（写真そのものは別の表に置き、ここには版の番号だけ持つ）。本人か進行役だけ
        pid = payload.get('player')
        if not is_host and seat != pid:
            raise DraftError('自分の写真だけ登録できます', status=403)
        if not any(p['id'] == pid for p in s['participants']):
            raise DraftError('その参加者は見つかりません', status=404)
        photo = payload.get('photo')
        s['participants'] = [
            ({**p, 'photo': int(photo)} if photo else {k: v for k, v in p.items() if k != 'photo'}) if p['id'] == pid else p
            for p in s['participants']
        ]
        return s

    if action == 'add_preset_pair':
        # 事前に決めておくペア。ランダムでペアを組む前ならいつでも登録できる
        require_host()
        if s['pairs']:
            raise DraftError('ペアはもう組みました')
        a, b = payload.get('player'), payload.get('player2')
        ids = {p['id'] for p in s['participants']}
        if a not in ids or b not in ids:
            raise DraftError('その参加者は見つかりません', status=404)
        if a == b:
            raise DraftError('別の2人を選んでください')
        if any(a in pp or b in pp for pp in s['preset_pairs']):
            raise DraftError('その人はもうほかのペアに入っています', status=409)
        s['preset_pairs'] = s['preset_pairs'] + [[a, b]]
        return s

    if action == 'remove_preset_pair':
        require_host()
        pid = payload.get('player')
        s['preset_pairs'] = [pp for pp in s['preset_pairs'] if pid not in pp]
        return s

    if action == 'rename_player':
        # 参加者の名前を変える。本人の端末か進行役。どの段階でも変えられる
        pid = payload.get('player')
        if not is_host and seat != pid:
            raise DraftError('自分の名前だけ変えられます', status=403)
        if not any(p['id'] == pid for p in s['participants']):
            raise DraftError('その参加者は見つかりません', status=404)
        name = clean_name(payload.get('name'))
        if any(p['name'] == name and p['id'] != pid for p in s['participants']):
            raise DraftError(f'「{name}」さんはもう参加しています', status=409)
        s['participants'] = [{**p, 'name': name} if p['id'] == pid else p for p in s['participants']]
        return s

    if action == 'set_position':
        # 前衛・後衛を変える。本人の端末か進行役だけ。ペアを組む前の受付中だけ
        require_lobby('前衛・後衛を変えられるのは、くじ引きを始める前だけです')
        pid = payload.get('player')
        if not is_host and seat != pid:
            raise DraftError('自分の前衛・後衛だけ変えられます', status=403)
        if not any(p['id'] == pid for p in s['participants']):
            raise DraftError('その参加者は見つかりません', status=404)
        position = clean_position(payload.get('position'))
        s['participants'] = [{**p, 'position': position} if p['id'] == pid else p for p in s['participants']]
        return s

    if action == 'set_candidate':
        require_host()
        require_lobby('リーダー候補を変えられるのは、くじ引きを始める前だけです')
        pid = payload.get('player')
        if not any(p['id'] == pid for p in s['participants']):
            raise DraftError('その参加者は見つかりません', status=404)
        others = [c for c in s['leader_candidates'] if c != pid]
        # 参加順に並べておく（画面の並びと揃える）
        on = set(others) | ({pid} if payload.get('on') else set())
        s['leader_candidates'] = [p['id'] for p in s['participants'] if p['id'] in on]
        return s

    if action == 'configure':
        require_host()
        require_lobby('設定を変えられるのは、くじ引きを始める前だけです')
        if 'title' in payload:
            s['title'] = clean_title(payload.get('title'))
        if 'team_count' in payload:
            s['team_count'] = check_team_count(payload['team_count'])
        return s

    if action == 'start_lottery':
        require_host()
        if phase != 'lobby':
            raise DraftError('リーダーのくじ引きはもう始まっています')
        problems = start_problems(s)
        if problems:
            raise DraftError(problems[0])
        # 結果は最初に全員分決めておき、画面では進行役が押すたびに1人ずつ見せる。1人目はすぐ回す
        s['leaders'] = rng.sample(s['leader_candidates'], s['team_count'])
        s['leader_lottery_at'] = now + START_DELAY_MS
        s['lottery_steps'] = [now + START_DELAY_MS]
        s['phase'] = 'leader_lottery'
        return s

    if action == 'next_lottery':
        require_host()
        if phase != 'leader_lottery':
            raise DraftError('いまはリーダー抽選ではありません')
        if len(s['lottery_steps']) >= s['team_count']:
            raise DraftError('リーダーは全員決まりました', status=409)
        _check_step(payload, len(s['lottery_steps']))
        s['lottery_steps'] = s['lottery_steps'] + [now + STEP_DELAY_MS]
        return s

    if action == 'start_roulette':
        require_host()
        if phase != 'leader_lottery':
            raise DraftError('リーダーが決まってから順番を決めます')
        if len(s['lottery_steps']) < s['team_count']:
            raise DraftError('リーダー抽選がまだ終わっていません')
        order = list(s['leaders'])
        rng.shuffle(order)
        s['order'] = order
        s['order_roulette_at'] = now + START_DELAY_MS
        s['roulette_steps'] = [now + START_DELAY_MS]
        s['phase'] = 'order_roulette'
        return s

    if action == 'next_roulette':
        require_host()
        if phase != 'order_roulette':
            raise DraftError('いまは指名順ルーレットではありません')
        # 最後の1人は回さずに決まるので、回すのはチーム数-1回
        if len(s['roulette_steps']) >= s['team_count'] - 1:
            raise DraftError('指名順は全員決まりました', status=409)
        _check_step(payload, len(s['roulette_steps']))
        s['roulette_steps'] = s['roulette_steps'] + [now + STEP_DELAY_MS]
        return s

    if action == 'start_draft':
        require_host()
        if phase != 'order_roulette':
            raise DraftError('順番が決まってからドラフトを始めます')
        if len(s['roulette_steps']) < s['team_count'] - 1:
            raise DraftError('指名順ルーレットがまだ終わっていません')
        s['draft_started_at'] = now
        s['phase'] = 'drafting'
        return s

    if action == 'bid':
        # 同時指名（1〜3巡目）。全員そろうまで中身は公開しない。そろう前なら出し直せる
        if phase != 'drafting':
            raise DraftError('いまは指名できません')
        if sim_done(s):
            raise DraftError('全員同時に指名する巡は終わりました', status=409)
        if reveal_pending(s):
            raise DraftError('一斉公開が終わるまでお待ちください', status=409)
        attempt = payload.get('attempt')
        if attempt is not None and int(attempt) != len(s['r1_events']):
            raise DraftError('指名の公開が先に済みました。画面を確認してください', status=409)
        # 進行役は、端末を持っていないリーダーの代わりに指名できる
        leader = payload.get('leader') if is_host and payload.get('leader') else seat
        if leader not in pending_bidders(s):
            raise DraftError('あなたはいま指名できません', status=403)
        player = payload.get('player')
        if player not in available_ids(s):
            raise DraftError('その人はもう指名されています', status=409)
        s['bids'] = {**s['bids'], leader: player}
        if all(lid in s['bids'] for lid in pending_bidders(s)):
            # 結果はここで決めるが、公開は進行役が1枚ずつめくる（next_reveal）
            _resolve_round(s, now, rng)
            if len(s['picks']) >= total_picks(s):
                s['phase'] = 'done'
                s['done_at'] = s['r1_events'][-1]['at']
        return s

    if action == 'next_reveal':
        # 同時指名の一斉公開を1つ進める（1チームめくる、または重複のくじを1件回す）
        require_host()
        if phase not in ('drafting', 'done') or not reveal_pending(s):
            raise DraftError('めくる指名がありません', status=409)
        last = s['r1_events'][-1]
        _check_step(payload, len(last['steps']))
        s['r1_events'] = s['r1_events'][:-1] + [{**last, 'steps': last['steps'] + [now + STEP_DELAY_MS]}]
        return s

    if action == 'make_pairs':
        # 同時指名が終わったら、残りの選手をランダムにペアにする（全員の画面でシャッフルの演出が流れる）
        require_host()
        if phase != 'drafting' or not sim_done(s):
            raise DraftError('ペアは同時指名の巡が終わってから組みます')
        if reveal_pending(s):
            raise DraftError('一斉公開が終わるまでお待ちください', status=409)
        if s['pairs']:
            raise DraftError('ペアはもう組みました', status=409)
        s['pairs'] = make_pairs(s, rng)
        s['pairing_at'] = now
        return s

    if action == 'pick':
        if phase != 'drafting':
            raise DraftError('いまは指名できません')
        if not sim_done(s):
            raise DraftError(f'{current_sim_round(s)}巡目は全員が同時に指名します')
        if reveal_pending(s):
            raise DraftError('一斉公開が終わるまでお待ちください', status=409)
        if not s['pairs']:
            raise DraftError('進行役がペアを組むまでお待ちください', status=409)
        # 画面の表示が古いまま押されたときに、別の巡の指名として入らないようにする。
        # 番の判定より先に見て、二重に押したときも「先に入った」と伝える
        expected = payload.get('pick_index')
        if expected is not None and int(expected) != len(s['picks']):
            raise DraftError('ほかの指名が先に入りました。画面を確認してください', status=409)
        leader = current_leader(s)
        # 本人の端末（参加したときの合言葉）か、進行役だけが指名できる
        if not is_host and seat != leader:
            raise DraftError('あなたの指名の番ではありません', status=403)
        # ペアを1組指名する（player にはペアのだれか1人のIDを渡す）
        player = payload.get('player')
        chosen = next((pair for pair in open_pairs(s) if player in pair), None)
        if chosen is None:
            raise DraftError('そのペアはもう指名されています', status=409)
        turn = turns_taken(s)
        rnd = sim_rounds(s) + 1 + turn // s['team_count']
        s['picks'] = s['picks'] + [
            {'leader': leader, 'player': pid, 'round': rnd, 'turn': turn, 'at': now} for pid in chosen
        ]
        if len(s['picks']) >= total_picks(s):
            s['phase'] = 'done'
            s['done_at'] = now
        return s

    if action == 'undo':
        require_host()
        if phase not in ('drafting', 'done') or not (s['picks'] or s['bids']):
            raise DraftError('取り消せる指名がありません')
        if s['picks'] and s['picks'][-1]['round'] > sim_rounds(s):
            # 直前の番をまとめて取り消す（ペアなら2人とも）
            last = s['picks'][-1]
            if 'turn' in last:
                s['picks'] = [p for p in s['picks'] if not (p['round'] > sim_rounds(s) and p.get('turn') == last['turn'])]
            else:
                s['picks'] = s['picks'][:-1]
        elif s['pairs']:
            # まだだれもペアを指名していなければ、ペア分けを取り消す
            s['pairs'] = []
            s['pairing_at'] = None
        elif s['r1_events']:
            # 同時指名の巡は、直前の一斉公開をまるごと取り消して、その回の指名からやり直す
            last = s['r1_events'][-1]
            s['r1_events'] = s['r1_events'][:-1]
            s['picks'] = [p for p in s['picks'] if not (p['round'] == last['round'] and p['at'] == last['at'])]
            s['bids'] = {}
        else:
            s['bids'] = {}
        s['phase'] = 'drafting'
        s['done_at'] = None
        return s

    if action == 'reset':
        require_host()
        _clear_results(s)
        return s

    raise DraftError('不明な操作です')


def teams_of(state: Dict[str, Any]) -> List[Dict[str, Any]]:
    """リーダーごとのメンバー（指名順）。順番が決まっていればその順に並べる"""
    leaders = state['order'] or state['leaders']
    members = {lid: [] for lid in leaders}
    for p in state['picks']:
        members.setdefault(p['leader'], []).append(p['player'])
    return [{'leader': lid, 'members': members.get(lid, [])} for lid in leaders]
