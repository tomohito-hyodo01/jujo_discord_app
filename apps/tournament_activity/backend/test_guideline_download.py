#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
要項の取得（/api/tournaments/guideline/{id}）の動作確認

大会IDに日本語が入っていても 500 にならず、ファイルが返ることを確かめる。
DB には接続しない（一時フォルダに要項を置いて UPLOAD_DIR を差し替える）。

実行:
    cd apps/tournament_activity/backend
    python test_guideline_download.py
"""

import asyncio
import os
import sys
import tempfile
import types
from pathlib import Path
from urllib.parse import unquote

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

import api.routers.tournaments as T  # noqa: E402

_failures = []


def check(label, actual, expected):
    if actual == expected:
        print(f"  ✅ {label}")
    else:
        _failures.append(f"{label}\n     actual  : {actual!r}\n     expected: {expected!r}")
        print(f"  ❌ {label}")


def _header_bytes(value: str) -> bytes:
    """Starlette と同じく latin-1 でヘッダーにできるか（できなければ例外）"""
    return value.encode('latin-1')


print("Content-Disposition の組み立て")
_v = T._content_disposition('inline', 'wide_202701_足立区miッkusu_1.jpeg')
check("日本語の名前でも latin-1 で送れる", isinstance(_header_bytes(_v), bytes), True)
check("ASCII の代替名は日本語を _ に置き換える", 'filename="wide_202701____mi_kusu_1.jpeg"' in _v, True)
check("filename* で元の名前を復元できる",
      unquote(_v.split("filename*=UTF-8''", 1)[1]), 'wide_202701_足立区miッkusu_1.jpeg')
check("英数字だけの名前はそのまま",
      T._content_disposition('attachment', 'tournament_f8e7d6c5.pdf'),
      "attachment; filename=\"tournament_f8e7d6c5.pdf\"; filename*=UTF-8''tournament_f8e7d6c5.pdf")

print("要項の取得")
with tempfile.TemporaryDirectory() as _dir:
    T.UPLOAD_DIR = _dir
    _tid = 'wide_202701_足立区miッkusu_1'
    with open(os.path.join(_dir, f'{_tid}.jpeg'), 'wb') as f:
        f.write(b'\xff\xd8\xff')
    _res = asyncio.run(T.get_guideline(_tid))
    check("ファイルが返る", os.path.basename(_res.path), f'{_tid}.jpeg')
    check("画像はインライン表示", _res.headers['content-disposition'].startswith('inline;'), True)
    check("種類は image/jpeg", _res.media_type, 'image/jpeg')

print()
if _failures:
    print(f"❌ {len(_failures)}件失敗")
    for f in _failures:
        print(f"  - {f}")
    sys.exit(1)
print("✅ すべて成功")
