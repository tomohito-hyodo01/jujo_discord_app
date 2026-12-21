#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
チーム分けドラフト（くじ引き）ルーター

ログイン不要のページ（/team-draft）から使う。見ている全員の画面をそろえるため、
状態は1件ずつ team_draft テーブルにJSONで持ち、各端末が1秒ごとに取りに来る。
進め方のロジックは api/team_draft_logic.py にある。

進行役（作った人）だけが進められるよう、作成時に返す合言葉（host_token）を
本文の host_token で受け取る。参加者には参加したときに合言葉（seat token）を返し、
指名のときに本文の seat_token で本人の端末か確かめる。
本番サーバーの手前の層が独自ヘッダー（X-Host-Token など）をブラウザに許可しないため、本文で送る。
監査ログでは main.py の _redact で伏せる。前の版の画面のために、ヘッダーでも受け付ける。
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
    """画面に返す形。合言葉（seats）と、公開前の1巡目の指名（bids）は含めない"""
    body = {k: v for k, v in state.items() if k not in ('seats', 'next_pid', 'bids')}
    # だれが指名を済ませたかだけ返す（中身は全員そろって一斉に公開するまで秘密）
    body['bid_leaders'] = list((state.get('bids') or {}).keys())
    body.setdefault('r1_events', [])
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
    position: Optional[str] = None   # join / add（'front' 前衛 / 'back' 後衛）
    on: Optional[bool] = None        # set_candidate
    pick_index: Optional[int] = None
    leader: Optional[str] = None     # bid（進行役が代わりに指名するとき）
    attempt: Optional[int] = None    # bid（何回目の一斉公開に向けた指名か）
    step: Optional[int] = None       # next_lottery / next_roulette / next_reveal（画面が見ていた段階）
    host_token: Optional[str] = None
    seat_token: Optional[str] = None


class DeleteBody(BaseModel):
    host_token: Optional[str] = None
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


class AdminBody(BaseModel):
    discord_id: Optional[str] = None


async def _is_portal_admin(discord_id: Optional[str]) -> bool:
    """ポータルの管理者（player_mst.admin_role が 0=管理者 / 1=大会申込管理者）か。
    ほかの管理者向け操作と同じく、ポータルにログインしている人の Discord ID で判定する"""
    if not discord_id:
        return False
    res = await db.execute_query('player_mst', operation='select', filters={'discord_id': discord_id})
    rows = res.get('data') or []
    role = rows[0].get('admin_role') if rows else None
    return role is not None and role <= 1


@router.post("/team-draft/admin-check")
async def admin_check(body: AdminBody):
    """ポータルの管理者か（一覧で、ほかの人が作ったドラフトにも削除ボタンを出すかどうか）"""
    return {'is_admin': await _is_portal_admin(body.discord_id)}


@router.post("/team-draft/{draft_id}/admin-host")
async def admin_host(draft_id: str, body: AdminBody):
    """ポータルの管理者に、そのドラフトの進行役の合言葉を渡す。
    作った端末でなくても、管理者なら削除・最初からやり直しなどの進行役の操作ができるようにする"""
    await _ensure_table()
    if not await _is_portal_admin(body.discord_id):
        raise HTTPException(status_code=403, detail='ポータルの管理者だけが使えます')
    row = await _load(draft_id)
    if not row:
        raise HTTPException(status_code=404, detail='ドラフトが見つかりません')
    return {'host_token': row['host_token']}


@router.get("/team-draft/recent")
async def get_recent():
    """作られたドラフトの一覧（新しい順・最大200件）。どの行からも削除・最初からができる"""
    await _ensure_table()
    async with db.pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                f"SELECT id, title, state, created_at FROM {TABLE} "
                "ORDER BY created_at DESC LIMIT 200"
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


@router.delete("/team-draft/{draft_id}")
async def delete_draft(
    draft_id: str,
    body: Optional[DeleteBody] = None,
    x_host_token: Optional[str] = Header(default=None),
):
    """ドラフトを消す。一覧のどの行からでも消せるよう、合言葉は求めない（運営の要望）"""
    await _ensure_table()
    row = await _load(draft_id)
    if not row:
        raise HTTPException(status_code=404, detail='ドラフトが見つかりません')
    async with db.pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(f"DELETE FROM {TABLE} WHERE id = %s", (draft_id,))
    return {'deleted': draft_id}


@router.post("/team-draft/{draft_id}/restart")
async def restart_draft(draft_id: str):
    """参加者はそのままで、抽選・順番・指名の結果を消して参加受付に戻す。
    一覧のどの行からでも使えるよう、合言葉は求めない（運営の要望）"""
    await _ensure_table()
    for _ in range(3):
        row = await _load(draft_id)
        if not row:
            raise HTTPException(status_code=404, detail='ドラフトが見つかりません')
        new_state = logic.apply_action(row['state'], 'reset', is_host=True)
        async with db.pool.acquire() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    f"UPDATE {TABLE} SET state = %s, version = version + 1 WHERE id = %s AND version = %s",
                    (json.dumps(new_state, ensure_ascii=False), draft_id, row['version']),
                )
                updated = cur.rowcount
        if updated:
            return {'restarted': draft_id}
    raise HTTPException(status_code=409, detail='ほかの操作と重なりました。もう一度お試しください')


@router.post("/team-draft/{draft_id}/action")
async def post_action(
    draft_id: str,
    body: ActionBody,
    x_host_token: Optional[str] = Header(default=None),
    x_seat_token: Optional[str] = Header(default=None),
):
    await _ensure_table()
    payload = body.model_dump(exclude_none=True) if hasattr(body, 'model_dump') else body.dict(exclude_none=True)
    x_host_token = payload.pop('host_token', None) or x_host_token
    x_seat_token = payload.pop('seat_token', None) or x_seat_token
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
