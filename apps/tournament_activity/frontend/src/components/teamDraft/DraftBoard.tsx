import { useEffect, useMemo, useState } from 'react'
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
  // 指名画面を開いているか。'mine' は自分の番、'proxy' は進行役の代理指名
  const [pickMode, setPickMode] = useState<'mine' | 'proxy' | null>(null)

  const latest = draft.picks[draft.picks.length - 1]
  const revealing = !!latest && now - latest.at < PICK_REVEAL_MS
  const leader = currentLeader(draft)
  const myTurn = !!leader && me === leader
  const ready = draft.phase === 'drafting' && !!leader && !revealing
  const pickNo = draft.picks.length
  const round = Math.floor(pickNo / draft.team_count) + 1
  const available = availableIds(draft)
  // 発表中は最新の指名を盤に出さない（発表の前に名前が見えないように）
  const visiblePicks = revealing ? draft.picks.slice(0, -1) : draft.picks
  const isLeader = !!me && draft.order.includes(me)

  // 指名が入ったら（自分の指名でも、ほかの端末や取り消しでも）指名画面を閉じる
  useEffect(() => { setPickMode(null) }, [pickNo])

  return (
    <div className="td-draft">
      {latest && revealing && <PickReveal draft={draft} pick={latest} now={now} names={names} index={draft.picks.length} />}

      {pickMode && ready && (
        <PickScreen
          draft={draft}
          names={names}
          leader={leader!}
          round={round}
          proxy={pickMode === 'proxy'}
          available={available}
          onClose={() => setPickMode(null)}
          onPick={player => onPick(player, pickNo)}
        />
      )}

      {isLeader && draft.phase === 'drafting' && (
        <div className="td-leader-badge" style={{ ['--team' as string]: teamColor(draft, me!) }}>
          👑 あなたはリーダーです（{names.get(me!)} チーム・指名順 {draft.order.indexOf(me!) + 1}番）
        </div>
      )}

      <div className="td-turn-banner" style={leader ? { ['--team' as string]: teamColor(draft, leader) } : undefined}>
        {draft.phase === 'done' ? (
          <div className="td-turn-main">全員の指名が終わりました</div>
        ) : leader ? (
          <>
            <div className="td-turn-round">第{round}巡 / 全{totalRounds(draft)}巡　（{pickNo + 1} / {totalPicks(draft)}人目）</div>
            {myTurn ? (
              <>
                <div className="td-turn-main td-glow-text">あなたの番です！</div>
                <button
                  className="td-btn td-btn-primary td-btn-big td-go-pick"
                  disabled={!ready}
                  onClick={() => setPickMode('mine')}
                >
                  {ready ? 'ドラフト指名へ進む ▶' : '発表が終わるまでお待ちください…'}
                </button>
              </>
            ) : (
              <div className="td-turn-waiting">
                <Spinner size={30} color={teamColor(draft, leader)} />
                <span><b>{names.get(leader)}</b> さんが選択中…</span>
              </div>
            )}
          </>
        ) : null}
      </div>

      {isHost && !myTurn && ready && (
        <div className="td-proxy">
          <span className="td-hint">{names.get(leader!)} さんが端末を持っていないときは、進行役が代わりに指名できます。</span>
          <button className="td-btn td-btn-ghost" onClick={() => setPickMode('proxy')}>代わりに指名する</button>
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

/** 指名画面（全画面）。番のリーダーの端末、または進行役の代理指名で開く */
function PickScreen({ draft, names, leader, round, proxy, available, onClose, onPick }: {
  draft: DraftState
  names: Map<string, string>
  leader: string
  round: number
  proxy: boolean
  available: string[]
  onClose: () => void
  onPick: (player: string) => Promise<string | null>
}) {
  const [selected, setSelected] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const color = teamColor(draft, leader)
  const members = draft.picks.filter(p => p.leader === leader).map(p => names.get(p.player))

  const submit = async () => {
    if (!selected) return
    setSending(true)
    setError('')
    const err = await onPick(selected)
    setSending(false)
    if (err) setError(err)
  }

  return (
    <div className="td-pick-screen" style={{ ['--team' as string]: color }}>
      <div className="td-pick-screen-inner">
        <div className="td-pick-screen-head">
          <button className="td-btn td-btn-ghost" onClick={onClose} disabled={sending}>◀ 戻る</button>
          <div>
            <div className="td-pick-screen-round">第{round}巡 の指名</div>
            <div className="td-pick-screen-team">
              {proxy ? `${names.get(leader)} さんの代わりに指名` : `${names.get(leader)} チーム`}
            </div>
          </div>
        </div>
        <div className="td-pick-screen-members">
          いまのメンバー: 👑 {names.get(leader)}{members.length > 0 && `、${members.join('、')}`}
        </div>
        <div className="td-pick-head">指名する選手をタップしてください（{available.length}人）</div>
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
