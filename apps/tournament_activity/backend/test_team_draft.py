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


def join_all(state, count):
    """count 人が自分の端末で参加する。合言葉は tok{i}"""
    for i in range(1, count + 1):
        state = L.apply_action(state, 'join', is_host=False, payload={'name': f'選手{i:02d}', 'token': f'tok{i}'})
    return state


print('作成と参加受付')
s = L.new_state('', 6)
check('参加者0人で作れる', (s['phase'], s['participants'], s['title']), ('lobby', [], 'チーム分けドラフト'))
raises('チーム数の範囲外は作れない', lambda: L.new_state('', 1))
s = L.apply_action(s, 'join', is_host=False, payload={'name': '  選手01 ', 'token': 'tok1'})
check('名前の前後の空白を除いて参加', s['participants'], [{'id': 'p1', 'name': '選手01'}])
check('参加した端末の合言葉を覚える', seat_of(s, 'tok1'), 'p1')
check('参加者は最初からリーダー候補', s['leader_candidates'], ['p1'])
raises('同じ名前では参加できない', lambda: L.apply_action(s, 'join', is_host=False, payload={'name': '選手01', 'token': 'x'}), status=409)
raises('参加済みの端末からもう1人は参加できない', lambda: L.apply_action(s, 'join', is_host=False, seat='p1', payload={'name': '別人', 'token': 'x'}), status=409)
raises('名前が空だと参加できない', lambda: L.apply_action(s, 'join', is_host=False, payload={'name': '  ', 'token': 'x'}))
s = L.apply_action(s, 'leave', is_host=False, seat='p1')
check('参加をやめると一覧と候補と合言葉から消える', (s['participants'], s['leader_candidates'], s['seats']), ([], [], {}))
raises('参加していない端末はやめられない', lambda: L.apply_action(s, 'leave', is_host=False), status=403)

print('進行役の操作')
s = join_all(L.new_state('春', 6), 11)
raises('進行役でなければ代わりに追加できない', lambda: L.apply_action(s, 'add', is_host=False, payload={'name': '代理'}), status=403)
s = L.apply_action(s, 'add', is_host=True, payload={'name': 'スマホなし'})
check('代わりに追加した人は合言葉なし', (s['participants'][-1]['id'], 'p12' in s['seats']), ('p12', False))
s = L.apply_action(s, 'set_candidate', is_host=True, payload={'player': 'p12', 'on': False})
check('リーダー候補から外せる', 'p12' in s['leader_candidates'], False)
s = L.apply_action(s, 'set_candidate', is_host=True, payload={'player': 'p12', 'on': True})
check('戻すと参加順の位置に入る', s['leader_candidates'][-1], 'p12')
s = L.apply_action(s, 'remove', is_host=True, payload={'player': 'p3'})
check('進行役は参加者を外せる', ('p3' in [p['id'] for p in s['participants']], 'p3' in s['seats']), (False, False))
s = L.apply_action(s, 'join', is_host=False, payload={'name': '選手03', 'token': 'tok3b'})
check('外した人が入り直すと新しいID', seat_of(s, 'tok3b'), 'p13')
s = L.apply_action(s, 'configure', is_host=True, payload={'title': '秋の団体戦', 'team_count': 4})
check('題名とチーム数を変えられる', (s['title'], s['team_count']), ('秋の団体戦', 4))
raises('進行役でなければ設定を変えられない', lambda: L.apply_action(s, 'configure', is_host=False, payload={'team_count': 2}), status=403)

print('開始の条件')
few = join_all(L.new_state('', 6), 11)
raises('参加者がチーム数×2未満だと始められない', lambda: L.apply_action(few, 'start_lottery', is_host=True))
few = L.apply_action(few, 'join', is_host=False, payload={'name': '12人目', 'token': 't12'})
for pid in ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']:
    few = L.apply_action(few, 'set_candidate', is_host=True, payload={'player': pid, 'on': False})
raises('リーダー候補がチーム数未満だと始められない', lambda: L.apply_action(few, 'start_lottery', is_host=True))

print('くじ引きと順番決め')
rng = random.Random(1)
s = join_all(L.new_state('', 6), 35)
s = L.apply_action(s, 'add', is_host=True, payload={'name': 'スマホなし'})
raises('進行役でなければ始められない', lambda: L.apply_action(s, 'start_lottery', is_host=False), status=403)
s = L.apply_action(s, 'start_lottery', is_host=True, now=1000, rng=rng)
check('リーダーは6人で重複なし', len(set(s['leaders'])), 6)
check('演出の開始は少し後', s['leader_lottery_at'], 1000 + L.START_DELAY_MS)
raises('抽選が始まったら参加できない', lambda: L.apply_action(s, 'join', is_host=False, payload={'name': '遅刻', 'token': 'x'}))
raises('抽選が始まったら参加をやめられない', lambda: L.apply_action(s, 'leave', is_host=False, seat='p1'))
s = L.apply_action(s, 'start_roulette', is_host=True, now=2000, rng=rng)
check('順番はリーダー6人の並べ替え', sorted(s['order']), sorted(s['leaders']))
s = L.apply_action(s, 'start_draft', is_host=True, now=3000)
check('最初はルーレット1番のリーダー', L.current_leader(s), s['order'][0])

print('指名')
first = L.current_leader(s)
second = s['order'][1]
pool = L.available_ids(s)
check('指名できるのはリーダー以外の30人', len(pool), 30)
raises('番でない人の端末からは指名できない', lambda: L.apply_action(s, 'pick', is_host=False, seat=second, payload={'player': pool[0]}), status=403)
raises('参加していない端末からは指名できない', lambda: L.apply_action(s, 'pick', is_host=False, payload={'player': pool[0]}), status=403)
raises('古い画面からの指名は弾く', lambda: L.apply_action(s, 'pick', is_host=False, seat=first, payload={'player': pool[0], 'pick_index': 3}), status=409)
raises('リーダーは指名できない', lambda: L.apply_action(s, 'pick', is_host=False, seat=first, payload={'player': s['leaders'][0]}), status=409)
s = L.apply_action(s, 'pick', is_host=False, seat=first, payload={'player': pool[0], 'pick_index': 0}, now=4000)
check('本人の端末から指名できて次は2番のリーダー', L.current_leader(s), second)
raises('同じ人は2回指名できない', lambda: L.apply_action(s, 'pick', is_host=False, seat=second, payload={'player': pool[0]}), status=409)
s = L.apply_action(s, 'pick', is_host=True, payload={'player': pool[1]}, now=5000)
check('進行役は代わりに指名できる', s['picks'][-1]['leader'], second)
s = L.apply_action(s, 'undo', is_host=True)
check('取り消すと2番の番に戻る', (len(s['picks']), L.current_leader(s)), (1, second))

while s['phase'] == 'drafting':
    s = L.apply_action(s, 'pick', is_host=True, payload={'player': L.available_ids(s)[0]}, now=6000)
check('30人指名で終わる', (s['phase'], len(s['picks'])), ('done', 30))
check('最後は5巡目', s['picks'][-1]['round'], 5)
check('毎巡同じ順番', [p['leader'] for p in s['picks'][6:12]], s['order'])
check('6チームとも5人', [len(t['members']) for t in L.teams_of(s)], [5] * 6)
s = L.apply_action(s, 'undo', is_host=True)
check('確定後も取り消せる', (s['phase'], len(s['picks']), s['done_at']), ('drafting', 29, None))

print('人数が割り切れないとき')
s = join_all(L.new_state('', 6), 32)
for a in ('start_lottery', 'start_roulette', 'start_draft'):
    s = L.apply_action(s, a, is_host=True, rng=rng)
while s['phase'] == 'drafting':
    s = L.apply_action(s, 'pick', is_host=True, payload={'player': L.available_ids(s)[0]})
check('26人を配って終わる', len(s['picks']), 26)
check('前の順番のチームが1人多い', [len(t['members']) for t in L.teams_of(s)], [5, 5, 4, 4, 4, 4])

print('やり直し')
s = L.apply_action(s, 'reset', is_host=True)
check('受付に戻り結果が消える', (s['phase'], s['leaders'], s['picks']), ('lobby', [], []))
check('参加者と合言葉は残る', (len(s['participants']), len(s['seats'])), (32, 32))

print('前の版で作ったドラフト')
old = {k: v for k, v in join_all(L.new_state('', 6), 3).items() if k not in ('seats', 'next_pid')}
old = L.apply_action(old, 'join', is_host=False, payload={'name': '新人', 'token': 'tn'})
check('seats が無くても参加でき、IDが重ならない', old['participants'][-1]['id'], 'p4')

if _failures:
    print('\n失敗:')
    for f in _failures:
        print(' -', f)
    sys.exit(1)
print('\nすべて成功')
