// チーム分けドラフト（ログイン不要のページ /team-draft）の型・時間・色。
// 演出の長さはここで決める。サーバー（backend/api/team_draft_logic.py）は開始時刻だけを持つ。

export const TEAM_DRAFT_PATH = '/team-draft'

// 本番はルート直下、プレビュー環境は /preview/ 配下で動くため、末尾一致で判定する
export function isTeamDraftPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, '').endsWith(TEAM_DRAFT_PATH)
}

export type DraftPhase = 'lobby' | 'leader_lottery' | 'order_roulette' | 'drafting' | 'done'

export type Position = 'front' | 'back'

export const POSITION_LABEL: Record<Position, string> = { front: '前衛', back: '後衛' }

export interface DraftParticipant {
  id: string
  name: string
  /** 前衛・後衛。前の版で参加した人は無い（どちらとしても扱う） */
  position?: Position | null
  /** 顔写真の版の番号（登録していなければ無い） */
  photo?: number | null
}

export interface DraftPick {
  leader: string
  player: string
  round: number
  /** 4巡目以降の番の通し番号（0から）。ペアの2人は同じ値 */
  turn?: number
  at: number
}

/** 同時指名（1〜3巡目）の一斉公開1回分。被った選手（contests）はくじで交渉権が決まった */
export interface R1Event {
  attempt: number
  /** 何巡目の同時指名か（古いドラフトには無いので、そのときは1巡目） */
  round?: number
  at: number
  bids: { leader: string; player: string }[]
  contests: { player: string; leaders: string[]; winner: string }[]
  /** 進行役が押した時刻。1チームずつめくり（bids の数）、続いて重複のくじを1件ずつ回す */
  steps?: number[]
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
  /** 進行役が「次を抽選」を押した時刻（1人目は開始時）。この時刻から1人分のスロットを回す */
  lottery_steps?: number[]
  order: string[]
  order_roulette_at: number | null
  /** 進行役がルーレットを回した時刻。回すのはチーム数-1回 */
  roulette_steps?: number[]
  picks: DraftPick[]
  /** 1巡目で指名を済ませたリーダー（中身は一斉公開まで返ってこない） */
  bid_leaders: string[]
  /** 参加にパスコードが要るか（パスコードそのものは返らない） */
  has_passcode?: boolean
  r1_events: R1Event[]
  /** 4巡目以降に指名するペア（進行役がランダムに組む。前衛を先に並べる。余りは1人の組） */
  pairs?: string[][]
  /** ペアを組んだ時刻。ここからシャッフルの演出が流れる */
  pairing_at?: number | null
  /** 進行役が事前に決めておくペア。2人とも最後まで残っていれば（余ったら）ペアにする */
  preset_pairs?: string[][]
  draft_started_at: number | null
  done_at: number | null
}

// リーダーのくじ引き: 1人分のスロットが回って止まるまで（次は進行役が押す）
export const LOTTERY_SPIN_MS = 3400
// 順番のルーレット: 1回分が回って止まるまで（次は進行役が押す）
export const ROULETTE_SPIN_MS = 4200
// 指名の発表
export const PICK_REVEAL_MS = 5200
// 1巡目の一斉公開: 進行役が押すたびに1チームめくる → 重複のくじを1件ずつ回す → まとめ
// めくった指名は全画面で大きく発表する。そのあいだは次をめくれない
export const R1_CARD_MS = 3000
export const R1_CONTEST_SPIN_FROM = 1200
export const R1_CONTEST_SPIN_MS = 3200
export const R1_SUMMARY_MS = 3200

export function r1StepCount(e: R1Event): number {
  return e.bids.length + e.contests.length
}

/** 直前に押した1つ分の演出が終わる時刻（ここから次を押せる） */
export function r1StepReadyAt(e: R1Event): number {
  const steps = e.steps ?? []
  if (steps.length === 0) return e.at
  const last = steps[steps.length - 1]
  return last + (steps.length <= e.bids.length ? R1_CARD_MS : R1_CONTEST_SPIN_FROM + R1_CONTEST_SPIN_MS)
}

// 最後が重複のくじだったときは、当たったチームを見せてからまとめに進む
export const R1_WINNER_HOLD_MS = 2200

/** めくり終わって、まとめを出す時刻。めくり終わるまでは Infinity */
export function r1SummaryAt(e: R1Event): number {
  if ((e.steps ?? []).length < r1StepCount(e)) return Infinity
  return r1StepReadyAt(e) + (e.contests.length > 0 ? R1_WINNER_HOLD_MS : 0)
}

/** 一斉公開の画面を閉じる時刻。めくり終わるまでは閉じない */
export function r1EventEndsAt(e: R1Event): number {
  return r1SummaryAt(e) + R1_SUMMARY_MS
}

// チーム発表: 1チームずつ出す間隔
export const ANNOUNCE_STEP_MS = 2200

/** リーダー抽選が最後の1人まで止まる時刻。進行役がまだ全員分を回していなければ Infinity */
export function lotteryEndsAt(s: DraftState): number {
  const steps = s.lottery_steps ?? []
  if (steps.length < s.team_count) return Infinity
  return steps[steps.length - 1] + LOTTERY_SPIN_MS + 800
}

// 最後の1人は回さずに決まるので、回すのはチーム数-1回
export function rouletteEndsAt(s: DraftState): number {
  const steps = s.roulette_steps ?? []
  if (steps.length < s.team_count - 1) return Infinity
  return steps[steps.length - 1] + ROULETTE_SPIN_MS + 1600
}

export function announceStartsAt(s: DraftState): number {
  const last = s.picks[s.picks.length - 1]
  const ev = s.r1_events?.[s.r1_events.length - 1]
  // 同時指名の公開で終わったとき（参加者が少ないとき）は、その演出が終わってから
  if (last && last.round <= simRounds(s) && ev) return r1EventEndsAt(ev)
  return (s.done_at ?? 0) + PICK_REVEAL_MS
}

export function totalPicks(s: DraftState): number {
  return s.participants.length - s.team_count
}

/** 全部で何巡になるか。4巡目以降はペア（2人）を1回の番で取るので、その分少なくなる */
export function totalRounds(s: DraftState): number {
  const n = simRounds(s)
  const restAfterSim = totalPicks(s) - n * s.team_count
  if (restAfterSim <= 0) return n
  let turns: number
  if (s.pairs?.length) {
    turns = turnsTaken(s) + openPairs(s).length
  } else {
    turns = Math.ceil(restAfterSim / 2)
  }
  return n + Math.ceil(turns / s.team_count)
}

// 全リーダーが同時に指名する巡の数（サーバーの SIM_ROUNDS と揃える）
export const SIM_ROUNDS = 3

/** 同時指名にする巡の数。全チームが1人ずつ指名できる巡だけ */
export function simRounds(s: DraftState): number {
  return Math.min(SIM_ROUNDS, Math.floor(totalPicks(s) / s.team_count))
}

/** いま同時指名をしている巡（1から）。同時指名の巡が全部終わっていれば null */
export function currentSimRound(s: DraftState): number | null {
  for (let r = 1; r <= simRounds(s); r++) {
    if (s.picks.filter(p => p.round === r).length < s.team_count) return r
  }
  return null
}

export function simDone(s: DraftState): boolean {
  return currentSimRound(s) === null
}

/** いまの同時指名の巡で、指名がまだ決まっていないリーダー（指名順の並び） */
export function pendingBidders(s: DraftState): string[] {
  const r = currentSimRound(s)
  if (r === null) return []
  const done = new Set(s.picks.filter(p => p.round === r).map(p => p.leader))
  return (s.order.length ? s.order : s.leaders).filter(l => !done.has(l))
}

/** 同時指名のくじで外れた回数（リーダーごと） */
export function lossCounts(s: DraftState): Map<string, number> {
  const counts = new Map<string, number>(s.leaders.map(l => [l, 0]))
  for (const e of s.r1_events ?? []) {
    for (const c of e.contests) {
      for (const l of c.leaders) if (l !== c.winner) counts.set(l, (counts.get(l) ?? 0) + 1)
    }
  }
  return counts
}

/** 1人ずつ指名する巡の順番。外れが多いチームから、同じならルーレットの順 */
export function priorityOrder(s: DraftState): string[] {
  const losses = lossCounts(s)
  const order = s.order.length ? s.order : s.leaders
  return [...order].sort((a, b) => (losses.get(b) ?? 0) - (losses.get(a) ?? 0) || order.indexOf(a) - order.indexOf(b))
}

/** 同時指名のあとの k 番目（0から）の指名をするリーダー。毎巡同じ順番 */
export function sequentialLeader(s: DraftState, k: number): string {
  const prio = priorityOrder(s)
  return prio[k % prio.length]
}

/** 同時指名のあとの指名（4巡目以降） */
export function seqPicks(s: DraftState): DraftPick[] {
  const n = simRounds(s)
  return s.picks.filter(p => p.round > n)
}

/** 同時指名のあとに済んだ番の数（ペアは2人で1回。サーバーの turns_taken と揃える） */
export function turnsTaken(s: DraftState): number {
  return new Set(seqPicks(s).map((p, i) => (p.turn ?? `old-${i}`))).size
}

/** 4巡目以降で、いま指名する番のリーダー（同時指名の間は null） */
export function currentLeader(s: DraftState): string | null {
  if (s.phase !== 'drafting' || s.order.length === 0) return null
  if (s.picks.length >= totalPicks(s) || !simDone(s)) return null
  return sequentialLeader(s, turnsTaken(s))
}

export function positionOf(s: DraftState, pid: string): Position | null {
  return s.participants.find(p => p.id === pid)?.position ?? null
}

/** まだ指名されていないペア */
export function openPairs(s: DraftState): string[][] {
  const taken = new Set(s.picks.map(p => p.player))
  return (s.pairs ?? []).filter(pair => !pair.some(id => taken.has(id)))
}

// ペア分けの演出: 全員の札を山にしてカードのように混ぜ、2枚ずつペアの枠へ配っていく
export const PAIR_SHUFFLE_MS = 3000
export const PAIR_SETTLE_STEP_MS = 520
export const PAIR_HOLD_MS = 2600

/** ペア分けの演出が終わる時刻（ペアがまだ無ければ null） */
export function pairingEndsAt(s: DraftState): number | null {
  if (!s.pairing_at || !s.pairs?.length) return null
  return s.pairing_at + PAIR_SHUFFLE_MS + s.pairs.length * PAIR_SETTLE_STEP_MS + PAIR_HOLD_MS
}

/**
 * チームごとの最終的な人数（リーダー以外）の見込み。
 * 4巡目以降は、残りのペアを2人の組から順に、外れが多い順の番で取るとして数える。
 */
export function slotCounts(s: DraftState): Map<string, number> {
  const counts = new Map<string, number>(s.order.map(l => [l, s.picks.filter(p => p.leader === l).length]))
  if (!simDone(s)) {
    for (const l of s.order) counts.set(l, simRounds(s))
    return counts
  }
  let sizes: number[]
  if (s.pairs?.length) {
    sizes = openPairs(s).map(p => p.length).sort((a, b) => b - a)
  } else {
    // ペアを組む前は、残りの人数を2人ずつ（最後に1人余れば1人）として数える
    const rest = totalPicks(s) - s.picks.length
    sizes = [...Array(Math.floor(rest / 2)).fill(2), ...(rest % 2 ? [1] : [])]
  }
  sizes.forEach((size, i) => {
    const l = sequentialLeader(s, turnsTaken(s) + i)
    counts.set(l, (counts.get(l) ?? 0) + size)
  })
  return counts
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
/** 参加者用URLの入口で入れたパスコード（一度入れた端末は聞き直さない） */
export const passKey = (id: string) => `team_draft_pass_${id}`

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
/** 閲覧用URL。開いた人は参加も操作もできず、様子を見るだけ */
export function viewUrl(id: string, location: { origin: string; pathname: string } = window.location): string {
  return `${draftUrl(id, location)}&view`
}

export function hostUrl(id: string, token: string, location: { origin: string; pathname: string } = window.location): string {
  return `${adminUrl(id, location)}&host=${encodeURIComponent(token)}`
}
