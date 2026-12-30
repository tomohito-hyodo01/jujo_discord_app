#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
チーム分けドラフト（api/team_draft_logic.py）の進行を確認する

DB には接続せず、参加受付→くじ引き→順番決め→指名→チーム確定までを状態の変化で検証する。

実行:
    cd apps/tournament_activity/backend
    python test_team_draft.py
"""

import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, 'reconfigure'):
        _stream.reconfigure(encoding='utf-8', errors='replace')

from api import team_draft_logic as L  # noqa: E402

_failures = []


def check(label, actual, expected):
    if actual == expected:
        print(f"  ✅ {label}")
    else:
        _failures.append(f"{label}\n     actual  : {actual!r}\n     expected: {expected!r}")
        print(f"  ❌ {label}")


def raises(label, fn, status=None):
    try:
        fn()
    except L.DraftError as e:
        if status is None or e.status == status:
            print(f"  ✅ {label}（{e.message}）")
            return
        _failures.append(f"{label}: status {e.status} != {status}")
        print(f"  ❌ {label}")
        return
    _failures.append(f"{label}: 例外が出なかった")
    print(f"  ❌ {label}")


def seat_of(state, token):
    return next((pid for pid, t in state['seats'].items() if t == token), None)


def join_all(state, count, positions=None):
    """count 人が自分の端末で参加する。合言葉は tok{i}。ポジションは前衛・後衛を交互（positions で指定も可）"""
    for i in range(1, count + 1):
        pos = positions[i - 1] if positions else ('front' if i % 2 else 'back')
        state = L.apply_action(state, 'join', is_host=False, payload={'name': f'選手{i:02d}', 'token': f'tok{i}', 'position': pos})
    return state


def pair_ids(s):
    """まだ指名されていないペアの1組目（pick に渡す player）"""
    return {'player': L.open_pairs(s)[0][0]}


def lottery_all(s):
    """進行役がリーダー抽選を最後まで進める"""
    while len(s['lottery_steps']) < s['team_count']:
        s = L.apply_action(s, 'next_lottery', is_host=True)
    return s


def roulette_all(s):
    while len(s['roulette_steps']) < s['team_count'] - 1:
        s = L.apply_action(s, 'next_roulette', is_host=True)
    return s


def reveal_all(s):
    """進行役が1巡目の一斉公開を最後までめくる"""
    while L.reveal_pending(s):
        s = L.apply_action(s, 'next_reveal', is_host=True)
    return s


def to_draft(s, rng):
    s = lottery_all(L.apply_action(s, 'start_lottery', is_host=True, rng=rng))
    s = roulette_all(L.apply_action(s, 'start_roulette', is_host=True, rng=rng))
    return L.apply_action(s, 'start_draft', is_host=True)


print('作成と参加受付')
s = L.new_state('', 6)
check('参加者0人で作れる', (s['phase'], s['participants'], s['title']), ('lobby', [], 'チーム分けドラフト'))
raises('チーム数の範囲外は作れない', lambda: L.new_state('', 1))
s = L.apply_action(s, 'join', is_host=False, payload={'name': '  選手01 ', 'token': 'tok1', 'position': 'front'})
check('名前の前後の空白を除いて参加', s['participants'], [{'id': 'p1', 'name': '選手01', 'position': 'front'}])
check('参加した端末の合言葉を覚える', seat_of(s, 'tok1'), 'p1')
check('参加者は最初からリーダー候補', s['leader_candidates'], ['p1'])
raises('同じ名前では参加できない', lambda: L.apply_action(s, 'join', is_host=False, payload={'name': '選手01', 'token': 'x', 'position': 'front'}), status=409)
raises('参加済みの端末からもう1人は参加できない', lambda: L.apply_action(s, 'join', is_host=False, seat='p1', payload={'name': '別人', 'token': 'x', 'position': 'back'}), status=409)
raises('前衛か後衛を選ばないと参加できない', lambda: L.apply_action(s, 'join', is_host=False, payload={'name': 'ポジションなし', 'token': 'x'}))
raises('前衛・後衛以外は選べない', lambda: L.apply_action(s, 'join', is_host=False, payload={'name': 'ポジション不正', 'token': 'x', 'position': 'mid'}))
raises('名前が空だと参加できない', lambda: L.apply_action(s, 'join', is_host=False, payload={'name': '  ', 'token': 'x', 'position': 'back'}))
s = L.apply_action(s, 'set_position', is_host=False, seat='p1', payload={'player': 'p1', 'position': 'back'})
check('本人は自分の前衛・後衛を変えられる', s['participants'][0]['position'], 'back')
s = L.apply_action(s, 'set_position', is_host=True, payload={'player': 'p1', 'position': 'front'})
check('進行役はだれの前衛・後衛でも変えられる', s['participants'][0]['position'], 'front')
raises('ほかの人の前衛・後衛は変えられない', lambda: L.apply_action(s, 'set_position', is_host=False, seat='p9', payload={'player': 'p1', 'position': 'back'}), status=403)
s = L.apply_action(s, 'set_photo', is_host=False, seat='p1', payload={'player': 'p1', 'photo': 123})
check('本人は写真を登録できる（版の番号が入る）', s['participants'][0]['photo'], 123)
raises('ほかの人の写真は登録できない', lambda: L.apply_action(s, 'set_photo', is_host=False, seat='p9', payload={'player': 'p1', 'photo': 5}), status=403)
s = L.apply_action(s, 'set_photo', is_host=True, payload={'player': 'p1', 'photo': None})
check('進行役は写真を外せる', 'photo' in s['participants'][0], False)
raises('前衛・後衛以外にはできない', lambda: L.apply_action(s, 'set_position', is_host=True, payload={'player': 'p1', 'position': 'x'}))
s = L.apply_action(s, 'leave', is_host=False, seat='p1')
check('参加をやめると一覧と候補と合言葉から消える', (s['participants'], s['leader_candidates'], s['seats']), ([], [], {}))
raises('参加していない端末はやめられない', lambda: L.apply_action(s, 'leave', is_host=False), status=403)

print('進行役の操作')
s = join_all(L.new_state('春', 6), 11)
raises('進行役でなければ代わりに追加できない', lambda: L.apply_action(s, 'add', is_host=False, payload={'name': '代理', 'position': 'back'}), status=403)
s = L.apply_action(s, 'add', is_host=True, payload={'name': 'スマホなし', 'position': 'back'})
check('代わりに追加した人は合言葉なし', (s['participants'][-1]['id'], 'p12' in s['seats']), ('p12', False))
s = L.apply_action(s, 'set_candidate', is_host=True, payload={'player': 'p12', 'on': False})
check('リーダー候補から外せる', 'p12' in s['leader_candidates'], False)
s = L.apply_action(s, 'set_candidate', is_host=True, payload={'player': 'p12', 'on': True})
check('戻すと参加順の位置に入る', s['leader_candidates'][-1], 'p12')
s = L.apply_action(s, 'remove', is_host=True, payload={'player': 'p3'})
check('進行役は参加者を外せる', ('p3' in [p['id'] for p in s['participants']], 'p3' in s['seats']), (False, False))
s = L.apply_action(s, 'join', is_host=False, payload={'name': '選手03', 'token': 'tok3b', 'position': 'front'})
check('外した人が入り直すと新しいID', seat_of(s, 'tok3b'), 'p13')
s = L.apply_action(s, 'configure', is_host=True, payload={'title': '秋の団体戦', 'team_count': 4})
check('題名とチーム数を変えられる', (s['title'], s['team_count']), ('秋の団体戦', 4))
raises('進行役でなければ設定を変えられない', lambda: L.apply_action(s, 'configure', is_host=False, payload={'team_count': 2}), status=403)

print('開始の条件')
few = join_all(L.new_state('', 6), 11)
raises('参加者がチーム数×2未満だと始められない', lambda: L.apply_action(few, 'start_lottery', is_host=True))
few = L.apply_action(few, 'join', is_host=False, payload={'name': '12人目', 'token': 't12', 'position': 'back'})
for pid in ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']:
    few = L.apply_action(few, 'set_candidate', is_host=True, payload={'player': pid, 'on': False})
raises('リーダー候補がチーム数未満だと始められない', lambda: L.apply_action(few, 'start_lottery', is_host=True))

print('くじ引きと順番決め')
rng = random.Random(1)
s = join_all(L.new_state('', 6), 35)
s = L.apply_action(s, 'add', is_host=True, payload={'name': 'スマホなし', 'position': 'back'})
raises('進行役でなければ始められない', lambda: L.apply_action(s, 'start_lottery', is_host=False), status=403)
s = L.apply_action(s, 'start_lottery', is_host=True, now=1000, rng=rng)
check('リーダーは6人で重複なし', len(set(s['leaders'])), 6)
check('演出の開始は少し後', s['leader_lottery_at'], 1000 + L.START_DELAY_MS)
raises('抽選が始まったら参加できない', lambda: L.apply_action(s, 'join', is_host=False, payload={'name': '遅刻', 'token': 'x', 'position': 'front'}))
raises('抽選が始まったら参加をやめられない', lambda: L.apply_action(s, 'leave', is_host=False, seat='p1'))
check('1人目はすぐ回す', s['lottery_steps'], [1000 + L.START_DELAY_MS])
raises('抽選が終わる前はルーレットに進めない', lambda: L.apply_action(s, 'start_roulette', is_host=True, rng=rng))
raises('参加者は抽選を進められない', lambda: L.apply_action(s, 'next_lottery', is_host=False), status=403)
raises('二重に押しても2人分は進まない', lambda: L.apply_action(s, 'next_lottery', is_host=True, payload={'step': 2}), status=409)
s = L.apply_action(s, 'next_lottery', is_host=True, payload={'step': 1}, now=9000)
check('2人目は押した少し後に回す', s['lottery_steps'][-1], 9000 + L.STEP_DELAY_MS)
s = lottery_all(s)
raises('6人そろったらもう回せない', lambda: L.apply_action(s, 'next_lottery', is_host=True), status=409)
s = L.apply_action(s, 'start_roulette', is_host=True, now=2000, rng=rng)
check('順番はリーダー6人の並べ替え', sorted(s['order']), sorted(s['leaders']))
raises('ルーレットが終わる前はドラフトを始められない', lambda: L.apply_action(s, 'start_draft', is_host=True))
s = roulette_all(s)
check('ルーレットは5回（最後の1人は回さない）', len(s['roulette_steps']), 5)
raises('5回回したらもう回せない', lambda: L.apply_action(s, 'next_roulette', is_host=True), status=409)
s = L.apply_action(s, 'start_draft', is_host=True, now=3000)
check('1巡目は同時指名なので、番のリーダーはいない', L.current_leader(s), None)
check('1巡目はリーダー全員が指名する', L.pending_bidders(s), s['order'])

print('1巡目（同時指名）')
o = s['order']
pool = L.available_ids(s)
check('指名できるのはリーダー以外の30人', len(pool), 30)
raises('1巡目は1人ずつの指名はできない', lambda: L.apply_action(s, 'pick', is_host=True, payload={'player': pool[0]}))
raises('参加していない端末からは指名できない', lambda: L.apply_action(s, 'bid', is_host=False, payload={'player': pool[0]}), status=403)
raises('リーダーでない参加者は指名できない', lambda: L.apply_action(s, 'bid', is_host=False, seat=pool[5], payload={'player': pool[0]}), status=403)
raises('リーダーは指名できない', lambda: L.apply_action(s, 'bid', is_host=False, seat=o[0], payload={'player': o[1]}), status=409)
# o0 と o1 と o2 が pool0 で重複、o3 は pool1、o4 は pool2、o5 は進行役が代わりに pool3
s = L.apply_action(s, 'bid', is_host=False, seat=o[0], payload={'player': pool[9], 'attempt': 0}, now=4000)
s = L.apply_action(s, 'bid', is_host=False, seat=o[0], payload={'player': pool[0], 'attempt': 0}, now=4000)
check('そろう前は出し直せる', s['bids'][o[0]], pool[0])
for lid, pl in ((o[1], pool[0]), (o[2], pool[0]), (o[3], pool[1]), (o[4], pool[2])):
    s = L.apply_action(s, 'bid', is_host=False, seat=lid, payload={'player': pl}, now=4000)
check('そろうまでは公開しない', (len(s['r1_events']), len(s['picks'])), (0, 0))
raises('古い回への指名は弾く', lambda: L.apply_action(s, 'bid', is_host=True, payload={'leader': o[5], 'player': pool[3], 'attempt': 1}), status=409)
s = L.apply_action(s, 'bid', is_host=True, payload={'leader': o[5], 'player': pool[3]}, now=5000, rng=random.Random(3))
ev = s['r1_events'][-1]
check('全員そろうと結果が決まる（公開は進行役がめくる）', (ev['attempt'], ev['at'], s['bids'], ev['steps']), (1, 5000, {}, []))
check('公開には全員の指名が入る', [e['leader'] for e in ev['bids']], o)
check('重複は1件で3チームが競合', [(c['player'], c['leaders']) for c in ev['contests']], [(pool[0], o[:3])])
win = ev['contests'][0]['winner']
losers = [l for l in o[:3] if l != win]
check('くじの勝者と単独指名が確定', sorted(p['leader'] for p in s['picks']), sorted([win, o[3], o[4], o[5]]))
check('外れた2人が再指名に回る', L.pending_bidders(s), losers)
raises('めくり終わるまでは再指名できない', lambda: L.apply_action(s, 'bid', is_host=False, seat=losers[0], payload={'player': pool[4]}), status=409)
raises('参加者はめくれない', lambda: L.apply_action(s, 'next_reveal', is_host=False), status=403)
check('押す回数は6枚＋くじ1件', L.reveal_step_count(ev), 7)
s = L.apply_action(s, 'next_reveal', is_host=True, payload={'step': 0}, now=6000)
check('1枚目は押した少し後にめくる', s['r1_events'][-1]['steps'], [6000 + L.STEP_DELAY_MS])
raises('二重に押しても2枚はめくれない', lambda: L.apply_action(s, 'next_reveal', is_host=True, payload={'step': 0}), status=409)
s = reveal_all(s)
check('めくり終わった', (L.reveal_pending(s), len(s['r1_events'][-1]['steps'])), (False, 7))
raises('もうめくるものはない', lambda: L.apply_action(s, 'next_reveal', is_host=True), status=409)
raises('確定した人はもう指名できない', lambda: L.apply_action(s, 'bid', is_host=False, seat=o[3], payload={'player': pool[4]}), status=403)
# 外れ1位でも重複 → もう一度くじ
s = L.apply_action(s, 'bid', is_host=False, seat=losers[0], payload={'player': pool[4]}, now=20000)
s = L.apply_action(s, 'bid', is_host=False, seat=losers[1], payload={'player': pool[4]}, now=20000, rng=random.Random(1))
check('外れ1位で重複すると、またくじ', len(s['r1_events'][-1]['contests']), 1)
s = reveal_all(s)
last = L.pending_bidders(s)
check('残りは1人', len(last), 1)
s = L.apply_action(s, 'undo', is_host=True)
check('取り消すと直前の公開をやり直せる', (len(s['r1_events']), L.pending_bidders(s)), (1, losers))
s = L.apply_action(s, 'bid', is_host=False, seat=losers[0], payload={'player': pool[4]}, now=20000)
s = L.apply_action(s, 'bid', is_host=False, seat=losers[1], payload={'player': pool[5]}, now=20000)
raises('めくり終わるまでは2巡目の指名もできない', lambda: L.apply_action(s, 'bid', is_host=True, payload={'leader': o[0], 'player': L.available_ids(s)[0]}), status=409)
s = reveal_all(s)
check('1巡目が終わると2巡目も全員同時', (L.current_sim_round(s), L.pending_bidders(s), L.current_leader(s)), (2, o, None))
check('同時指名は3巡目まで', L.sim_rounds(s), 3)
losses1 = L.loss_counts(s)
# 3チーム競合で2人外れ、外れ1位の重複は取り消したので、外れは2人が1回ずつ
check('1巡目の外れの数', sorted(losses1.values(), reverse=True), [1, 1, 0, 0, 0, 0])

def bid_round(s, plan, now=50000, rng=None):
    """plan: リーダー → 選手 を全員分出して、めくり終える"""
    for lid, pl in plan.items():
        s = L.apply_action(s, 'bid', is_host=True, payload={'leader': lid, 'player': pl}, now=now, rng=rng)
    return reveal_all(s)

print('2巡目（全員同時・外れ2位）')
pool = L.available_ids(s)
raises('同時指名の巡では1人ずつの指名はできない', lambda: L.apply_action(s, 'pick', is_host=True, payload={'player': pool[0]}))
# o[3] と o[4] が pool0 で重複、ほかは別々
s = bid_round(s, {o[0]: pool[1], o[1]: pool[2], o[2]: pool[3], o[3]: pool[0], o[4]: pool[0], o[5]: pool[4]}, rng=random.Random(2))
ev = s['r1_events'][-1]
check('2巡目の公開は round=2', (ev['round'], len(ev['contests'])), (2, 1))
r2_loser = [l for l in (o[3], o[4]) if l != ev['contests'][0]['winner']][0]
check('外れた1人が再指名（外れ2位）', L.pending_bidders(s), [r2_loser])
s = bid_round(s, {r2_loser: L.available_ids(s)[0]})
check('2巡目の指名は round=2 で入る', sum(1 for p in s['picks'] if p['round'] == 2), 6)
check('次は3巡目も全員同時', (L.current_sim_round(s), L.pending_bidders(s)), (3, o))

print('3巡目（全員同時）と4巡目以降（外れが多い順）')
pool = L.available_ids(s)
s = bid_round(s, {lid: pool[i] for i, lid in enumerate(o)})
check('3巡目が終わると同時指名は終わり', (L.sim_done(s), L.pending_bidders(s)), (True, []))
raises('同時指名が終わったら bid はできない', lambda: L.apply_action(s, 'bid', is_host=True, payload={'leader': o[0], 'player': L.available_ids(s)[0]}), status=409)
losses = L.loss_counts(s)
prio = L.priority_order(s)
check('外れが多い順（同じならルーレット順）', prio, sorted(o, key=lambda l: (-losses[l], o.index(l))))
check('いちばん外れたチームが4巡目の最初', L.current_leader(s), prio[0])
first, second = prio[0], prio[1]
raises('ペアを組む前は指名できない', lambda: L.apply_action(s, 'pick', is_host=True, payload={'player': L.available_ids(s)[0]}), status=409)
raises('進行役でなければペアを組めない', lambda: L.apply_action(s, 'make_pairs', is_host=False), status=403)
s = L.apply_action(s, 'make_pairs', is_host=True, now=59000, rng=random.Random(3))
raises('ペアは1回だけ組む', lambda: L.apply_action(s, 'make_pairs', is_host=True), status=409)
pairs = s['pairs']
check('残り12人が6組のペアになる', sorted(len(p) for p in pairs), [2] * 6)
check('残りの全員がどれかのペアに入る', sorted(x for p in pairs for x in p), sorted(L.available_ids(s)))
check('どのペアも前衛・後衛の順', {tuple(L.position_of(s, x) for x in p) for p in pairs}, {('front', 'back')})
check('ペア分けの時刻が入る', s['pairing_at'], 59000)
# ペアの並びはくじで変わる
other = L.apply_action(s, 'undo', is_host=True)
check('まだ指名が無ければ、取り消すとペア分けが消える', (other['pairs'], other['pairing_at']), ([], None))
other = L.apply_action(other, 'make_pairs', is_host=True, rng=random.Random(99))
check('組み合わせはランダム', other['pairs'] != pairs, True)
p0 = pairs[0]
raises('番でない人の端末からは指名できない', lambda: L.apply_action(s, 'pick', is_host=False, seat=second, payload={'player': p0[0]}), status=403)
raises('古い画面からの指名は弾く', lambda: L.apply_action(s, 'pick', is_host=False, seat=first, payload={'player': p0[0], 'pick_index': 3}), status=409)
raises('ペアに入っていない人は指名できない', lambda: L.apply_action(s, 'pick', is_host=False, seat=first, payload={'player': first}), status=409)
# ペアのどちらのIDを渡しても、そのペアの2人が入る
s = L.apply_action(s, 'pick', is_host=False, seat=first, payload={'player': p0[1], 'pick_index': 18}, now=60000)
last2 = s['picks'][-2:]
check('ペアの2人が同じ番として4巡目に入る', [(p['player'], p['leader'], p['round'], p['turn']) for p in last2], [(p0[0], first, 4, 0), (p0[1], first, 4, 0)])
check('次は2番目のチーム', L.current_leader(s), second)
raises('指名済みのペアは指名できない', lambda: L.apply_action(s, 'pick', is_host=False, seat=second, payload={'player': p0[0]}), status=409)
s = L.apply_action(s, 'pick', is_host=True, payload=pair_ids(s), now=61000)
check('進行役は代わりに指名できる', s['picks'][-1]['leader'], second)
s = L.apply_action(s, 'undo', is_host=True)
check('取り消すとペアの2人とも戻り、同じ番に戻る', (len(s['picks']), L.current_leader(s), len(L.open_pairs(s))), (20, second, 5))
turn_leaders = []
while s['phase'] == 'drafting':
    turn_leaders.append(L.current_leader(s))
    s = L.apply_action(s, 'pick', is_host=True, payload=pair_ids(s), now=70000)
check('30人指名で終わる', (s['phase'], len(s['picks'])), ('done', 30))
check('番は外れが多い順にまわる', turn_leaders, prio[1:6])
check('6チームとも5人', [len(t['members']) for t in L.teams_of(s)], [5, 5, 5, 5, 5, 5])
s = L.apply_action(s, 'undo', is_host=True)
check('確定後も取り消せる', (s['phase'], s['done_at']), ('drafting', None))

print('参加のパスコード')
s = join_all(L.new_state('', 2), 2)
raises('進行役でなければパスコードを決められない', lambda: L.apply_action(s, 'set_passcode', is_host=False, payload={'passcode': '1234'}), status=403)
s = L.apply_action(s, 'set_passcode', is_host=True, payload={'passcode': ' 1234 '})
check('前後の空白は除く', s['passcode'], '1234')
raises('パスコードが無いと参加できない', lambda: L.apply_action(s, 'join', is_host=False, payload={'name': 'x', 'token': 't', 'position': 'front'}), status=403)
raises('パスコードが違うと参加できない', lambda: L.apply_action(s, 'join', is_host=False, payload={'name': 'x', 'token': 't', 'position': 'front', 'passcode': '9999'}), status=403)
s = L.apply_action(s, 'join', is_host=False, payload={'name': 'x', 'token': 't', 'position': 'front', 'passcode': '1234'})
check('パスコードが合えば参加できる', len(s['participants']), 3)
s = L.apply_action(s, 'add', is_host=True, payload={'name': '代理', 'position': 'back'})
check('進行役が代わりに追加するときは要らない', len(s['participants']), 4)
s = L.apply_action(s, 'set_passcode', is_host=True, payload={'passcode': ''})
s = L.apply_action(s, 'join', is_host=False, payload={'name': 'y', 'token': 't2', 'position': 'front'})
check('空にすると、だれでも参加できる', len(s['participants']), 5)

print('参加者の名前を変える')
s = join_all(L.new_state('', 2), 4)
s = L.apply_action(s, 'rename_player', is_host=False, seat='p2', payload={'player': 'p2', 'name': ' 新しい 名前 '})
check('本人が変えられる', [p['name'] for p in s['participants'] if p['id'] == 'p2'][0], '新しい 名前')
raises('ほかの人の名前は変えられない', lambda: L.apply_action(s, 'rename_player', is_host=False, seat='p2', payload={'player': 'p3', 'name': 'x'}), status=403)
raises('同じ名前の人がいると変えられない', lambda: L.apply_action(s, 'rename_player', is_host=True, payload={'player': 'p3', 'name': '選手01'}), status=409)
s = to_draft(s, rng)
s = L.apply_action(s, 'rename_player', is_host=True, payload={'player': 'p4', 'name': '進行役が変えた'})
check('ドラフト中でも進行役が変えられる', [p['name'] for p in s['participants'] if p['id'] == 'p4'][0], '進行役が変えた')

print('事前に決めておくペア（余ったらペアにする）')
s = join_all(L.new_state('', 2), 10)
raises('進行役でなければ登録できない', lambda: L.apply_action(s, 'add_preset_pair', is_host=False, payload={'player': 'p3', 'player2': 'p5'}), status=403)
s = L.apply_action(s, 'add_preset_pair', is_host=True, payload={'player': 'p3', 'player2': 'p5'})
s = L.apply_action(s, 'add_preset_pair', is_host=True, payload={'player': 'p4', 'player2': 'p6'})
s = L.apply_action(s, 'add_preset_pair', is_host=True, payload={'player': 'p8', 'player2': 'p7'})
raises('同じ人を2つのペアには入れられない', lambda: L.apply_action(s, 'add_preset_pair', is_host=True, payload={'player': 'p3', 'player2': 'p9'}), status=409)
raises('同じ人どうしはペアにできない', lambda: L.apply_action(s, 'add_preset_pair', is_host=True, payload={'player': 'p9', 'player2': 'p9'}))
s = L.apply_action(s, 'remove_preset_pair', is_host=True, payload={'player': 'p6'})
check('ペアを消せる', s['preset_pairs'], [['p3', 'p5'], ['p8', 'p7']])
s = L.apply_action(s, 'add_preset_pair', is_host=True, payload={'player': 'p4', 'player2': 'p6'})
s = L.apply_action(s, 'remove', is_host=True, payload={'player': 'p8'})
check('参加者を外すと、その人のペアも消える', s['preset_pairs'], [['p3', 'p5'], ['p4', 'p6']])
s = L.apply_action(s, 'add', is_host=True, payload={'name': '追加', 'position': 'back'})
s = L.apply_action(s, 'add', is_host=True, payload={'name': '追加2', 'position': 'front'})
# リーダーは p1, p2 にして、同時指名（2チーム×3巡）で p3 を取る → p3-p5 のペアは使われない
s = {**s, 'leader_candidates': ['p1', 'p2']}
s = to_draft(s, rng)
o = s['order']
s = bid_round(s, {o[0]: 'p3', o[1]: 'p9'})
s = bid_round(s, {o[0]: 'p10', o[1]: 'p7'})
s = bid_round(s, {o[0]: 'p11', o[1]: 'p12'})
check('残り3人', sorted(L.available_ids(s)), ['p4', 'p5', 'p6'])
s = L.apply_action(s, 'make_pairs', is_host=True, rng=random.Random(4))
check('2人とも残ったペアはそのまま、片方が指名済みのペアは使わない', sorted(sorted(p) for p in s['pairs']), [['p4', 'p6'], ['p5']])
raises('ペアを組んだあとは登録できない', lambda: L.apply_action(s, 'add_preset_pair', is_host=True, payload={'player': 'p5', 'player2': 'p4'}))
s = L.apply_action(s, 'reset', is_host=True)
check('最初からにしても、決めておいたペアは残る', s['preset_pairs'], [['p3', 'p5'], ['p4', 'p6']])

print('前衛・後衛の数がそろわないとき')
s = to_draft(join_all(L.new_state('', 2), 13, ['back'] * 3 + ['front'] * 10), rng)
o = s['order']
for r in range(1, 4):
    av = L.available_ids(s)
    s = bid_round(s, {lid: av[i] for i, lid in enumerate(o)})
s = L.apply_action(s, 'make_pairs', is_host=True, rng=random.Random(1))
avail = L.available_ids(s)
n_back = sum(1 for a in avail if L.position_of(s, a) == 'back')
kinds = sorted(tuple(L.position_of(s, x) for x in p) for p in s['pairs'])
check('後衛の数だけ前衛・後衛のペアができ、余りは前衛どうし・最後は1人', kinds,
      sorted([('front', 'back')] * n_back + [('front', 'front')] * ((len(avail) - 2 * n_back) // 2) + [('front',)] * ((len(avail) - 2 * n_back) % 2)))
while s['phase'] == 'drafting':
    s = L.apply_action(s, 'pick', is_host=True, payload=pair_ids(s))
check('全員配って終わる', (s['phase'], len(s['picks'])), ('done', 11))

print('人数が割り切れないとき（必ずペアで取る）')
s = to_draft(join_all(L.new_state('', 6), 31), rng)
o = s['order']
for r in range(1, 4):
    av = L.available_ids(s)
    s = bid_round(s, {lid: av[i] for i, lid in enumerate(o)})
check('残り7人', len(L.available_ids(s)), 7)
s = L.apply_action(s, 'make_pairs', is_host=True, rng=random.Random(2))
check('3組のペアと1人', sorted(len(p) for p in s['pairs']), [1, 2, 2, 2])
while s['phase'] == 'drafting':
    s = L.apply_action(s, 'pick', is_host=True, payload=pair_ids(s))
check('25人を配って終わる', len(s['picks']), 25)

print('リーダーと同じ人数しかいないとき（同時指名は1巡だけ）')
s = to_draft(join_all(L.new_state('', 2), 4), rng)
av = L.available_ids(s)
s = L.apply_action(s, 'bid', is_host=True, payload={'leader': s['order'][0], 'player': av[0]}, now=1)
s = L.apply_action(s, 'bid', is_host=True, payload={'leader': s['order'][1], 'player': av[1]}, now=1)
check('同時指名は1巡だけ', L.sim_rounds(s), 1)
check('1巡目の公開で終わる', (s['phase'], s['done_at']), ('done', 1))
s = reveal_all(s)
check('終わったあとも最後までめくれる', L.reveal_pending(s), False)

print('やり直し')
s = L.apply_action(s, 'reset', is_host=True)
raises('受付が終わったら前衛・後衛は変えられない', lambda: L.apply_action({**s, 'phase': 'drafting'}, 'set_position', is_host=True, payload={'player': s['participants'][0]['id'], 'position': 'back'}))
check('受付に戻り結果が消える', (s['phase'], s['leaders'], s['picks'], s['r1_events'], s['lottery_steps'], s['roulette_steps']), ('lobby', [], [], [], [], []))
check('参加者と合言葉は残る', (len(s['participants']), len(s['seats'])), (4, 4))

print('前の版で作ったドラフト')
old = {k: v for k, v in join_all(L.new_state('', 6), 3).items() if k not in ('seats', 'next_pid')}
old = L.apply_action(old, 'join', is_host=False, payload={'name': '新人', 'token': 'tn', 'position': 'front'})
check('seats が無くても参加でき、IDが重ならない', old['participants'][-1]['id'], 'p4')

if _failures:
    print('\n失敗:')
    for f in _failures:
        print(' -', f)
    sys.exit(1)
print('\nすべて成功')
