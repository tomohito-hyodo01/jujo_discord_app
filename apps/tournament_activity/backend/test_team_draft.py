#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
チーム分けドラフト（api/team_draft_logic.py）の進行を確認する

DB には接続せず、くじ引き→順番決め→指名→チーム確定までを状態の変化で検証する。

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


names = [f'選手{i:02d}' for i in range(1, 37)]

print('設定')
cfg = L.build_config('', 6, names + ['  選手01 ', ''], None)
check('重複と空欄を落として36人', len(cfg['participants']), 36)
check('題名が空なら既定の題名', cfg['title'], 'チーム分けドラフト')
check('候補を指定しなければ全員がリーダー候補', len(cfg['leader_candidates']), 36)
cfg2 = L.build_config('春', 6, names, names[:8] + ['いない人'])
check('候補は参加者の中だけ', cfg2['leader_candidates'], [f'p{i}' for i in range(1, 9)])
raises('候補がチーム数より少ないと作れない', lambda: L.build_config('', 6, names, names[:5]))
raises('参加者がチーム数×2未満だと作れない', lambda: L.build_config('', 6, names[:11], None))

print('くじ引きと順番決め')
rng = random.Random(1)
s = L.new_state(cfg)
raises('進行役でなければ始められない', lambda: L.apply_action(s, 'start_lottery', is_host=False), status=403)
s = L.apply_action(s, 'start_lottery', is_host=True, now=1000, rng=rng)
check('リーダーは6人で重複なし', len(set(s['leaders'])), 6)
check('演出の開始は少し後', s['leader_lottery_at'], 1000 + L.START_DELAY_MS)
raises('くじ引き中は参加者を変えられない', lambda: L.apply_action(s, 'configure', is_host=True, payload={'participants': names}))
s = L.apply_action(s, 'start_roulette', is_host=True, now=2000, rng=rng)
check('順番はリーダー6人の並べ替え', sorted(s['order']), sorted(s['leaders']))
s = L.apply_action(s, 'start_draft', is_host=True, now=3000)
check('ドラフト中', s['phase'], 'drafting')
check('最初はルーレット1番のリーダー', L.current_leader(s), s['order'][0])

print('指名')
first = L.current_leader(s)
second = s['order'][1]
pool = L.available_ids(s)
check('指名できるのはリーダー以外の30人', len(pool), 30)
raises('番でない人は指名できない', lambda: L.apply_action(s, 'pick', is_host=False, payload={'actor': second, 'player': pool[0]}), status=403)
raises('古い画面からの指名は弾く', lambda: L.apply_action(s, 'pick', is_host=False, payload={'actor': first, 'player': pool[0], 'pick_index': 3}), status=409)
raises('リーダーは指名できない', lambda: L.apply_action(s, 'pick', is_host=False, payload={'actor': first, 'player': s['leaders'][0]}), status=409)
s = L.apply_action(s, 'pick', is_host=False, payload={'actor': first, 'player': pool[0], 'pick_index': 0}, now=4000)
check('次は2番のリーダー', L.current_leader(s), second)
raises('同じ人は2回指名できない', lambda: L.apply_action(s, 'pick', is_host=False, payload={'actor': second, 'player': pool[0]}), status=409)
s = L.apply_action(s, 'pick', is_host=True, payload={'player': pool[1]}, now=5000)
check('進行役は代わりに指名できる', s['picks'][-1]['leader'], second)
s = L.apply_action(s, 'undo', is_host=True)
check('取り消すと2番の番に戻る', (len(s['picks']), L.current_leader(s)), (1, second))

while s['phase'] == 'drafting':
    leader = L.current_leader(s)
    s = L.apply_action(s, 'pick', is_host=False, payload={'actor': leader, 'player': L.available_ids(s)[0]}, now=6000)
check('30人指名で終わる', (s['phase'], len(s['picks'])), ('done', 30))
check('最後は5巡目', s['picks'][-1]['round'], 5)
check('毎巡同じ順番', [p['leader'] for p in s['picks'][6:12]], s['order'])
teams = L.teams_of(s)
check('6チームとも5人', [len(t['members']) for t in teams], [5] * 6)
s = L.apply_action(s, 'undo', is_host=True)
check('確定後も取り消せる', (s['phase'], len(s['picks']), s['done_at']), ('drafting', 29, None))

print('人数が割り切れないとき')
s = L.new_state(L.build_config('', 6, names[:32], None))
for a in ('start_lottery', 'start_roulette', 'start_draft'):
    s = L.apply_action(s, a, is_host=True, rng=rng)
while s['phase'] == 'drafting':
    s = L.apply_action(s, 'pick', is_host=True, payload={'player': L.available_ids(s)[0]})
check('26人を配って終わる', len(s['picks']), 26)
check('前の順番のチームが1人多い', [len(t['members']) for t in L.teams_of(s)], [5, 5, 4, 4, 4, 4])

print('やり直し')
s = L.apply_action(s, 'reset', is_host=True)
check('最初に戻り結果が消える', (s['phase'], s['leaders'], s['picks']), ('lobby', [], []))
check('参加者は残る', len(s['participants']), 32)

if _failures:
    print('\n失敗:')
    for f in _failures:
        print(' -', f)
    sys.exit(1)
print('\nすべて成功')
