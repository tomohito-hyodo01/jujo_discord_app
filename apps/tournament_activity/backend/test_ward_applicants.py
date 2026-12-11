#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
担当区の大会の申込者（/api/registrations/ward/{ward_id}/applicants）の集計を確認する

DB には接続せず、申込行から選手IDと申込者のDiscord IDを集める処理を検証する。

実行:
    cd apps/tournament_activity/backend
    python test_ward_applicants.py
"""

import sys
import types
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, 'reconfigure'):
        _stream.reconfigure(encoding='utf-8', errors='replace')

try:
    import aiomysql  # noqa: F401
except ImportError:  # pragma: no cover
    _stub = types.ModuleType('aiomysql')
    _stub.DictCursor = object
    _stub.Pool = object
    sys.modules['aiomysql'] = _stub

import api.routers.registrations as R  # noqa: E402

_failures = []


def check(label, actual, expected):
    if actual == expected:
        print(f"  ✅ {label}")
    else:
        _failures.append(f"{label}\n     actual  : {actual!r}\n     expected: {expected!r}")
        print(f"  ❌ {label}")


_rows = [
    {'discord_id': '111', 'pair1': 5, 'pair2': None},            # ダブルス
    {'discord_id': '222', 'pair1': 7, 'pair2': '[8, 9, null]'},  # 団体戦（JSON文字列）
    {'discord_id': '111', 'pair1': 5, 'pair2': [9, 10]},         # 同じ人の別申込（重複を除く）
    {'discord_id': None, 'pair1': None, 'pair2': 'not-json'},    # 壊れた値は無視
]
_res = R._collect_ward_applicants(_rows)
check("選手IDを重複なく集める", _res['player_ids'], [5, 7, 8, 9, 10])
check("申込者のDiscord IDを重複なく集める", _res['applicant_discord_ids'], ['111', '222'])
check("申込がなければ空", R._collect_ward_applicants([]), {'player_ids': [], 'applicant_discord_ids': []})
check("エンドポイントがある",
      any(r.path == '/registrations/ward/{ward_id}/applicants' and 'GET' in r.methods for r in R.router.routes), True)

print("全選手の閲覧（見るだけ可）")
import asyncio  # noqa: E402

from fastapi import HTTPException  # noqa: E402

import api.routers.players as P  # noqa: E402

_calls = []


async def _fake_query(table, operation='select', filters=None, data=None, **kw):
    _calls.append((operation, data))
    return {'data': [{'player_id': 80}]} if operation == 'select' else {'data': []}


async def _fake_ensure():
    _calls.append(('ensure', None))

P.db.execute_query = _fake_query
P._ensure_view_all_column = _fake_ensure

_calls.clear()
asyncio.run(P.update_player_permissions(80, P.PlayerPermissionUpdate(view_all_players=1)))
check("列を用意してから更新する", _calls, [('select', None), ('ensure', None), ('update', {'view_all_players': 1})])

_calls.clear()
asyncio.run(P.update_player_permissions(80, P.PlayerPermissionUpdate(practice_admin=1)))
check("閲覧を変えないときは列に触れない", [c[0] for c in _calls], ['select', 'update'])

try:
    asyncio.run(P.update_player_permissions(80, P.PlayerPermissionUpdate(view_all_players=2)))
    _status = None
except HTTPException as e:
    _status = e.status_code
check("0/1 以外は 400", _status, 400)

print()
if _failures:
    print(f"❌ {len(_failures)}件失敗")
    for f in _failures:
        print(f"  - {f}")
    sys.exit(1)
print("✅ すべて成功")
