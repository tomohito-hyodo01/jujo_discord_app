import { useMemo } from 'react'
import {
  type DraftState, LOTTERY_SPIN_MS, LOTTERY_STEP_MS, clamp01, easeOutCubic, nameMap, seededRandom, teamColor,
} from '../../utils/teamDraft'
import { Confetti, Countdown } from './effects'

const ROW_H = 64
const TICKS = 46

/**
 * リーダーのくじ引き。結果はサーバーで決まっていて、ここでは開始時刻からの経過で
 * スロットを回し、1人ずつ止めて見せる。途中から開いた人も同じ場面から見られる。
 */
export default function LeaderLottery({ draft, now }: { draft: DraftState; now: number }) {
  const names = useMemo(() => nameMap(draft), [draft])
  const T = draft.team_count
  const elapsed = now - (draft.leader_lottery_at ?? now)
  const step = Math.max(0, Math.floor(elapsed / LOTTERY_STEP_MS))
  const tau = elapsed - step * LOTTERY_STEP_MS
  const finished = step >= T
  const revealed = elapsed < 0 ? 0 : finished ? T : step + (tau >= LOTTERY_SPIN_MS ? 1 : 0)

  // スロットに流す名前の並び。全員の画面で同じになるよう、ドラフトIDと何人目かで決める。
  // だれがリーダー候補かは参加者に見せないので、候補だけでなく参加者全員の名前を流す
  const reels = useMemo(() => draft.leaders.map((target, i) => {
    const taken = new Set(draft.leaders.slice(0, i))
    const pool = draft.participants.map(p => p.id).filter(id => !taken.has(id))
    const rand = seededRandom(`${draft.id}-lottery-${i}`)
    const seq: string[] = []
    for (let k = 0; k < TICKS + 3; k++) {
      let pick = pool[Math.floor(rand() * pool.length)]
      // 止まる直前に正解が見えてしまわないようにする
      if (pool.length > 1 && k >= TICKS - 2 && k <= TICKS + 2 && k !== TICKS) {
        while (pick === target) pick = pool[Math.floor(rand() * pool.length)]
      }
      seq.push(k === TICKS ? target : pick)
    }
    return seq.map(id => names.get(id) ?? '')
  }), [draft.id, draft.leaders, draft.participants, names])

  const spinning = !finished && elapsed >= 0 && tau < LOTTERY_SPIN_MS
  const burstKey = elapsed < 0 ? null : finished ? 'lottery-done' : tau >= LOTTERY_SPIN_MS ? `lottery-${step}` : null

  return (
    <div className="td-stage">
      <Confetti burstKey={burstKey} />
      <div className="td-stage-title">
        <span className="td-badge">LEADER DRAW</span>
        <h2>リーダー抽選</h2>
        <p>参加者{draft.participants.length}人の中から{T}人を選びます</p>
      </div>

      <div className="td-leader-slots">
        {Array.from({ length: T }).map((_, i) => {
          const id = draft.leaders[i]
          const shown = i < revealed
          const color = teamColor(draft, id)
          return (
            <div
              key={shown ? `on-${i}` : `off-${i}`}
              className={`td-leader-slot ${shown ? 'td-flip-in' : ''} ${!shown && i === step && !finished && elapsed >= 0 ? 'td-pulse' : ''}`}
              style={shown ? { borderColor: color, boxShadow: `0 0 18px ${color}66` } : undefined}
            >
              <div className="td-slot-no" style={shown ? { color } : undefined}>{i + 1}</div>
              <div className="td-slot-name">{shown ? <>👑 {names.get(id)}</> : '？'}</div>
            </div>
          )
        })}
      </div>

      {elapsed < 0 && <Countdown msLeft={-elapsed} />}

      {!finished && elapsed >= 0 && (
        <div className="td-reel-area">
          <div className="td-reel-caption">{step + 1}人目のリーダーは…</div>
          {spinning ? (
            <Reel seq={reels[step]} progress={easeOutCubic(clamp01(tau / LOTTERY_SPIN_MS))} />
          ) : (
            <div className="td-reveal-card" style={{ ['--team' as string]: teamColor(draft, draft.leaders[step]) }}>
              <div className="td-reveal-rays" />
              <div className="td-reveal-label">LEADER {step + 1}</div>
              <div className="td-reveal-name">{names.get(draft.leaders[step])}</div>
              <div className="td-reveal-sub">さんに決定！</div>
            </div>
          )}
        </div>
      )}

      {finished && (
        <div className="td-finish-banner td-pop-in">
          <div className="td-finish-main">{T}人のリーダーが決まりました！</div>
          <div className="td-finish-sub">次はドラフトの指名順をルーレットで決めます</div>
        </div>
      )}
    </div>
  )
}

function Reel({ seq, progress }: { seq: string[]; progress: number }) {
  const pos = progress * TICKS
  const c = Math.floor(pos)
  const frac = pos - c
  // 速く回っているあいだは名前をぼかして勢いを出す
  const blur = Math.min(3, (1 - progress) * 4)
  return (
    <div className="td-reel">
      <div className="td-reel-window">
        {[-2, -1, 0, 1, 2, 3].map(k => {
          const idx = c + k
          if (idx < 0 || idx >= seq.length) return null
          const dist = Math.abs(k - frac)
          return (
            <div
              key={idx}
              className="td-reel-row"
              style={{
                transform: `translateY(${(k - frac) * ROW_H}px) scale(${1 - Math.min(dist, 2) * 0.12})`,
                opacity: 1 - Math.min(dist, 2.5) * 0.35,
                filter: blur > 0.3 ? `blur(${blur.toFixed(1)}px)` : undefined,
              }}
            >
              {seq[idx]}
            </div>
          )
        })}
      </div>
      <div className="td-reel-highlight" />
    </div>
  )
}
