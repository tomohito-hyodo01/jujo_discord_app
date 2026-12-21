#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""新規メンバー対応Cogのテスト（Discordには接続しない）

実行: python test_member_onboarding.py
"""

import asyncio
import sys
from types import SimpleNamespace as NS

import discord

from cogs import member_onboarding as mo

sys.stdout.reconfigure(encoding='utf-8')

REGULAR, ASSOCIATE, GUEST = 1485309908424593589, 1485310538807377991, 1485311046993448980
failures = []


def check(name, actual, expected):
    ok = actual == expected
    print(('✅' if ok else '❌'), name, '' if ok else f'\n   期待 {expected!r}\n   実際 {actual!r}')
    if not ok:
        failures.append(name)


def http_error(cls, status):
    return cls(NS(status=status, reason='test'), 'test')


class Channel:
    def __init__(self, error=None):
        self.posts, self.error = [], error

    async def send(self, text, allowed_mentions=None):
        if self.error:
            raise self.error
        assert allowed_mentions.to_dict() == {'parse': []}, 'メンションで通知が飛ぶ'
        self.posts.append(text)


class Member:
    def __init__(self, roles=(), bot=False, guild=mo.GUILD_ID, error=None):
        self.id, self.display_name, self.mention = 1, '見本_太郎', '<@1>'
        self.roles = [NS(id=r) for r in (guild, *roles)]
        self.bot, self.guild, self.error, self.dms = bot, NS(id=guild), error, []

    async def send(self, text):
        if self.error:
            raise self.error
        self.dms.append(text)


def make(channel, cached=True):
    async def fetch_channel(_):
        return channel
    return mo.MemberOnboardingCog(NS(get_channel=lambda _: channel if cached else None, fetch_channel=fetch_channel))


def update(before, after, channel=None, **kw):
    channel = channel or Channel()
    member = Member(after, **kw)
    asyncio.run(make(channel).on_member_update(Member(before, **kw), member))
    return len(member.dms), channel.posts


def join(**kw):
    channel = Channel()
    asyncio.run(make(channel).on_member_join(Member(**kw)))
    return channel.posts


NAME = '見本\\_太郎さん（<@1>）'
SENT = (1, [f'{NAME}にポータルサイトの案内を送りました。'])
FAILED = (0, [f'{NAME}にDMを送れませんでした。手動で案内してください。'])
NOTHING = (0, [])

check('参加を知らせる', join(), [f'{NAME}が参加しました。ロールを付けてください。'])
check('Botの参加は知らせない', join(bot=True), [])
check('別サーバーの参加は知らせない', join(guild=999), [])

for label, role in (('正会員', REGULAR), ('準会員', ASSOCIATE), ('ゲスト', GUEST)):
    check(f'{label}が初めて付いたら送る', update([], [role]), SENT)
check('関係ないロールがある人に付いても送る', update([5], [5, GUEST]), SENT)
check('準会員→正会員では送らない', update([ASSOCIATE], [REGULAR]), NOTHING)
check('ロール追加では送らない', update([GUEST], [GUEST, REGULAR]), NOTHING)
check('ロールを外しても送らない', update([GUEST], []), NOTHING)
check('関係ないロールでは送らない', update([], [5]), NOTHING)
check('ニックネーム変更などでは送らない', update([GUEST], [GUEST]), NOTHING)
check('Botには送らない', update([], [GUEST], bot=True), NOTHING)
check('別サーバーでは送らない', update([], [GUEST], guild=999), NOTHING)
check('DM拒否ならチャンネルに出す', update([], [GUEST], error=http_error(discord.Forbidden, 403)), FAILED)
check('Discord側の障害でもチャンネルに出す', update([], [GUEST], error=http_error(discord.DiscordServerError, 500)), FAILED)
check('チャンネルに投稿できなくてもDMは届き、例外で止まらない',
      update([], [GUEST], channel=Channel(http_error(discord.Forbidden, 403))), (1, []))

uncached = Channel()
asyncio.run(make(uncached, cached=False).on_member_join(Member()))
check('チャンネルがキャッシュに無ければ取得する', len(uncached.posts), 1)

check('案内に使い方のURLが入っている', 'https://tournament.jujo-softtennis.com/manual' in mo.GUIDE_MESSAGE, True)

print(f'\n失敗: {len(failures)}件')
sys.exit(1 if failures else 0)
