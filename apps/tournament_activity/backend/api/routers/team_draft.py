#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
チーム分けドラフト（くじ引き）ルーター

ログイン不要のページ（/team-draft）から使う。見ている全員の画面をそろえるため、
状態は1件ずつ team_draft テーブルにJSONで持ち、各端末が1秒ごとに取りに来る。
進め方のロジックは api/team_draft_logic.py にある。

進行役（作った人）だけが進められるよう、作成時に返す合言葉（host_token）を
X-Host-Token ヘッダーで受け取る。参加者には参加したときに合言葉（seat token）を返し、
指名のときに X-Seat-Token で本人の端末か確かめる。
どちらもボディに入れると監査ログに残るため、ヘッダーにしている。
"""

import hmac
import json
import secrets
from typing import Optional

import aiomysql
from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

from api.database import db
from api import team_draft_logic as logic

router = APIRouter()

TABLE = 'team_draft'
_table_ready = False


async def _ensure_table():
    """team_draft テーブルが無ければ作成（冪等・初回のみ実行）"""
    global _table_ready
    if _table_ready:
        return
    create_sql = f"""
    CREATE TABLE IF NOT EXISTS {TABLE} (
        id VARCHAR(16) PRIMARY KEY,
        host_token VARCHAR(64) NOT NULL,
        title VARCHAR(100) NOT NULL,
        state LONGTEXT NOT NULL,
        version INT NOT NULL DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_team_draft_created (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """
    async with db.pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(create_sql)
    _table_ready = True


def _public(draft_id: str, state: dict, version: int) -> dict:
    """画面に返す形。合言葉（seats）は含めない"""
    body = {k: v for k, v in state.items() if k not in ('seats', 'next_pid')}
    body['id'] = draft_id
    body['version'] = version
    body['server_time'] = logic.now_ms()
    return body


async def _load(draft_id: str) -> Optional[dict]:
    async with db.pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                f"SELECT id, host_token, state, version FROM {TABLE} WHERE id = %s", (draft_id,)
            )
            row = await cur.fetchone()
    if not row:
        return None
    row['state'] = json.loads(row['state'])
    return row


class CreateBody(BaseModel):
    title: Optional[str] = None
    team_count: int = 6


class ActionBody(BaseModel):
    action: str
    name: Optional[str] = None       # join / add
    player: Optional[str] = None     # pick / remove / set_candidate
    on: Optional[bool] = None        # set_candidate
    pick_index: Optional[int] = None
    title: Optional[str] = None      # configure
    team_count: Optional[int] = None


def _seat_of(state: dict, seat_token: Optional[str]) -> Optional[str]:
    """合言葉から、その端末が参加している参加者IDを探す"""
    if not seat_token:
        return None
    for pid, token in (state.get('seats') or {}).items():
        if hmac.compare_digest(str(token), seat_token):
            return pid
    return None


@router.get("/team-draft/candidates")
async def get_candidates():
    """参加者の候補（正会員・準会員の名前だけ）。ログイン不要のページから呼ぶので名前以外は返さない"""
    async with db.pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                "SELECT player_name, player_name_kana FROM player_mst "
                "WHERE member_level IN (0, 1) AND discord_id IS NOT NULL AND discord_id <> '' "
                "ORDER BY COALESCE(NULLIF(player_name_kana, ''), player_name)"
            )
            rows = await cur.fetchall()
    names = logic.normalize_names([r['player_name'] for r in rows if r.get('player_name')])
    return {'names': names}


@router.get("/team-draft/recent")
async def get_recent():
    """直近14日に作られたドラフト（URLを無くしたとき用）"""
    await _ensure_table()
    async with db.pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                f"SELECT id, title, state, created_at FROM {TABLE} "
                "WHERE created_at >= NOW() - INTERVAL 14 DAY ORDER BY created_at DESC LIMIT 10"
            )
            rows = await cur.fetchall()
    result = []
    for r in rows:
        state = json.loads(r['state'])
        result.append({
            'id': r['id'],
            'title': r['title'],
            'phase': state.get('phase'),
            'participant_count': len(state.get('participants', [])),
            'created_at': r['created_at'].isoformat() if r.get('created_at') else None,
        })
    return {'drafts': result}


@router.post("/team-draft")
async def create_draft(body: CreateBody):
    await _ensure_table()
    try:
        state = logic.new_state(body.title, body.team_count)
    except logic.DraftError as e:
        raise HTTPException(status_code=e.status, detail=e.message)
    host_token = secrets.token_urlsafe(24)
    draft_id = None
    async with db.pool.acquire() as conn:
        async with conn.cursor() as cur:
            for _ in range(5):
                candidate = secrets.token_hex(4)
                try:
                    await cur.execute(
                        f"INSERT INTO {TABLE} (id, host_token, title, state, version) VALUES (%s, %s, %s, %s, 1)",
                        (candidate, host_token, state['title'], json.dumps(state, ensure_ascii=False)),
                    )
                    draft_id = candidate
                    break
                except Exception as e:  # まれにIDが重なったら作り直す
                    if 'Duplicate' not in str(e):
                        raise
    if not draft_id:
        raise HTTPException(status_code=500, detail='ドラフトを作れませんでした')
    return {'id': draft_id, 'host_token': host_token, 'draft': _public(draft_id, state, 1)}


@router.get("/team-draft/{draft_id}")
async def get_draft(draft_id: str, v: Optional[int] = None):
    """状態を返す。v に手元の版を渡すと、変わっていなければ中身を省く"""
    await _ensure_table()
    row = await _load(draft_id)
    if not row:
        raise HTTPException(status_code=404, detail='ドラフトが見つかりません')
    if v is not None and v == row['version']:
        return {'unchanged': True, 'version': row['version'], 'server_time': logic.now_ms()}
    return _public(draft_id, row['state'], row['version'])


@router.post("/team-draft/{draft_id}/action")
async def post_action(
    draft_id: str,
    body: ActionBody,
    x_host_token: Optional[str] = Header(default=None),
    x_seat_token: Optional[str] = Header(default=None),
):
    await _ensure_table()
    payload = body.model_dump(exclude_none=True) if hasattr(body, 'model_dump') else body.dict(exclude_none=True)
    new_seat_token = secrets.token_urlsafe(24) if body.action == 'join' else None
    if new_seat_token:
        payload['token'] = new_seat_token
    # 同時に押されたときは版の一致で弾き、読み直してもう一度だけ試す
    for _ in range(3):
        row = await _load(draft_id)
        if not row:
            raise HTTPException(status_code=404, detail='ドラフトが見つかりません')
        is_host = bool(x_host_token) and hmac.compare_digest(x_host_token, row['host_token'])
        seat = _seat_of(row['state'], x_seat_token)
        try:
            new_state = logic.apply_action(row['state'], body.action, is_host=is_host, seat=seat, payload=payload)
        except logic.DraftError as e:
            raise HTTPException(status_code=e.status, detail=e.message)
        async with db.pool.acquire() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    f"UPDATE {TABLE} SET state = %s, title = %s, version = version + 1 WHERE id = %s AND version = %s",
                    (json.dumps(new_state, ensure_ascii=False), new_state['title'], draft_id, row['version']),
                )
                updated = cur.rowcount
        if updated:
            result = _public(draft_id, new_state, row['version'] + 1)
            if new_seat_token:
                # 参加した本人にだけ、参加者IDと合言葉を返す
                pid = next(k for k, v in new_state['seats'].items() if v == new_seat_token)
                result['seat'] = {'id': pid, 'token': new_seat_token}
            return result
    raise HTTPException(status_code=409, detail='ほかの操作と重なりました。もう一度お試しください')
