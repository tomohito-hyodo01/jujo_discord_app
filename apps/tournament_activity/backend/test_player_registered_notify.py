#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
選手登録を終えたときの「メンバー関連」チャンネルへの通知の動作確認

DBにもDiscordにも接続せず、
・ログインした本人が新しく選手登録したときだけ通知すること
・既存選手への紐付け、ペア追加、代理登録、登録エラーでは通知しないこと
・通知に失敗しても登録は成功すること
を検証する。

実行:
    cd apps/tournament_activity/backend
    python test_player_registered_notify.py
"""

import asyncio
import os
import sys
import types
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, 'reconfigure'):
        _stream.reconfigure(encoding='utf-8', errors='replace')

for _name in ('aiomysql', 'httpx'):
    try:
        __import__(_name)
    except ImportError:  # pragma: no cover
        _stub = types.ModuleType(_name)
        _stub.DictCursor = object
        _stub.Pool = object
        _stub.AsyncClient = object
        sys.modules[_name] = _stub

import api.routers.players as P  # noqa: E402

_failures = []


def check(label, actual, expected):
    if actual == expected:
        print(f"  ✅ {label}")
    else:
        _failures.append(f"{label}\n     actual  : {actual!r}\n     expected: {expected!r}")
        print(f"  ❌ {label}")


class _FakeDb:
    def __init__(self, by_name=None, by_jsta=None, by_discord=None):
        self.by_name, self.by_jsta, self.by_discord = by_name, by_jsta, by_discord

    async def execute_query(self, table, operation='select', filters=None, data=None, columns='*', json_fields=None):
        filters = filters or {}
        if operation == 'select':
            if 'discord_id' in filters:
                return {'data': [self.by_discord] if self.by_discord else [], 'error': None}
            if 'jsta_number' in filters:
                return {'data': [self.by_jsta] if self.by_jsta else [], 'error': None}
            if 'player_name' in filters and 'birth_date' in filters:
                return {'data': [self.by_name] if self.by_name else [], 'error': None}
            if 'player_id' in filters:
                return {'data': [{'player_id': 100, 'player_name': '佐藤 花子'}], 'error': None}
            return {'data': [], 'error': None}
        if operation == 'insert':
            return {'data': [{'id': 100}], 'error': None}
        return {'data': [], 'error': None}


class _Res:
    def __init__(self, status_code):
        self.status_code = status_code
        self.text = ''


class _FakeClient:
    """httpx.AsyncClient の代わり。送った内容を記録する"""
    posts = []
    status = 200
    raise_error = False

    def __init__(self, *a, **kw):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def post(self, url, headers=None, json=None, timeout=None):
        if _FakeClient.raise_error:
            raise RuntimeError('network down')
        _FakeClient.posts.append((url, json))
        return _Res(_FakeClient.status)


def _create(body, fake, status=200, raise_error=False):
    _FakeClient.posts = []
    _FakeClient.status = status
    _FakeClient.raise_error = raise_error
    orig_db, orig_client = P.db, P.httpx.AsyncClient
    P.db, P.httpx.AsyncClient = fake, _FakeClient
    try:
        try:
            return 200, asyncio.run(P.create_player(P.PlayerCreate(**body))), _FakeClient.posts
        except P.HTTPException as e:
            return e.status_code, e.detail, _FakeClient.posts
    finally:
        P.db, P.httpx.AsyncClient = orig_db, orig_client


os.environ['DISCORD_BOT_TOKEN'] = 'dummy'

_BASE = {
    'player_name': '佐藤 花子', 'birth_date': '1992-02-02', 'sex': 1,
    'post_number': '114-0034', 'address': '東京都北区上十条1-2-3', 'phone_number': '090-1111-2222',
}
_EXISTING = {'player_id': 7, 'player_name': '佐藤 花子', 'birth_date': '1992-02-02', 'discord_id': None}

print("\n▼ 本人が新しく登録したとき")
status, row, posts = _create({**_BASE, 'discord_id': '111', 'created_by': '111'}, _FakeDb())
check("登録は200", status, 200)
check("通知を1件送る", len(posts), 1)
check("送り先は「メンバー関連」チャンネル",
      posts[0][0], f'https://discord.com/api/v10/channels/{P.MEMBER_CHANNEL_ID}/messages')
check("文面", posts[0][1]['content'], '佐藤 花子さん（<@111>）がポータルサイトの選手登録を終えました。')
check("メンションで通知音を鳴らさない", posts[0][1]['allowed_mentions'], {'parse': []})

print("\n▼ 通知しないとき")
_, _, posts = _create({**_BASE, 'discord_id': '222'}, _FakeDb(by_name=dict(_EXISTING)))
check("既存選手への紐付けは通知しない", posts, [])

_, _, posts = _create({**_BASE, 'discord_id': '111', 'created_by': '111'},
                      _FakeDb(by_discord={**_EXISTING, 'discord_id': '111'}))
check("登録済みの人の再送信は通知しない", posts, [])

_, _, posts = _create({**_BASE, 'discord_id': None, 'created_by': '111'}, _FakeDb())
check("大会申込でのペア追加は通知しない", posts, [])

_, _, posts = _create({**_BASE, 'discord_id': '333', 'created_by': '111'}, _FakeDb())
check("ほかの人が代わりに登録したときは通知しない", posts, [])

status, _, posts = _create({**_BASE, 'discord_id': '111', 'created_by': '111', 'jsta_number': '12345678'},
                           _FakeDb(by_jsta=dict(_EXISTING)))
check("連盟番号の重複は409のまま", status, 409)
check("登録エラーでは通知しない", posts, [])

print("\n▼ 通知に失敗しても登録は成功する")
status, row, _ = _create({**_BASE, 'discord_id': '111', 'created_by': '111'}, _FakeDb(), status=403)
check("Discordがエラーを返しても200", status, 200)
check("選手IDを返す", row.get('player_id'), 100)
status, row, _ = _create({**_BASE, 'discord_id': '111', 'created_by': '111'}, _FakeDb(), raise_error=True)
check("通信できなくても200", status, 200)

os.environ.pop('DISCORD_BOT_TOKEN')
status, _, posts = _create({**_BASE, 'discord_id': '111', 'created_by': '111'}, _FakeDb())
check("トークン未設定なら送らずに200", (status, posts), (200, []))

print()
if _failures:
    print(f"❌ {len(_failures)}件失敗")
    for f in _failures:
        print(f"  - {f}")
    sys.exit(1)
print("✅ すべて成功")
