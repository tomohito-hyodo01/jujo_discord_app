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
  drafting       決まった順番で、リーダーが残りの参加者を1人ずつ指名する（毎巡同じ順番）
  done           全員の所属が決まった

参加した端末には合言葉（seat token）を渡し、seats に「参加者ID → 合言葉」で持つ。
指名はこの合言葉で本人の端末か確かめる。seats は画面には返さない（ルーターで外す）。

演出は「いつ始まったか」（*_at, サーバー時刻のミリ秒）をもとに各端末で再生する。
途中から開いた人も同じ場面から見られる。演出の長さは画面側（utils/teamDraft.ts）と揃える。
"""

import random
import time
from typing import Any, Dict, List, Optional

PHASES = ('lobby', 'leader_lottery', 'order_roulette', 'drafting', 'done')

MAX_PARTICIPANTS = 80
MAX_TEAMS = 12
MAX_NAME_LENGTH = 30

# 演出の開始までの待ち時間。全員の画面が次の状態を受け取るまでの猶予で、画面ではカウントダウンを出す
START_DELAY_MS = 3000


class DraftError(Exception):
    """利用者に見せる理由つきの失敗"""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


def now_ms() -> int:
    return int(time.time() * 1000)


def normalize_names(names: List[str]) -> List[str]:
    """前後の空白を除き、空欄と重複を落とす（順番は保つ）"""
    seen = set()
    result = []
    for raw in names or []:
        name = ' '.join(str(raw).split())
        if not name or name in seen:
            continue
        if len(name) > MAX_NAME_LENGTH:
            raise DraftError(f'名前が長すぎます（{MAX_NAME_LENGTH}文字まで）: {name}')
        seen.add(name)
        result.append(name)
    return result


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


def _add_participant(s: Dict[str, Any], raw_name: Any, token: Optional[str]) -> str:
    name = clean_name(raw_name)
    if any(p['name'] == name for p in s['participants']):
        raise DraftError(f'「{name}」さんはもう参加しています', status=409)
    if len(s['participants']) >= MAX_PARTICIPANTS:
        raise DraftError(f'参加者は{MAX_PARTICIPANTS}人までです')
    pid = f"p{s['next_pid']}"
    s['next_pid'] += 1
    s['participants'] = s['participants'] + [{'id': pid, 'name': name}]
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


def _clear_results(state: Dict[str, Any]) -> None:
    state['phase'] = 'lobby'
    state['leaders'] = []
    state['leader_lottery_at'] = None
    state['order'] = []
    state['order_roulette_at'] = None
    state['picks'] = []
    state['draft_started_at'] = None
    state['done_at'] = None


def total_picks(state: Dict[str, Any]) -> int:
    """リーダー以外の全員が指名されたら終わり"""
    return len(state['participants']) - state['team_count']


def current_leader(state: Dict[str, Any]) -> Optional[str]:
    """いま指名する番のリーダーID（ドラフト中でなければ None）"""
    if state['phase'] != 'drafting' or not state['order']:
        return None
    if len(state['picks']) >= total_picks(state):
        return None
    return state['order'][len(state['picks']) % len(state['order'])]


def available_ids(state: Dict[str, Any]) -> List[str]:
    taken = set(state['leaders']) | {p['player'] for p in state['picks']}
    return [p['id'] for p in state['participants'] if p['id'] not in taken]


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
        _add_participant(s, payload.get('name'), payload.get('token'))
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
        _add_participant(s, payload.get('name'), None)
        return s

    if action == 'remove':
        require_host()
        require_lobby('参加者を変えられるのは、くじ引きを始める前だけです')
        _remove_participant(s, payload.get('player'))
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
        s['leaders'] = rng.sample(s['leader_candidates'], s['team_count'])
        s['leader_lottery_at'] = now + START_DELAY_MS
        s['phase'] = 'leader_lottery'
        return s

    if action == 'start_roulette':
        require_host()
        if phase != 'leader_lottery':
            raise DraftError('リーダーが決まってから順番を決めます')
        order = list(s['leaders'])
        rng.shuffle(order)
        s['order'] = order
        s['order_roulette_at'] = now + START_DELAY_MS
        s['phase'] = 'order_roulette'
        return s

    if action == 'start_draft':
        require_host()
        if phase != 'order_roulette':
            raise DraftError('順番が決まってからドラフトを始めます')
        s['draft_started_at'] = now
        s['phase'] = 'drafting'
        return s

    if action == 'pick':
        if phase != 'drafting':
            raise DraftError('いまは指名できません')
        # 画面の表示が古いまま押されたときに、別の巡の指名として入らないようにする。
        # 番の判定より先に見て、二重に押したときも「先に入った」と伝える
        expected = payload.get('pick_index')
        if expected is not None and int(expected) != len(s['picks']):
            raise DraftError('ほかの指名が先に入りました。画面を確認してください', status=409)
        leader = current_leader(s)
        # 本人の端末（参加したときの合言葉）か、進行役だけが指名できる
        if not is_host and seat != leader:
            raise DraftError('あなたの指名の番ではありません', status=403)
        player = payload.get('player')
        if player not in available_ids(s):
            raise DraftError('その人はもう指名されています', status=409)
        index = len(s['picks'])
        s['picks'] = s['picks'] + [{
            'leader': leader,
            'player': player,
            'round': index // s['team_count'] + 1,
            'at': now,
        }]
        if len(s['picks']) >= total_picks(s):
            s['phase'] = 'done'
            s['done_at'] = now
        return s

    if action == 'undo':
        require_host()
        if phase not in ('drafting', 'done') or not s['picks']:
            raise DraftError('取り消せる指名がありません')
        s['picks'] = s['picks'][:-1]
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
