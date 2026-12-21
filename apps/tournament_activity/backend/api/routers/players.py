#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
選手ルーター

選手マスタの操作
"""

from fastapi import APIRouter, HTTPException, UploadFile, File
from pydantic import BaseModel
from typing import Optional
from api.database import db
from api.jsta_utils import normalize_jsta_number
import aiomysql
import httpx
import json
import os
import csv
import io

router = APIRouter()


class PlayerCreate(BaseModel):
    discord_id: Optional[str] = None  # 大会申込からの追加時はnull
    player_name: str
    player_name_kana: Optional[str] = None
    last_name: Optional[str] = None
    first_name: Optional[str] = None
    last_name_kana: Optional[str] = None
    first_name_kana: Optional[str] = None
    jsta_number: Optional[str] = None
    post_number: str
    address: str
    phone_number: str
    birth_date: str
    sex: int
    affiliated_club: Optional[str] = None  # 所属クラブ
    member_level: Optional[int] = None  # Discordロールから取得した会員レベル
    created_by: Optional[str] = None  # 登録者のDiscord ID


def _validated_jsta_number(value):
    """連盟番号を検証して正規化する。形式が不正なら400"""
    try:
        return normalize_jsta_number(value)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


ADMIN_ROLE_ADMIN = 0  # admin_role: 0=管理者


async def _assert_can_edit_player(player_id: int, actor_discord_id: Optional[str]) -> dict:
    """選手情報を編集してよいかを確認し、対象の選手行を返す

    編集できるのは「その選手を登録した本人（created_by が一致）」と管理者のみ。
    画面側で一覧を絞るだけでは API を直接叩かれると他人の情報を変更できるため、
    サーバー側でも同じ条件で判定する。
    """
    target = await db.execute_query(
        'player_mst', operation='select', filters={'player_id': player_id}
    )
    if target.get('error'):
        raise HTTPException(status_code=500, detail=target['error'])
    rows = target.get('data') or []
    if not rows:
        raise HTTPException(status_code=404, detail="Player not found")
    player_row = rows[0]

    if not actor_discord_id:
        raise HTTPException(status_code=403, detail="この選手情報を変更する権限がありません")

    actor = await db.execute_query(
        'player_mst', operation='select', filters={'discord_id': actor_discord_id}
    )
    # 権限判定は素通りさせず、照会に失敗したら停止する（fail-closed）
    if actor.get('error'):
        raise HTTPException(status_code=500, detail=actor['error'])
    actor_rows = actor.get('data') or []
    if actor_rows and actor_rows[0].get('admin_role') == ADMIN_ROLE_ADMIN:
        return player_row

    if player_row.get('created_by') and player_row.get('created_by') == actor_discord_id:
        return player_row

    raise HTTPException(status_code=403, detail="この選手情報を変更する権限がありません")


class PlayerUpdate(BaseModel):
    player_name: Optional[str] = None
    player_name_kana: Optional[str] = None
    last_name: Optional[str] = None
    first_name: Optional[str] = None
    last_name_kana: Optional[str] = None
    first_name_kana: Optional[str] = None
    jsta_number: Optional[str] = None
    post_number: Optional[str] = None
    address: Optional[str] = None
    phone_number: Optional[str] = None
    birth_date: Optional[str] = None
    sex: Optional[int] = None
    affiliated_club: Optional[str] = None


class PlayerPermissionUpdate(BaseModel):
    admin_role: Optional[int] = None
    member_level: Optional[int] = None
    managed_ward_id: Optional[int] = None
    practice_admin: Optional[int] = None
    # 全選手の閲覧（1=見るだけ可）。編集・削除はできない
    view_all_players: Optional[int] = None


# player_mst.view_all_players は後から足した列。初回の権限更新で用意する
_view_all_column_ready = False


async def _ensure_view_all_column():
    global _view_all_column_ready
    if _view_all_column_ready:
        return
    async with db.pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "ALTER TABLE player_mst ADD COLUMN IF NOT EXISTS "
                "view_all_players TINYINT NOT NULL DEFAULT 0"
            )
    _view_all_column_ready = True


class PlayerWardFlagsUpdate(BaseModel):
    tokyo_flg: Optional[bool] = None
    edogawa_flg: Optional[bool] = None
    koto_flg: Optional[bool] = None
    chuo_flg: Optional[bool] = None
    sumida_flg: Optional[bool] = None
    arakawa_flg: Optional[bool] = None
    adachi_flg: Optional[bool] = None
    itabashi_flg: Optional[bool] = None


class PlayerQualificationUpdate(BaseModel):
    skill_grade: Optional[str] = None
    skill_grade_date: Optional[str] = None
    referee_qualification: Optional[str] = None
    referee_date: Optional[str] = None
    referee_expiry: Optional[str] = None


class PlayerEntryRestrictionUpdate(BaseModel):
    entry_restriction_flg: bool


class MergeRequest(BaseModel):
    keep_id: int
    remove_id: int


class LinkDiscordBody(BaseModel):
    discord_id: str


@router.get("/players")
async def get_players():
    """全選手を取得"""
    try:
        result = await db.execute_query('player_mst', operation='select')
        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])
        return result.get('data', [])
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/players/match")
async def match_player(player_name: str, birth_date: str):
    """名前と生年月日で既存選手を検索（重複防止用）"""
    try:
        result = await db.execute_query(
            'player_mst',
            operation='select',
            filters={'player_name': player_name, 'birth_date': birth_date}
        )
        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        matches = result.get('data', [])
        return matches
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/players/duplicates")
async def get_duplicate_players():
    """重複の可能性がある選手を検出"""
    try:
        result = await db.execute_query('player_mst', operation='select')
        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        players = result.get('data', [])

        # player_name でグループ化して重複を検出
        name_groups: dict = {}
        for p in players:
            name = p.get('player_name', '').strip()
            if not name:
                continue
            if name not in name_groups:
                name_groups[name] = []
            name_groups[name].append(p)

        # 重複ペアを生成
        duplicates = []
        for name, group in name_groups.items():
            if len(group) < 2:
                continue
            # グループ内の全ペアを生成
            for i in range(len(group)):
                for j in range(i + 1, len(group)):
                    p1, p2 = group[i], group[j]
                    duplicates.append({
                        'id1': p1['player_id'],
                        'name1': p1.get('player_name', ''),
                        'discord1': p1.get('discord_id'),
                        'birth1': p1.get('birth_date'),
                        'id2': p2['player_id'],
                        'name2': p2.get('player_name', ''),
                        'discord2': p2.get('discord_id'),
                        'birth2': p2.get('birth_date'),
                    })

        return duplicates
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/players/merge")
async def merge_players(req: MergeRequest):
    """2つの選手アカウントを統合する"""
    try:
        # 両選手の存在確認
        keep_result = await db.execute_query(
            'player_mst', operation='select', filters={'player_id': req.keep_id}
        )
        remove_result = await db.execute_query(
            'player_mst', operation='select', filters={'player_id': req.remove_id}
        )

        keep_data = keep_result.get('data', [])
        remove_data = remove_result.get('data', [])

        if not keep_data:
            raise HTTPException(status_code=404, detail=f"残す選手 (ID: {req.keep_id}) が見つかりません")
        if not remove_data:
            raise HTTPException(status_code=404, detail=f"削除する選手 (ID: {req.remove_id}) が見つかりません")

        keep_player = keep_data[0]
        remove_player = remove_data[0]

        async with db.pool.acquire() as conn:
            async with conn.cursor(aiomysql.DictCursor) as cursor:
                # 1. tournament_registration: pair1 の更新
                await cursor.execute(
                    "UPDATE tournament_registration SET pair1 = %s WHERE pair1 = %s",
                    (req.keep_id, req.remove_id)
                )
                pair1_updated = cursor.rowcount

                # 2. tournament_registration: pair2 (JSON配列) の更新
                # pair2 は JSON配列なので文字列置換で対応
                await cursor.execute(
                    "UPDATE tournament_registration SET pair2 = REPLACE(pair2, %s, %s) WHERE pair2 LIKE %s",
                    (str(req.remove_id), str(req.keep_id), f'%{req.remove_id}%')
                )
                pair2_updated = cursor.rowcount

                # 3. practice_participants: player_id の更新
                # keep_id が既に存在する場合は remove_id のレコードを削除
                await cursor.execute(
                    "SELECT id FROM practice_participants WHERE player_id = %s",
                    (req.keep_id,)
                )
                keep_practices = {row['id'] for row in await cursor.fetchall()}

                await cursor.execute(
                    "SELECT id, practice_id FROM practice_participants WHERE player_id = %s",
                    (req.remove_id,)
                )
                remove_practices = await cursor.fetchall()

                practice_updated = 0
                practice_deleted = 0
                for rp in remove_practices:
                    # practice_id で重複チェック
                    await cursor.execute(
                        "SELECT id FROM practice_participants WHERE player_id = %s AND practice_id = %s",
                        (req.keep_id, rp['practice_id'])
                    )
                    existing = await cursor.fetchone()
                    if existing:
                        # keep_id が同じ練習に既に参加 -> remove_id のレコードを削除
                        await cursor.execute(
                            "DELETE FROM practice_participants WHERE player_id = %s AND practice_id = %s",
                            (req.remove_id, rp['practice_id'])
                        )
                        practice_deleted += 1
                    else:
                        # keep_id が参加していない -> player_id を更新
                        await cursor.execute(
                            "UPDATE practice_participants SET player_id = %s WHERE player_id = %s AND practice_id = %s",
                            (req.keep_id, req.remove_id, rp['practice_id'])
                        )
                        practice_updated += 1

                # 4. discord_id の引き継ぎ
                discord_transferred = False
                if remove_player.get('discord_id') and not keep_player.get('discord_id'):
                    await cursor.execute(
                        "UPDATE player_mst SET discord_id = %s WHERE player_id = %s",
                        (remove_player['discord_id'], req.keep_id)
                    )
                    discord_transferred = True

                # 4-2. 大会参加制限の引き継ぎ（どちらかが制限中なら統合後も制限を維持）
                # ※統合で制限が無言解除されると「解除まで継続」の前提が崩れるため
                if remove_player.get('entry_restriction_flg') and not keep_player.get('entry_restriction_flg'):
                    await cursor.execute(
                        "UPDATE player_mst SET entry_restriction_flg = 1 WHERE player_id = %s",
                        (req.keep_id,)
                    )

                # 5. 削除対象の選手を削除
                await cursor.execute(
                    "DELETE FROM player_mst WHERE player_id = %s",
                    (req.remove_id,)
                )

        return {
            "success": True,
            "message": f"選手を統合しました (残: {req.keep_id}, 削除: {req.remove_id})",
            "details": {
                "pair1_updated": pair1_updated,
                "pair2_updated": pair2_updated,
                "practice_updated": practice_updated,
                "practice_deleted": practice_deleted,
                "discord_transferred": discord_transferred,
            }
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/players/{player_id}")
async def get_player(player_id: int):
    """選手IDで選手を取得"""
    try:
        result = await db.execute_query(
            'player_mst',
            operation='select',
            filters={'player_id': player_id}
        )

        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        data = result.get('data', [])
        if not data:
            raise HTTPException(status_code=404, detail="Player not found")

        return data[0]
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


async def _register_player(player: PlayerCreate) -> tuple[dict, bool]:
    """選手を登録し、(選手行, 新規作成したか) を返す

    同じ Discord ID / 連盟番号 / 氏名＋生年月日の選手がいれば新規作成せず既存行を返す。
    POST /players（ログイン後の登録・申込時のペア追加）と
    POST /players/self-register（ログイン不要の本人登録）で同じ判定を使う。
    """
    # discord_idが指定されている場合、重複チェック
    if player.discord_id:
        existing = await db.execute_query(
            'player_mst',
            operation='select',
            filters={'discord_id': player.discord_id}
        )
        if existing.get('data'):
            # 既に登録済み → 既存データを返す（再試行対策）
            return existing['data'][0], False

    # 日連登録番号の形式チェック（'-' 等が保存されないようにする）
    player.jsta_number = _validated_jsta_number(player.jsta_number)

    # 日連登録番号の重複チェック
    if player.jsta_number:
        jsta_dup = await db.execute_query(
            'player_mst',
            operation='select',
            filters={'jsta_number': player.jsta_number}
        )
        if jsta_dup.get('data'):
            raise HTTPException(status_code=409, detail="すでに該当の番号の選手は登録されています")

    # 同姓名＋同生年月日の重複チェック
    if player.player_name and player.birth_date:
        dup = await db.execute_query(
            'player_mst',
            operation='select',
            filters={'player_name': player.player_name, 'birth_date': player.birth_date}
        )
        if dup.get('data'):
            existing_player = dup['data'][0]
            # discord_idがなければ紐付けて返す
            if not existing_player.get('discord_id') and player.discord_id:
                await db.execute_query(
                    'player_mst',
                    operation='update',
                    filters={'player_id': existing_player['player_id']},
                    data={'discord_id': player.discord_id}
                )
                existing_player['discord_id'] = player.discord_id
            return existing_player, False

    result = await db.execute_query(
        'player_mst',
        operation='insert',
        data=player.model_dump(exclude_none=True)
    )

    if result.get('error'):
        raise HTTPException(status_code=500, detail=result['error'])

    # insert の戻り値は採番IDを 'id' として返すため、そのままでは 'player_id' が無い。
    # 他の返却パス（既存選手を返す場合）と形をそろえて、作成した行を取得して返す。
    # ※呼び出し側（大会申込時の選手登録）は player_id を使ってペアを組むため、
    #   ここで player_id が欠けると申込側が失敗する。
    created_id = (result.get('data') or [{}])[0].get('id')
    if created_id:
        created = await db.execute_query(
            'player_mst',
            operation='select',
            filters={'player_id': created_id}
        )
        if created.get('data'):
            # 変更前は採番IDを 'id' として返していたため、互換のため残す
            return {'id': created_id, **created['data'][0]}, True
        # 再取得できなくても採番IDは確定しているので、player_id を補って返す。
        # ここでエラーにすると、登録は済んでいるのに呼び出し側が申込へ進めず、
        # 再送信しても重複エラーになって復帰できなくなる。
        return {'id': created_id, 'player_id': created_id, **player.model_dump(exclude_none=True)}, True

    raise HTTPException(status_code=500, detail="選手の登録結果を取得できませんでした")


# 新しく入った人の選手登録を知らせるチャンネル（「メンバー関連」。Botの参加通知と同じ場所）
MEMBER_CHANNEL_ID = os.getenv('MEMBER_CHANNEL_ID', '1584089188033364118')


def _is_self_registration(player: PlayerCreate) -> bool:
    """ログインした本人が自分の選手情報を登録したか

    大会申込でペアを追加したときや、管理者が代わりに登録したときは discord_id が無いか、
    登録者と一致しないので対象外にする。
    """
    return bool(player.discord_id) and player.discord_id == player.created_by


async def _notify_player_registered(row: dict, discord_id: str):
    """「メンバー関連」チャンネルに、選手登録を終えたことを知らせる。失敗しても登録は止めない"""
    token = os.getenv('DISCORD_BOT_TOKEN', '')
    if not token or not MEMBER_CHANNEL_ID:
        print('⚠️ 選手登録通知: DISCORD_BOT_TOKEN または MEMBER_CHANNEL_ID が未設定')
        return
    name = row.get('player_name') or ''
    content = f'{name}さん（<@{discord_id}>）がポータルサイトの選手登録を終えました。'
    try:
        async with httpx.AsyncClient() as client:
            res = await client.post(
                f'https://discord.com/api/v10/channels/{MEMBER_CHANNEL_ID}/messages',
                headers={'Authorization': f'Bot {token}', 'Content-Type': 'application/json'},
                json={'content': content, 'allowed_mentions': {'parse': []}},
                timeout=5.0,
            )
        if res.status_code not in (200, 201):
            print(f'⚠️ 選手登録通知失敗: status={res.status_code} body={res.text[:200]}')
    except Exception as e:
        print(f'⚠️ 選手登録通知失敗: {e}')


@router.post("/players")
async def create_player(player: PlayerCreate):
    """新規選手を登録"""
    try:
        row, created = await _register_player(player)
        if created and _is_self_registration(player):
            await _notify_player_registered(row, player.discord_id)
        return row
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


class PlayerSelfRegister(BaseModel):
    """ログイン不要ページ（/guest-register）からの本人登録

    大会申込でペアとして選ばれたときに情報不備で弾かれないよう、全項目を必須にする。
    Discord ID は受け取らない（本人が後からDiscordでログインすると、氏名＋生年月日の
    一致で既存の選手行に紐付く）。
    """
    last_name: str
    first_name: str
    last_name_kana: str
    first_name_kana: str
    jsta_number: str
    birth_date: str
    sex: int
    post_number: str
    address: str
    phone_number: str
    affiliated_club: str


# 本人登録の必須項目と、未入力エラーに表示するラベル
SELF_REGISTER_FIELD_LABELS = {
    'last_name': '姓',
    'first_name': '名',
    'last_name_kana': 'セイ',
    'first_name_kana': 'メイ',
    'jsta_number': '日本連盟登録番号',
    'birth_date': '生年月日',
    'post_number': '郵便番号',
    'address': '住所',
    'phone_number': '電話番号',
    'affiliated_club': '所属クラブ',
}


def _self_register_missing_fields(body: PlayerSelfRegister) -> list[str]:
    """空欄（空白だけの入力を含む）の必須項目のラベルを返す"""
    values = body.model_dump()
    return [
        label for field, label in SELF_REGISTER_FIELD_LABELS.items()
        if not str(values.get(field) or '').strip()
    ]


@router.post("/players/self-register")
async def self_register_player(body: PlayerSelfRegister):
    """ログイン不要ページからの本人登録

    ペアの情報を申込者が代わりに入力する手間を省くため、ペア本人が自分の選手情報を
    登録できるようにする。Discord ID なしで player_mst に登録され、申込画面のペア候補に
    そのまま出てくる（申込時の「＋ 選手追加」と同じ形のレコード）。

    誰でも呼べるエンドポイントなので、既存選手と重複したときも既存行の住所・電話番号
    などは返さず、選手IDと氏名だけを返す。
    """
    try:
        missing = _self_register_missing_fields(body)
        if missing:
            raise HTTPException(status_code=400, detail=f"必須項目が未入力です: {'、'.join(missing)}")
        if body.sex not in (0, 1):
            raise HTTPException(status_code=400, detail="性別の値が不正です")

        # 連盟番号は選手登録ページと同じ形式チェック（JSTA＋数字8桁）。
        # normalize は数字なし（'-' など）を None にするため、ここでは必須として弾く
        jsta_number = _validated_jsta_number(body.jsta_number)
        if not jsta_number:
            raise HTTPException(status_code=400, detail="日本連盟登録番号を入力してください")

        last_name = body.last_name.strip()
        first_name = body.first_name.strip()
        last_name_kana = body.last_name_kana.strip()
        first_name_kana = body.first_name_kana.strip()
        player = PlayerCreate(
            discord_id=None,
            player_name=f"{last_name} {first_name}",
            player_name_kana=f"{last_name_kana} {first_name_kana}",
            last_name=last_name,
            first_name=first_name,
            last_name_kana=last_name_kana,
            first_name_kana=first_name_kana,
            jsta_number=jsta_number,
            post_number=body.post_number.strip(),
            address=body.address.strip(),
            phone_number=body.phone_number.strip(),
            birth_date=body.birth_date.strip(),
            sex=body.sex,
            affiliated_club=body.affiliated_club.strip(),
            created_by=None,
        )
        row, created = await _register_player(player)
        return {
            'player_id': row.get('player_id'),
            'player_name': row.get('player_name'),
            'created': created,
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/players/discord/{discord_id}")
async def get_player_by_discord_id(discord_id: str):
    """Discord IDで選手を取得"""
    try:
        result = await db.execute_query(
            'player_mst',
            operation='select',
            filters={'discord_id': discord_id}
        )

        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        data = result.get('data', [])
        if not data:
            return None

        return data[0]
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/players/discord/{discord_id}")
async def update_player_by_discord_id(discord_id: str, player: PlayerUpdate):
    """Discord IDで選手情報を更新"""
    try:
        update_data = player.model_dump(exclude_none=True)
        if not update_data:
            raise HTTPException(status_code=400, detail="No fields to update")

        # 連盟番号は形式を検証して正規化する（'-' 等は未登録として扱う）
        if 'jsta_number' in update_data:
            update_data['jsta_number'] = _validated_jsta_number(update_data['jsta_number'])

        result = await db.execute_query(
            'player_mst',
            operation='update',
            filters={'discord_id': discord_id},
            data=update_data
        )

        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        data = result.get('data', [])
        if not data:
            raise HTTPException(status_code=404, detail="Player not found")

        return data[0]
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/players/{player_id}/update")
async def update_player_by_id(player_id: int, player: PlayerUpdate, actor_discord_id: Optional[str] = None):
    """選手IDで選手情報を更新（登録者本人または管理者のみ）"""
    try:
        await _assert_can_edit_player(player_id, actor_discord_id)

        update_data = player.model_dump(exclude_none=True)
        if not update_data:
            raise HTTPException(status_code=400, detail="No fields to update")

        # 連盟番号は形式を検証して正規化する（'-' 等は未登録として扱う）
        if 'jsta_number' in update_data:
            update_data['jsta_number'] = _validated_jsta_number(update_data['jsta_number'])

        result = await db.execute_query(
            'player_mst',
            operation='update',
            filters={'player_id': player_id},
            data=update_data
        )

        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        data = result.get('data', [])
        if not data:
            raise HTTPException(status_code=404, detail="Player not found")

        return data[0]
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/players/{player_id}/link-discord")
async def link_discord(player_id: int, body: LinkDiscordBody):
    """既存選手にDiscord IDを紐付ける"""
    try:
        # Check if discord_id is already used by another player
        existing = await db.execute_query(
            'player_mst',
            operation='select',
            filters={'discord_id': body.discord_id}
        )
        if existing.get('data'):
            raise HTTPException(status_code=409, detail="このDiscord IDは既に別の選手に登録されています")

        result = await db.execute_query(
            'player_mst',
            operation='update',
            filters={'player_id': player_id},
            data={'discord_id': body.discord_id}
        )
        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        return {"success": True, "message": "Discord IDを紐付けました"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/players/{player_id}/permissions")
async def update_player_permissions(player_id: int, permissions: PlayerPermissionUpdate):
    """選手の権限を更新"""
    try:
        # 選手の存在確認
        result = await db.execute_query(
            'player_mst',
            operation='select',
            filters={'player_id': player_id}
        )

        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        data = result.get('data', [])
        if not data:
            raise HTTPException(status_code=404, detail="Player not found")

        # 提供されたフィールドのみ更新
        update_data = permissions.model_dump(exclude_none=True)
        if not update_data:
            return {"success": True, "message": "権限を更新しました"}

        if 'view_all_players' in update_data:
            if update_data['view_all_players'] not in (0, 1):
                raise HTTPException(status_code=400, detail="view_all_players は 0 か 1 です")
            await _ensure_view_all_column()

        result = await db.execute_query(
            'player_mst',
            operation='update',
            filters={'player_id': player_id},
            data=update_data
        )

        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        return {"success": True, "message": "権限を更新しました"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/players/{player_id}/ward-flags")
async def update_player_ward_flags(player_id: int, flags: PlayerWardFlagsUpdate):
    """選手の区登録状況を更新"""
    try:
        result = await db.execute_query(
            'player_mst',
            operation='select',
            filters={'player_id': player_id}
        )

        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        if not result.get('data'):
            raise HTTPException(status_code=404, detail="Player not found")

        update_data = {k: v for k, v in flags.model_dump().items() if v is not None}
        if not update_data:
            return {"success": True, "message": "区登録状況を更新しました"}

        result = await db.execute_query(
            'player_mst',
            operation='update',
            filters={'player_id': player_id},
            data=update_data
        )

        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        return {"success": True, "message": "区登録状況を更新しました"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/players/{player_id}/entry-restriction")
async def update_player_entry_restriction(player_id: int, body: PlayerEntryRestrictionUpdate):
    """選手の大会参加制限フラグを更新（管理者用）

    ONにすると、その選手（discord_id）は解除するまで大会申込ができなくなる。
    """
    try:
        result = await db.execute_query(
            'player_mst',
            operation='select',
            filters={'player_id': player_id}
        )

        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        if not result.get('data'):
            raise HTTPException(status_code=404, detail="Player not found")

        result = await db.execute_query(
            'player_mst',
            operation='update',
            filters={'player_id': player_id},
            data={'entry_restriction_flg': 1 if body.entry_restriction_flg else 0}
        )

        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        state = "設定" if body.entry_restriction_flg else "解除"
        return {"success": True, "message": f"大会参加制限を{state}しました"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/players/{player_id}/qualifications")
async def update_player_qualifications(player_id: int, quals: PlayerQualificationUpdate):
    """選手の資格情報を更新（管理者用）"""
    try:
        result = await db.execute_query(
            'player_mst',
            operation='select',
            filters={'player_id': player_id}
        )

        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        if not result.get('data'):
            raise HTTPException(status_code=404, detail="Player not found")

        update_data = {}
        for k, v in quals.model_dump().items():
            if v is not None:
                update_data[k] = v if v != '' else None

        if not update_data:
            return {"success": True, "message": "資格情報を更新しました"}

        result = await db.execute_query(
            'player_mst',
            operation='update',
            filters={'player_id': player_id},
            data=update_data
        )

        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        return {"success": True, "message": "資格情報を更新しました"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/players/import-csv")
async def import_csv(file: UploadFile = File(...)):
    """CSVから選手情報を補完（空欄のみ埋める）"""
    try:
        content = await file.read()
        # BOM付きUTF-8対応
        text = content.decode('utf-8-sig')
        reader = csv.DictReader(io.StringIO(text))

        # 全選手を取得
        all_players = await db.execute_query('player_mst', operation='select')
        players = all_players.get('data', [])

        # jsta_numberとplayer_nameでインデックス作成
        by_jsta = {}
        by_name = {}
        for p in players:
            if p.get('jsta_number'):
                by_jsta[p['jsta_number']] = p
            if p.get('player_name'):
                by_name[p['player_name']] = p

        updated = 0
        skipped = 0
        not_found = []

        for row in reader:
            jsta = row.get('会員番号', '').strip()
            name = (row.get('姓', '').strip() + row.get('名', '').strip())
            kana = (row.get('姓フリガナ', '').strip() + row.get('名フリガナ', '').strip())
            sex_str = row.get('性別', '').strip()
            birth = row.get('生年月日', '').strip()
            club = row.get('団体名', '').strip()
            skill = row.get('技術等級コード', '').strip().strip('"')
            skill_date = row.get('技術等級認定日', '').strip().strip('"')
            referee = row.get('公認審判員コード', '').strip().strip('"')
            referee_dt = row.get('公認審判員認定日', '').strip().strip('"')
            referee_exp = row.get('公認審判有効期限', '').strip().strip('"')

            # 既存選手を検索: jsta_number優先、なければ名前
            player = by_jsta.get(jsta) if jsta else None
            if not player and name:
                player = by_name.get(name)

            if not player:
                not_found.append(name or jsta)
                continue

            # 空欄のみ埋める
            fill = {}
            if not player.get('jsta_number') and jsta:
                fill['jsta_number'] = jsta
            if not player.get('player_name_kana') and kana:
                fill['player_name_kana'] = kana
            if player.get('sex') is None and sex_str:
                fill['sex'] = 0 if sex_str == '男' else 1
            if not player.get('birth_date') and birth:
                fill['birth_date'] = birth.replace('/', '-')
            if not player.get('affiliated_club') and club:
                fill['affiliated_club'] = club
            if not player.get('skill_grade') and skill:
                fill['skill_grade'] = skill
            if not player.get('skill_grade_date') and skill_date:
                fill['skill_grade_date'] = skill_date.replace('/', '-')
            if not player.get('referee_qualification') and referee:
                fill['referee_qualification'] = referee
            if not player.get('referee_date') and referee_dt:
                fill['referee_date'] = referee_dt.replace('/', '-')
            if not player.get('referee_expiry') and referee_exp:
                # YYYY/MM/DD → YYYY-MM
                fill['referee_expiry'] = referee_exp.replace('/', '-')[:7]

            if fill:
                await db.execute_query(
                    'player_mst',
                    operation='update',
                    filters={'player_id': player['player_id']},
                    data=fill
                )
                updated += 1
            else:
                skipped += 1

        return {
            "success": True,
            "updated": updated,
            "skipped": skipped,
            "not_found": not_found,
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/players/{player_id}")
async def delete_player(player_id: int):
    """選手を削除"""
    try:
        existing = await db.execute_query(
            'player_mst',
            operation='select',
            filters={'player_id': player_id}
        )
        if not existing.get('data'):
            raise HTTPException(status_code=404, detail="選手が見つかりません")

        result = await db.execute_query(
            'player_mst',
            operation='delete',
            filters={'player_id': player_id}
        )
        if result.get('error'):
            raise HTTPException(status_code=500, detail=result['error'])

        return {"success": True, "message": "選手を削除しました"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

