#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
新規メンバー対応Cog

1. サーバーに人が参加したら「メンバー関連」チャンネルに知らせる（ロールの付け忘れ防止）
2. クラブのロールが初めて付いたら、本人にポータルサイトの案内をDMし、結果をチャンネルに出す

Discord Developer Portal の「Server Members Intent」がオンであることが前提
（オフのまま intents.members を要求すると Bot が起動できない）。
Bot の停止中に起きた参加・ロール付与は拾えない。
"""

import os

import discord
from discord.ext import commands

GUILD_ID = int(os.getenv('DISCORD_GUILD_ID') or '1427113747306123409')
# 「メンバー関連」チャンネル
MEMBER_CHANNEL_ID = int(os.getenv('MEMBER_CHANNEL_ID') or '1584089188033364118')

# ポータルにログインできるロール。
# backend の api/routers/oauth2.py の ROLE_MEMBER_LEVEL_MAP と揃える
CLUB_ROLE_IDS = {
    1485309908424593589,  # 正会員（都連登録者）
    1485310538807377991,  # 準会員
    1485311046993448980,  # ゲスト
}

GUIDE_MESSAGE = """十条クラブへようこそ！
会員用のポータルサイトを使えるようになりました。
練習参加、大会申込はポータルサイトから行って下さい。

▼ポータルサイト
https://tournament.jujo-softtennis.com/

▼使い方（初めての方はこちら）
https://tournament.jujo-softtennis.com/manual"""


def has_club_role(member) -> bool:
    return any(role.id in CLUB_ROLE_IDS for role in member.roles)


def member_label(member) -> str:
    """表示名とメンション（押すとプロフィールが開き、そこからロールを付けられる）"""
    return f'{discord.utils.escape_markdown(member.display_name)}さん（{member.mention}）'


class MemberOnboardingCog(commands.Cog):
    """参加通知とポータル案内"""

    def __init__(self, bot: commands.Bot):
        self.bot = bot

    async def _post(self, text: str):
        """「メンバー関連」チャンネルに投稿する。失敗しても Bot の処理は止めない"""
        try:
            channel = self.bot.get_channel(MEMBER_CHANNEL_ID) or await self.bot.fetch_channel(MEMBER_CHANNEL_ID)
            # 本人に通知が飛ばないよう、メンションは表示だけにする
            await channel.send(text, allowed_mentions=discord.AllowedMentions.none())
        except discord.HTTPException as e:
            print(f'❌ メンバー関連チャンネルへの投稿に失敗: {e}')

    @commands.Cog.listener()
    async def on_member_join(self, member: discord.Member):
        if member.bot or member.guild.id != GUILD_ID:
            return
        print(f'👋 メンバー参加: {member.id}')
        await self._post(f'{member_label(member)}が参加しました。ロールを付けてください。')

    @commands.Cog.listener()
    async def on_member_update(self, before: discord.Member, after: discord.Member):
        if after.bot or after.guild.id != GUILD_ID:
            return
        # ロールが無い状態から付いたときだけ。準会員→正会員などの変更では送らない
        if has_club_role(before) or not has_club_role(after):
            return

        try:
            await after.send(GUIDE_MESSAGE)
        except discord.HTTPException as e:
            # DMを受け取らない設定の人は Forbidden（HTTPException の一種）になる
            print(f'⚠️ ポータル案内のDMに失敗: {after.id} {e}')
            await self._post(f'{member_label(after)}にDMを送れませんでした。手動で案内してください。')
            return

        print(f'📨 ポータル案内のDMを送信: {after.id}')
        await self._post(f'{member_label(after)}にポータルサイトの案内を送りました。')


async def setup(bot: commands.Bot):
    """Cogをセットアップ"""
    await bot.add_cog(MemberOnboardingCog(bot))
