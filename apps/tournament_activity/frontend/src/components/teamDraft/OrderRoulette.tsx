import { useMemo } from 'react'
import {
  type DraftState, ROULETTE_SPIN_MS, clamp01, easeOutQuart, nameMap, rouletteEndsAt, seededRandom, teamColor,
} from '../../utils/teamDraft'
import { Confetti, Countdown, HostStepButton } from './effects'

const SIZE = 320
const R = SIZE / 2 - 8

/**
 * 指名順のルーレット。進行役が押すたびに1回まわり、1人の順番が決まる。その人は次の回の盤から外れる。
 * 最後の1人は回さずに決まる。順番はサーバーで決まっていて、ここでは止まる位置を合わせるだけ。
 * onHost は進行役の画面でだけ渡す（次を回す・ドラフトを始める）。
 */
export default function OrderRoulette({ draft, now, onHost }: {
  draft: DraftState
  now: number
  onHost?: (body: Record<string, unknown>) => Promise<string | null>
}) {
  const names = useMemo(() => nameMap(draft), [draft])
  const T = draft.team_count
  const spins = T - 1
  const steps = draft.roulette_steps ?? []
  const started = steps.length
  const step = Math.max(0, started - 1)
  const tau = started > 0 ? now - steps[step] : -Infinity
  // カウントダウンは最初の1回だけ
  const elapsed = started === 1 ? tau : 0
  const landed = started > 0 && tau >= ROULETTE_SPIN_MS
  const allSpun = started >= spins && landed
  const finished = now >= rouletteEndsAt(draft)
  const decided = started === 0 ? 0 : allSpun ? T : step + (landed ? 1 : 0)

  // 盤に並べる順はくじの順（指名順を先に見せないため）
  const wheelStep = step
  const remaining = new Set(draft.order.slice(wheelStep))
  const sectors = draft.leaders.filter(id => remaining.has(id))
  const target = draft.order[wheelStep]
  const seg = 360 / sectors.length
  const rand = seededRandom(`${draft.id}-roulette-${wheelStep}`)
  const jitter = (rand() - 0.5) * seg * 0.6
  const center = (sectors.indexOf(target) + 0.5) * seg + jitter
  const finalRot = 360 * 7 + ((360 - center) % 360 + 360) % 360
  const rotation = started === 0 ? 0 : finalRot * easeOutQuart(clamp01(tau / ROULETTE_SPIN_MS))

  const burstKey = allSpun ? 'roulette-done' : landed ? `roulette-${step}` : null

  return (
    <div className="td-stage">
      <Confetti burstKey={burstKey} />
      <div className="td-stage-title">
        <span className="td-badge">DRAFT ORDER</span>
        <h2>指名順ルーレット</h2>
        <p>1〜3巡目は全リーダーが同時に指名。4巡目からはランダムに組んだ前衛・後衛のペアを、外れが多いチームから1組ずつ（外れの数が同じならこの順番）</p>
      </div>

      <div className="td-roulette-layout">
        <div className="td-wheel-wrap">
          <div className={`td-wheel-pointer ${landed && !allSpun ? 'td-pointer-hit' : ''}`} />
          <svg
            width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} className="td-wheel"
            style={{ transform: `rotate(${rotation}deg)` }}
          >
            {sectors.map((id, i) => {
              const color = teamColor(draft, id)
              const a0 = i * seg
              const a1 = (i + 1) * seg
              const isWin = landed && id === target
              return (
                <g key={id}>
                  <path
                    d={sectorPath(a0, a1)}
                    fill={color}
                    opacity={landed && !isWin ? 0.35 : 1}
                    stroke="#0a1628" strokeWidth={3}
                  />
                  <text
                    x={SIZE / 2} y={SIZE / 2 - R * 0.58}
                    transform={`rotate(${(a0 + a1) / 2} ${SIZE / 2} ${SIZE / 2})`}
                    textAnchor="middle" dominantBaseline="middle"
                    fontSize={sectors.length > 8 ? 13 : 16} fontWeight={800} fill="#0b1220"
                  >
                    {shortName(names.get(id) ?? '')}
                  </text>
                </g>
              )
            })}
            <circle cx={SIZE / 2} cy={SIZE / 2} r={26} fill="#0f172a" stroke="#fde047" strokeWidth={4} />
          </svg>
          {elapsed < 0 && <Countdown msLeft={-elapsed} />}
          {landed && !allSpun && (
            <div className="td-wheel-result td-pop-in" style={{ ['--team' as string]: teamColor(draft, target) }}>
              <div className="td-wheel-result-no">第{step + 1}指名</div>
              <div className="td-wheel-result-name">{names.get(target)}</div>
            </div>
          )}
        </div>

        <ol className="td-order-list">
          {Array.from({ length: T }).map((_, i) => {
            const id = draft.order[i]
            const shown = i < decided
            const color = teamColor(draft, id)
            return (
              <li
                key={shown ? `on-${i}` : `off-${i}`}
                className={`td-order-item ${shown ? 'td-slide-in' : ''}`}
                style={shown ? { borderLeftColor: color } : undefined}
              >
                <span className="td-order-no">{i + 1}</span>
                <span className="td-order-name">{shown ? `${names.get(id)} チーム` : '？'}</span>
              </li>
            )
          })}
        </ol>
      </div>

      {finished && (
        <div className="td-finish-banner td-pop-in">
          <div className="td-finish-main">指名順が決まりました！</div>
          <div className="td-finish-sub">進行役がドラフトを始めると、1巡目を全リーダーが同時に指名します</div>
        </div>
      )}

      {started === 0 && <p className="td-hint" style={{ textAlign: 'center' }}>進行役の合図でルーレットを回します</p>}

      {onHost && (started < spins ? (
        <HostStepButton
          label={`🎡 ${started + 1}番目を決める（ルーレットを回す）`}
          disabled={started > 0 && !landed}
          onClick={() => onHost({ action: 'next_roulette', step: started })}
        />
      ) : (
        <HostStepButton
          label="📝 ドラフト開始"
          disabled={!finished}
          onClick={() => onHost({ action: 'start_draft' })}
        />
      ))}
    </div>
  )
}

function sectorPath(a0: number, a1: number): string {
  const c = SIZE / 2
  const p = (deg: number) => {
    const rad = (deg - 90) * Math.PI / 180
    return `${c + R * Math.cos(rad)} ${c + R * Math.sin(rad)}`
  }
  const large = a1 - a0 > 180 ? 1 : 0
  if (a1 - a0 >= 359.9) return `M ${c} ${c - R} A ${R} ${R} 0 1 1 ${c - 0.01} ${c - R} Z`
  return `M ${c} ${c} L ${p(a0)} A ${R} ${R} 0 ${large} 1 ${p(a1)} Z`
}

// 盤の中は狭いので、姓と名の間に空白があれば姓だけを出す
function shortName(name: string): string {
  const first = name.split(/[\s　]/)[0]
  return first.length >= 1 && first.length < name.length ? first : name.slice(0, 5)
}
