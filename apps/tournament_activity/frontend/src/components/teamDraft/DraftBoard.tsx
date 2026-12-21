import { useMemo, useState } from 'react'
import {
  type DraftPick, type DraftState, PICK_REVEAL_MS, availableIds, currentLeader, nameMap, teamColor, totalPicks, totalRounds,
} from '../../utils/teamDraft'
import { Confetti, Spinner } from './effects'

interface Props {
  draft: DraftState
  now: number
  me: string | null
  isHost: boolean
  onPick: (playerId: string, pickIndex: number) => Promise<string | null>
}

/**
 * ドラフト本番。番のリーダーの画面には選手の一覧が出て、ほかの人には「選択中」のぐるぐるが出る。
 * 指名が入ると全員の画面で発表の演出が流れ、終わるまで次の指名はできない。
 */
export default function DraftBoard({ draft, now, me, isHost, onPick }: Props) {
  const names = useMemo(() => nameMap(draft), [draft])
  const [selected, setSelected] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  const T = draft.team_count
  const latest = draft.picks[draft.picks.length - 1]
  const revealing = !!latest && now - latest.at < PICK_REVEAL_MS
  const leader = currentLeader(draft)
  const myTurn = !!leader && me === leader
  const canPick = draft.phase === 'drafting' && !!leader && (myTurn || isHost) && !revealing
  const pickNo = draft.picks.length
  const round = Math.floor(pickNo / T) + 1
  const available = availableIds(draft)
  // 発表中は最新の指名を盤に出さない（発表の前に名前が見えないように）
  const visiblePicks = revealing ? draft.picks.slice(0, -1) : draft.picks

  const submit = async () => {
    if (!selected) return
    setSending(true)
    setError('')
    const err = await onPick(selected, pickNo)
    setSending(false)
    if (err) setError(err)
    else setSelected(null)
  }

  return (
    <div className="td-draft">
      {latest && revealing && <PickReveal draft={draft} pick={latest} now={now} names={names} index={draft.picks.length} />}

      <div className="td-turn-banner" style={leader ? { ['--team' as string]: teamColor(draft, leader) } : undefined}>
        {draft.phase === 'done' ? (
          <div className="td-turn-main">全員の指名が終わりました</div>
        ) : leader ? (
          <>
            <div className="td-turn-round">第{round}巡 / 全{totalRounds(draft)}巡　（{pickNo + 1} / {totalPicks(draft)}人目）</div>
            {myTurn ? (
              <div className="td-turn-main td-glow-text">あなたの番です！ 指名する選手を選んでください</div>
            ) : (
              <div className="td-turn-waiting">
                <Spinner size={30} color={teamColor(draft, leader)} />
                <span><b>{names.get(leader)}</b> さんが選択中…</span>
              </div>
            )}
          </>
        ) : null}
      </div>

      {canPick && (
        <div className="td-pick-panel td-pop-in">
          <div className="td-pick-head">
            {myTurn ? '指名する選手をタップ' : `進行役として ${names.get(leader!)} さんの代わりに指名`}
          </div>
          <div className="td-pick-grid">
            {available.map(id => (
              <button
                key={id}
                className={`td-pick-btn ${selected === id ? 'td-pick-selected' : ''}`}
                onClick={() => { setSelected(id); setError('') }}
              >
                {names.get(id)}
              </button>
            ))}
          </div>
          {selected && (
            <div className="td-pick-confirm">
              <span><b>{names.get(selected)}</b> さんを指名しますか？</span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="td-btn td-btn-ghost" onClick={() => setSelected(null)} disabled={sending}>やめる</button>
                <button className="td-btn td-btn-primary" onClick={submit} disabled={sending}>
                  {sending ? '送信中…' : '指名する'}
                </button>
              </div>
            </div>
          )}
          {error && <div className="td-error">{error}</div>}
        </div>
      )}

      <TeamBoard draft={draft} picks={visiblePicks} names={names} activeLeader={revealing ? null : leader} />

      {draft.phase === 'drafting' && (
        <div className="td-pool">
          <div className="td-pool-head">まだ指名されていない選手（{available.length + (revealing ? 1 : 0)}人）</div>
          <div className="td-pool-list">
            {available.map(id => <span key={id} className="td-chip">{names.get(id)}</span>)}
            {revealing && latest && <span className="td-chip">{names.get(latest.player)}</span>}
          </div>
        </div>
      )}
    </div>
  )
}

/** 指名の発表（全員の画面に同時に出る） */
function PickReveal({ draft, pick, now, names, index }: {
  draft: DraftState; pick: DraftPick; now: number; names: Map<string, string>; index: number
}) {
  const e = now - pick.at
  const color = teamColor(draft, pick.leader)
  const named = e >= 1500
  const fade = e > PICK_REVEAL_MS - 450 ? Math.max(0, (PICK_REVEAL_MS - e) / 450) : 1
  const inRound = (index - 1) % draft.team_count + 1
  return (
    <div className="td-reveal-overlay" style={{ opacity: fade, ['--team' as string]: color }}>
      {named && <Confetti burstKey={`pick-${index}`} colors={[color, '#ffffff', '#fde047']} origin={0.6} />}
      <div className="td-reveal-inner">
        <div className="td-reveal-header td-slide-down">第{pick.round}巡　第{inRound}指名</div>
        <div className="td-reveal-team td-slide-in">
          <span className="td-team-dot" style={{ background: color }} />
          {names.get(pick.leader)} チーム
        </div>
        <div className="td-reveal-kicker">選択希望選手</div>
        <div className="td-reveal-stage">
          {named && <div className="td-reveal-rays" />}
          {named ? (
            <div className="td-reveal-player td-slam">{names.get(pick.player)}</div>
          ) : (
            <div className="td-reveal-drum">
              <span>・</span><span>・</span><span>・</span>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** チームごとの指名状況。空いている枠は点線で出す */
export function TeamBoard({ draft, picks, names, activeLeader }: {
  draft: DraftState; picks: DraftPick[]; names: Map<string, string>; activeLeader: string | null
}) {
  const T = draft.team_count
  const total = totalPicks(draft)
  return (
    <div className="td-team-grid">
      {draft.order.map((lid, j) => {
        const color = teamColor(draft, lid)
        const members = picks.filter(p => p.leader === lid)
        const slots = Math.floor((total - 1 - j) / T) + 1
        return (
          <div
            key={lid}
            className={`td-team-card ${activeLeader === lid ? 'td-team-active' : ''}`}
            style={{ ['--team' as string]: color }}
          >
            <div className="td-team-head">
              <span className="td-team-order">{j + 1}</span>
              <span className="td-team-leader">👑 {names.get(lid)}</span>
            </div>
            <ul className="td-team-members">
              {Array.from({ length: Math.max(slots, 0) }).map((_, k) => {
                const m = members[k]
                return m ? (
                  <li key={m.player} className="td-member td-flip-in">
                    <span className="td-member-round">{k + 1}巡</span>{names.get(m.player)}
                  </li>
                ) : (
                  <li key={`empty-${k}`} className="td-member td-member-empty">
                    <span className="td-member-round">{k + 1}巡</span>
                    {activeLeader === lid && k === members.length ? <Spinner size={14} color={color} /> : '—'}
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })}
    </div>
  )
}
