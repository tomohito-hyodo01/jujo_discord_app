// チーム分けドラフト（ログイン不要のページ /team-draft）の型・時間・色。
// 演出の長さはここで決める。サーバー（backend/api/team_draft_logic.py）は開始時刻だけを持つ。

export const TEAM_DRAFT_PATH = '/team-draft'

// 本番はルート直下、プレビュー環境は /preview/ 配下で動くため、末尾一致で判定する
export function isTeamDraftPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, '').endsWith(TEAM_DRAFT_PATH)
}

export type DraftPhase = 'lobby' | 'leader_lottery' | 'order_roulette' | 'drafting' | 'done'

export interface DraftParticipant {
  id: string
  name: string
}

export interface DraftPick {
  leader: string
  player: string
  round: number
  at: number
}

export interface DraftState {
  id: string
  version: number
  server_time: number
  title: string
  phase: DraftPhase
  team_count: number
  participants: DraftParticipant[]
  leader_candidates: string[]
  leaders: string[]
  leader_lottery_at: number | null
  order: string[]
  order_roulette_at: number | null
  picks: DraftPick[]
  draft_started_at: number | null
  done_at: number | null
}

// リーダーのくじ引き: 1人あたり「回転 → 決定の見せ場」
export const LOTTERY_SPIN_MS = 3400
export const LOTTERY_STEP_MS = 5200
// 順番のルーレット: 1回あたり「回転 → 止まった人を見せる」
export const ROULETTE_SPIN_MS = 4200
export const ROULETTE_STEP_MS = 5800
// 指名の発表
export const PICK_REVEAL_MS = 5200
// チーム発表: 1チームずつ出す間隔
export const ANNOUNCE_STEP_MS = 2200

export function lotteryEndsAt(s: DraftState): number {
  return (s.leader_lottery_at ?? 0) + s.team_count * LOTTERY_STEP_MS
}

// 最後の1人は回さずに決まるので、回すのはチーム数-1回
export function rouletteEndsAt(s: DraftState): number {
  return (s.order_roulette_at ?? 0) + (s.team_count - 1) * ROULETTE_STEP_MS + 1600
}

export function announceStartsAt(s: DraftState): number {
  return (s.done_at ?? 0) + PICK_REVEAL_MS
}

export function totalPicks(s: DraftState): number {
  return s.participants.length - s.team_count
}

export function totalRounds(s: DraftState): number {
  return Math.ceil(totalPicks(s) / s.team_count)
}

export function currentLeader(s: DraftState): string | null {
  if (s.phase !== 'drafting' || s.order.length === 0) return null
  if (s.picks.length >= totalPicks(s)) return null
  return s.order[s.picks.length % s.order.length]
}

export function availableIds(s: DraftState): string[] {
  const taken = new Set<string>([...s.leaders, ...s.picks.map(p => p.player)])
  return s.participants.filter(p => !taken.has(p.id)).map(p => p.id)
}

export function nameMap(s: DraftState): Map<string, string> {
  return new Map(s.participants.map(p => [p.id, p.name]))
}

// チームの色。くじで決まった順（leaders の並び）で固定し、最後まで同じ色を使う
export const TEAM_COLORS = [
  '#f59e0b', '#ef4444', '#3b82f6', '#10b981', '#a855f7', '#ec4899',
  '#14b8a6', '#f97316', '#6366f1', '#84cc16', '#06b6d4', '#e11d48',
]

export function teamColor(s: DraftState, leaderId: string): string {
  const i = s.leaders.indexOf(leaderId)
  return TEAM_COLORS[(i < 0 ? 0 : i) % TEAM_COLORS.length]
}

export function teamsOf(s: DraftState): { leader: string; members: string[] }[] {
  const leaders = s.order.length ? s.order : s.leaders
  const members = new Map<string, string[]>(leaders.map(l => [l, []]))
  for (const p of s.picks) members.get(p.leader)?.push(p.player)
  return leaders.map(l => ({ leader: l, members: members.get(l) ?? [] }))
}

// 演出用の決まった乱数。全員の画面で同じ並びになるよう、ドラフトIDなどから作る
export function seededRandom(seed: string): () => number {
  let h = 1779033703 ^ seed.length
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353)
    h = (h << 13) | (h >>> 19)
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    h ^= h >>> 16
    return (h >>> 0) / 4294967296
  }
}

export const easeOutCubic = (x: number) => 1 - Math.pow(1 - x, 3)
export const easeOutQuart = (x: number) => 1 - Math.pow(1 - x, 4)
export const clamp01 = (x: number) => Math.min(1, Math.max(0, x))

// この端末が参加した記録（参加者IDと合言葉）と、進行役の合言葉
export const seatKey = (id: string) => `team_draft_seat_${id}`
export const hostKey = (id: string) => `team_draft_host_${id}`

export interface Seat {
  id: string
  token: string
}

export function loadSeat(id: string): Seat | null {
  try {
    const raw = localStorage.getItem(seatKey(id))
    const seat = raw ? JSON.parse(raw) : null
    return seat && seat.id && seat.token ? seat : null
  } catch {
    return null
  }
}

function basePath(location: { pathname: string }): string {
  return location.pathname.includes('/preview/') ? '/preview' : ''
}

/** 参加者に配るURL */
export function draftUrl(id: string, location: { origin: string; pathname: string } = window.location): string {
  return `${location.origin}${basePath(location)}${TEAM_DRAFT_PATH}/?id=${id}`
}

/**
 * 進行役の画面のURL（参加者用URLに &admin を付けたもの）。
 * 進行役メニューはこのURLで開き、かつ端末に進行役の合言葉があるときだけ出す。
 * 参加者用URLは、進行役の端末で開いても参加者と同じ画面にする。
 */
export function adminUrl(id: string, location: { origin: string; pathname: string } = window.location): string {
  return `${draftUrl(id, location)}&admin`
}

/** 別の端末で進行するための管理用URL。開いた端末に合言葉を保存するので、参加者には配らない */
export function hostUrl(id: string, token: string, location: { origin: string; pathname: string } = window.location): string {
  return `${adminUrl(id, location)}&host=${encodeURIComponent(token)}`
}
