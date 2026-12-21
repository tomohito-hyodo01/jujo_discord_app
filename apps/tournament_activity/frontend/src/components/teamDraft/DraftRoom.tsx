import { useMemo, useState } from 'react'
import {
  type DraftState, PICK_REVEAL_MS, SPECTATOR, ANNOUNCE_STEP_MS, announceStartsAt, draftUrl, hostKey, lotteryEndsAt, meKey,
  nameMap, rouletteEndsAt, teamColor,
} from '../../utils/teamDraft'
import { useDraft, useNow } from './useDraft'
import { Spinner } from './effects'
import LeaderLottery from './LeaderLottery'
import OrderRoulette from './OrderRoulette'
import DraftBoard from './DraftBoard'
import TeamAnnounce from './TeamAnnounce'
import DraftSetup, { type DraftConfig } from './DraftSetup'

/**
 * 1つのドラフトの画面。URL（?id=）を知っている人は誰でも見られる。
 * 進行役（作った端末）だけが段階を進められ、リーダーは自分の番に指名できる。
 */
export default function DraftRoom({ id }: { id: string }) {
  const { draft, error, serverNow, act } = useDraft(id)
  const [hostToken] = useState(() => localStorage.getItem(hostKey(id)))
  const [me, setMe] = useState<string | null>(() => localStorage.getItem(meKey(id)))

  // 演出中だけ毎フレーム描き直す
  const snapshot = serverNow()
  const animating = !!draft && isAnimating(draft, snapshot)
  const now = useNow(serverNow, animating)

  if (error) return <div className="td-center"><p className="td-error">{error}</p></div>
  if (!draft) {
    return <div className="td-center"><Spinner /><p className="td-hint" style={{ marginTop: 12 }}>読み込んでいます…</p></div>
  }

  const isHost = !!hostToken
  const chooseMe = (value: string) => {
    localStorage.setItem(meKey(id), value)
    setMe(value)
  }
  const meId = me && me !== SPECTATOR && draft.participants.some(p => p.id === me) ? me : null

  return (
    <div className="td-room">
      <header className="td-room-head">
        <div>
          <div className="td-room-title">{draft.title}</div>
          <div className="td-hint">{draft.participants.length}人 ／ {draft.team_count}チーム</div>
        </div>
        <IdentityPicker draft={draft} me={me} onChange={chooseMe} />
      </header>

      {me === null && <Welcome draft={draft} onChoose={chooseMe} />}

      {isHost && <HostPanel draft={draft} now={now} hostToken={hostToken!} act={act} />}

      <main>
        {draft.phase === 'lobby' && <Lobby draft={draft} isHost={isHost} />}
        {draft.phase === 'leader_lottery' && <LeaderLottery draft={draft} now={now} />}
        {draft.phase === 'order_roulette' && <OrderRoulette draft={draft} now={now} />}
        {(draft.phase === 'drafting' || (draft.phase === 'done' && now < announceStartsAt(draft))) && (
          <DraftBoard
            draft={draft} now={now} me={meId} isHost={isHost}
            onPick={(player, pickIndex) => act({ action: 'pick', actor: meId, player, pick_index: pickIndex }, hostToken)}
          />
        )}
        {draft.phase === 'done' && now >= announceStartsAt(draft) && <TeamAnnounce draft={draft} now={now} />}
      </main>
    </div>
  )
}

function isAnimating(d: DraftState, now: number): boolean {
  switch (d.phase) {
    case 'leader_lottery': return now < lotteryEndsAt(d) + 500
    case 'order_roulette': return now < rouletteEndsAt(d) + 500
    case 'drafting': {
      const last = d.picks[d.picks.length - 1]
      return !!last && now - last.at < PICK_REVEAL_MS + 200
    }
    case 'done': return now < announceStartsAt(d) + d.team_count * ANNOUNCE_STEP_MS + 12000
    default: return false
  }
}

function IdentityPicker({ draft, me, onChange }: { draft: DraftState; me: string | null; onChange: (v: string) => void }) {
  return (
    <label className="td-identity">
      <span>あなた</span>
      <select value={me ?? ''} onChange={e => onChange(e.target.value)}>
        <option value="" disabled>選んでください</option>
        <option value={SPECTATOR}>見るだけ</option>
        {draft.participants.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
  )
}

/** 初めて開いた人に、自分の名前を選んでもらう（リーダーになったとき指名できるように） */
function Welcome({ draft, onChoose }: { draft: DraftState; onChoose: (v: string) => void }) {
  const [value, setValue] = useState('')
  return (
    <div className="td-welcome td-pop-in">
      <div className="td-welcome-title">ようこそ！ あなたの名前を選んでください</div>
      <p className="td-hint">リーダーに選ばれたら、自分の番にこの端末から指名できます。参加しない人は「見るだけ」を選んでください。</p>
      <div className="td-setup-tools">
        <select value={value} onChange={e => setValue(e.target.value)}>
          <option value="">名前を選ぶ</option>
          {draft.participants.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button className="td-btn td-btn-primary" disabled={!value} onClick={() => onChoose(value)}>決定</button>
        <button className="td-btn td-btn-ghost" onClick={() => onChoose(SPECTATOR)}>見るだけ</button>
      </div>
    </div>
  )
}

function Lobby({ draft, isHost }: { draft: DraftState; isHost: boolean }) {
  const candidates = new Set(draft.leader_candidates)
  return (
    <div className="td-stage">
      <div className="td-stage-title">
        <span className="td-badge">STANDBY</span>
        <h2>まもなく抽選を始めます</h2>
        <p>{isHost ? '準備ができたら「リーダー抽選スタート」を押してください' : '進行役が始めると、この画面で抽選の様子が流れます'}</p>
      </div>
      <div className="td-lobby-grid">
        {draft.participants.map(p => (
          <span key={p.id} className={`td-chip ${candidates.has(p.id) ? 'td-chip-candidate' : ''}`}>
            {candidates.has(p.id) && '👑 '}{p.name}
          </span>
        ))}
      </div>
      <p className="td-hint" style={{ textAlign: 'center' }}>👑 はリーダー候補（{draft.leader_candidates.length}人）</p>
    </div>
  )
}

function HostPanel({ draft, now, hostToken, act }: {
  draft: DraftState
  now: number
  hostToken: string
  act: (body: Record<string, unknown>, hostToken?: string | null) => Promise<string | null>
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState<'undo' | 'reset' | null>(null)
  const [editing, setEditing] = useState(false)
  const [copied, setCopied] = useState(false)
  const names = useMemo(() => nameMap(draft), [draft])
  const url = draftUrl(draft.id)

  const run = async (body: Record<string, unknown>) => {
    setBusy(true)
    setError('')
    const err = await act(body, hostToken)
    setBusy(false)
    setConfirming(null)
    if (err) setError(err)
    return err
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setError('コピーできませんでした。URLを長押ししてコピーしてください')
    }
  }

  const lastPick = draft.picks[draft.picks.length - 1]
  const initial: DraftConfig = {
    title: draft.title,
    team_count: draft.team_count,
    participants: draft.participants.map(p => p.name),
    leader_candidates: draft.leader_candidates.map(id => names.get(id) ?? ''),
  }

  return (
    <div className="td-host">
      <div className="td-host-head">🎙 進行役メニュー</div>
      <div className="td-share">
        <span className="td-share-url">{url}</span>
        <button className="td-btn td-btn-ghost" onClick={copy}>{copied ? 'コピーしました' : 'URLをコピー'}</button>
      </div>

      {editing ? (
        <DraftSetup
          initial={initial}
          submitLabel="この内容で更新"
          onCancel={() => setEditing(false)}
          onSubmit={async config => {
            const err = await run({ action: 'configure', ...config })
            if (!err) setEditing(false)
            return err
          }}
        />
      ) : (
        <div className="td-host-actions">
          {draft.phase === 'lobby' && (
            <>
              <button className="td-btn td-btn-primary td-btn-big" disabled={busy} onClick={() => run({ action: 'start_lottery' })}>
                🎲 リーダー抽選スタート
              </button>
              <button className="td-btn td-btn-ghost" disabled={busy} onClick={() => setEditing(true)}>参加者を変更</button>
            </>
          )}
          {draft.phase === 'leader_lottery' && (
            <button
              className="td-btn td-btn-primary td-btn-big"
              disabled={busy || now < lotteryEndsAt(draft)}
              onClick={() => run({ action: 'start_roulette' })}
            >
              🎡 指名順ルーレットへ
            </button>
          )}
          {draft.phase === 'order_roulette' && (
            <button
              className="td-btn td-btn-primary td-btn-big"
              disabled={busy || now < rouletteEndsAt(draft)}
              onClick={() => run({ action: 'start_draft' })}
            >
              📝 ドラフト開始
            </button>
          )}
          {(draft.phase === 'drafting' || draft.phase === 'done') && lastPick && (
            confirming === 'undo' ? (
              <ConfirmRow
                text={`${names.get(lastPick.leader)} チームの「${names.get(lastPick.player)}」の指名を取り消しますか？`}
                busy={busy}
                onYes={() => run({ action: 'undo' })}
                onNo={() => setConfirming(null)}
              />
            ) : (
              <button className="td-btn td-btn-ghost" disabled={busy} onClick={() => setConfirming('undo')}>↩ 1つ前の指名を取り消す</button>
            )
          )}
          {draft.phase !== 'lobby' && (
            confirming === 'reset' ? (
              <ConfirmRow
                text="抽選と指名の結果をすべて消して、最初からやり直しますか？"
                busy={busy}
                onYes={() => run({ action: 'reset' })}
                onNo={() => setConfirming(null)}
              />
            ) : (
              <button className="td-btn td-btn-danger" disabled={busy} onClick={() => setConfirming('reset')}>最初からやり直す</button>
            )
          )}
          {draft.phase === 'drafting' && (
            <p className="td-hint">リーダーが端末を持っていないときは、番が来たらこの画面から代わりに指名できます。</p>
          )}
        </div>
      )}
      {error && <div className="td-error">{error}</div>}
      {draft.phase === 'drafting' && draft.order.length > 0 && (
        <div className="td-hint" style={{ marginTop: 6 }}>
          指名順: {draft.order.map((lid, i) => (
            <span key={lid} style={{ color: teamColor(draft, lid), marginRight: 8 }}>{i + 1}.{names.get(lid)}</span>
          ))}
        </div>
      )}
    </div>
  )
}

function ConfirmRow({ text, busy, onYes, onNo }: { text: string; busy: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <div className="td-confirm">
      <span>{text}</span>
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="td-btn td-btn-ghost" disabled={busy} onClick={onNo}>やめる</button>
        <button className="td-btn td-btn-danger" disabled={busy} onClick={onYes}>はい</button>
      </div>
    </div>
  )
}
