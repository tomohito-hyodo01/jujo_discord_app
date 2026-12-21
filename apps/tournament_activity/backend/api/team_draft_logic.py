#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
チーム分けドラフト（くじ引き）の進行ロジック

DBを使わない純粋な関数だけを置く。ルーター（api/routers/team_draft.py）は
状態(JSON)を読み、ここの apply_action で次の状態を作って保存する。

流れ:
  lobby          参加者とリーダー候補を決める（進行役だけが変更できる）
  leader_lottery リーダーをくじで選ぶ。結果はサーバーで決め、画面は時刻に合わせて演出する
  order_roulette 指名の順番をルーレットで決める
  drafting       決まった順番で、リーダーが残りの参加者を1人ずつ指名する（毎巡同じ順番）
  done           全員の所属が決まった

演出は「いつ始まったか」（*_at, サーバー時刻のミリ秒）をもとに各端末で再生する。
途中から開いた人も同じ場面から見られる。演出の長さは画面側（utils/teamDraft.ts）と揃える。
"""

import random
import time
from typing import Any, Dict, List, Optional

PHASES = ('lobby', 'leader_lottery', 'order_roulette', 'drafting', 'done')

MAX_PARTICIPANTS = 80
MAX_TEAMS = 12
MAX_NAME_LENGTH = 30

# 演出の開始までの待ち時間。全員の画面が次の状態を受け取るまでの猶予で、画面ではカウントダウンを出す
START_DELAY_MS = 3000


class DraftError(Exception):
    """利用者に見せる理由つきの失敗"""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


def now_ms() -> int:
    return int(time.time() * 1000)


def normalize_names(names: List[str]) -> List[str]:
    """前後の空白を除き、空欄と重複を落とす（順番は保つ）"""
    seen = set()
    result = []
    for raw in names or []:
        name = ' '.join(str(raw).split())
        if not name or name in seen:
            continue
        if len(name) > MAX_NAME_LENGTH:
            raise DraftError(f'名前が長すぎます（{MAX_NAME_LENGTH}文字まで）: {name}')
        seen.add(name)
        result.append(name)
    return result


def build_config(title: str, team_count: int, participants: List[str], leader_candidates: Optional[List[str]]) -> Dict[str, Any]:
    """参加者・リーダー候補・チーム数を検証して、lobby の状態に入れる値を作る"""
    names = normalize_names(participants)
    if team_count < 2 or team_count > MAX_TEAMS:
        raise DraftError(f'チーム数は2〜{MAX_TEAMS}にしてください')
    if len(names) > MAX_PARTICIPANTS:
        raise DraftError(f'参加者は{MAX_PARTICIPANTS}人までです')
    if len(names) < team_count * 2:
        raise DraftError(f'{team_count}チームに分けるには参加者が{team_count * 2}人以上必要です（いま{len(names)}人）')

    participant_list = [{'id': f'p{i + 1}', 'name': n} for i, n in enumerate(names)]
    id_by_name = {p['name']: p['id'] for p in participant_list}

    if leader_candidates is None:
        candidate_ids = [p['id'] for p in participant_list]
    else:
        candidate_ids = [id_by_name[n] for n in normalize_names(leader_candidates) if n in id_by_name]
    if len(candidate_ids) < team_count:
        raise DraftError(f'リーダー候補が{team_count}人以上必要です（いま{len(candidate_ids)}人）')

    clean_title = ' '.join(str(title or '').split())[:60] or 'チーム分けドラフト'
    return {
        'title': clean_title,
        'team_count': team_count,
        'participants': participant_list,
        'leader_candidates': candidate_ids,
    }


def new_state(config: Dict[str, Any]) -> Dict[str, Any]:
    state = {'phase': 'lobby'}
    state.update(config)
    _clear_results(state)
    return state


def _clear_results(state: Dict[str, Any]) -> None:
    state['phase'] = 'lobby'
    state['leaders'] = []
    state['leader_lottery_at'] = None
    state['order'] = []
    state['order_roulette_at'] = None
    state['picks'] = []
    state['draft_started_at'] = None
    state['done_at'] = None


def total_picks(state: Dict[str, Any]) -> int:
    """リーダー以外の全員が指名されたら終わり"""
    return len(state['participants']) - state['team_count']


def current_leader(state: Dict[str, Any]) -> Optional[str]:
    """いま指名する番のリーダーID（ドラフト中でなければ None）"""
    if state['phase'] != 'drafting' or not state['order']:
        return None
    if len(state['picks']) >= total_picks(state):
        return None
    return state['order'][len(state['picks']) % len(state['order'])]


def available_ids(state: Dict[str, Any]) -> List[str]:
    taken = set(state['leaders']) | {p['player'] for p in state['picks']}
    return [p['id'] for p in state['participants'] if p['id'] not in taken]


def apply_action(
    state: Dict[str, Any],
    action: str,
    *,
    is_host: bool,
    payload: Optional[Dict[str, Any]] = None,
    now: Optional[int] = None,
    rng: Optional[random.Random] = None,
) -> Dict[str, Any]:
    """操作を1つ適用した新しい状態を返す（引数の state は変えない）"""
    payload = payload or {}
    now = now if now is not None else now_ms()
    rng = rng or random.SystemRandom()
    s = {k: (list(v) if isinstance(v, list) else v) for k, v in state.items()}
    phase = s['phase']

    def require_host():
        if not is_host:
            raise DraftError('進行役の端末でだけ操作できます', status=403)

    if action == 'configure':
        require_host()
        if phase != 'lobby':
            raise DraftError('参加者を変えられるのは、くじ引きを始める前だけです')
        config = build_config(
            payload.get('title', s['title']),
            int(payload.get('team_count', s['team_count'])),
            payload.get('participants') or [],
            payload.get('leader_candidates'),
        )
        s.update(config)
        return s

    if action == 'start_lottery':
        require_host()
        if phase != 'lobby':
            raise DraftError('リーダーのくじ引きはもう始まっています')
        s['leaders'] = rng.sample(s['leader_candidates'], s['team_count'])
        s['leader_lottery_at'] = now + START_DELAY_MS
        s['phase'] = 'leader_lottery'
        return s

    if action == 'start_roulette':
        require_host()
        if phase != 'leader_lottery':
            raise DraftError('リーダーが決まってから順番を決めます')
        order = list(s['leaders'])
        rng.shuffle(order)
        s['order'] = order
        s['order_roulette_at'] = now + START_DELAY_MS
        s['phase'] = 'order_roulette'
        return s

    if action == 'start_draft':
        require_host()
        if phase != 'order_roulette':
            raise DraftError('順番が決まってからドラフトを始めます')
        s['draft_started_at'] = now
        s['phase'] = 'drafting'
        return s

    if action == 'pick':
        if phase != 'drafting':
            raise DraftError('いまは指名できません')
        # 画面の表示が古いまま押されたときに、別の巡の指名として入らないようにする。
        # 番の判定より先に見て、二重に押したときも「先に入った」と伝える
        expected = payload.get('pick_index')
        if expected is not None and int(expected) != len(s['picks']):
            raise DraftError('ほかの指名が先に入りました。画面を確認してください', status=409)
        leader = current_leader(s)
        actor = payload.get('actor')
        if not is_host and actor != leader:
            raise DraftError('あなたの指名の番ではありません', status=403)
        player = payload.get('player')
        if player not in available_ids(s):
            raise DraftError('その人はもう指名されています', status=409)
        index = len(s['picks'])
        s['picks'] = s['picks'] + [{
            'leader': leader,
            'player': player,
            'round': index // s['team_count'] + 1,
            'at': now,
        }]
        if len(s['picks']) >= total_picks(s):
            s['phase'] = 'done'
            s['done_at'] = now
        return s

    if action == 'undo':
        require_host()
        if phase not in ('drafting', 'done') or not s['picks']:
            raise DraftError('取り消せる指名がありません')
        s['picks'] = s['picks'][:-1]
        s['phase'] = 'drafting'
        s['done_at'] = None
        return s

    if action == 'reset':
        require_host()
        _clear_results(s)
        return s

    raise DraftError('不明な操作です')


def teams_of(state: Dict[str, Any]) -> List[Dict[str, Any]]:
    """リーダーごとのメンバー（指名順）。順番が決まっていればその順に並べる"""
    leaders = state['order'] or state['leaders']
    members = {lid: [] for lid in leaders}
    for p in state['picks']:
        members.setdefault(p['leader'], []).append(p['player'])
    return [{'leader': lid, 'members': members.get(lid, [])} for lid in leaders]
