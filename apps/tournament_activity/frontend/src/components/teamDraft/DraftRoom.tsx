import { useEffect, useMemo, useState } from 'react'
import {
  type DraftState, type Seat, PICK_REVEAL_MS, ANNOUNCE_STEP_MS, announceStartsAt, draftUrl, hostKey, hostUrl, loadSeat,
  LOTTERY_SPIN_MS, R1_SUMMARY_MS, R1_WINNER_HOLD_MS, ROULETTE_SPIN_MS, lotteryEndsAt, nameMap, r1StepReadyAt, rouletteEndsAt,
  seatKey, simRounds, teamColor, pairingEndsAt, viewUrl, passKey,
} from '../../utils/teamDraft'
import { type DraftAct, apiUrl, fetchHostToken, useDraft, useNow } from './useDraft'
import { Spinner } from './effects'
import LeaderLottery from './LeaderLottery'
import OrderRoulette from './OrderRoulette'
import DraftBoard from './DraftBoard'
import TeamAnnounce from './TeamAnnounce'
import NameInput, { PositionSwitch, PositionTag } from './NameInput'
import { Avatar, PhotoButton } from './Avatar'

/**
 * 1つのドラフトの画面。参加者用URL（?id=）を知っている人は誰でも見られる。
 * 受付中は名前を選んで参加でき、参加した端末からだけ自分の番に指名できる。
 * 進行役メニューは、進行役の画面（adminView = URLに &admin）で、かつ進行役の合言葉がある
 * 端末（作った端末・管理用URLを開いた端末）でだけ出す。
 */
export default function DraftRoom({ id, adminView, viewOnly = false }: { id: string; adminView: boolean; viewOnly?: boolean }) {
  const { draft, error, serverNow, act, uploadPhoto } = useDraft(id)
  const [hostToken, setHostToken] = useState(() => localStorage.getItem(hostKey(id)))
  const [claiming, setClaiming] = useState(() => adminView && !localStorage.getItem(hostKey(id)))

  // 進行役のURL（&admin）を開いた人は、作った端末でなくても進行役として操作できる
  useEffect(() => {
    if (!claiming) return
    fetchHostToken(id).then(token => {
      if (token) setHostToken(token)
      setClaiming(false)
    })
  }, [claiming, id])
  const [seat, setSeat] = useState<Seat | null>(() => loadSeat(id))
  const [passcode, setPasscode] = useState(() => localStorage.getItem(passKey(id)))
  const savePasscode = (next: string | null) => {
    if (next !== null) localStorage.setItem(passKey(id), next)
    else localStorage.removeItem(passKey(id))
    setPasscode(next)
  }

  // 演出中だけ毎フレーム描き直す
  const snapshot = serverNow()
  const animating = !!draft && isAnimating(draft, snapshot)
  const now = useNow(serverNow, animating)

  if (error) return <div className="td-center"><p className="td-error">{error}</p></div>
  if (!draft) {
    return <div className="td-center"><Spinner /><p className="td-hint" style={{ marginTop: 12 }}>読み込んでいます…</p></div>
  }

  const isHost = adminView && !!hostToken
  // 進行役に外されたときなど、参加者の一覧に無ければ参加していない扱いにする
  // 閲覧用URLでは、この端末で参加していても参加者として扱わない（見るだけ）
  const me = !viewOnly && seat && draft.participants.find(p => p.id === seat.id) ? seat : null
  const myName = me ? draft.participants.find(p => p.id === me.id)?.name : null
  const tokens = { host: isHost ? hostToken : null, seat: me?.token ?? null }
  // 進行役が演出を1人分ずつ進める操作（進行役の画面でだけ渡す）
  const hostAct = isHost
    ? async (body: Record<string, unknown>) => (await act(body, tokens)).error
    : undefined

  const saveSeat = (next: Seat | null) => {
    if (next) localStorage.setItem(seatKey(id), JSON.stringify(next))
    else localStorage.removeItem(seatKey(id))
    setSeat(next)
  }

  // パスコードが設定された参加者用URLは、入れるまで中を見せない（参加済みの端末・進行役・閲覧用URLは除く）
  if (draft.has_passcode && !me && !adminView && !viewOnly && passcode === null) {
    return <PasscodeGate id={id} title={draft.title} onOk={savePasscode} />
  }

  return (
    <div className="td-room">
      <header className="td-room-head">
        <div>
          <div className="td-room-title">{draft.title}</div>
          <div className="td-hint">{draft.team_count}チーム ／ 参加 {draft.participants.length}人</div>
        </div>
        <div className="td-me">
          {viewOnly ? '👀 閲覧中' : myName ? <>👤 <b>{myName}</b> さんとして参加中</> : draft.phase === 'lobby' ? null : '観戦中'}
        </div>
      </header>

      {isHost && <HostPanel draft={draft} now={now} hostToken={hostToken!} act={act} />}
      {adminView && !hostToken && !claiming && (
        <div className="td-error" style={{ marginBottom: 14 }}>
          進行役の画面を開けませんでした。画面を読み直してください。
        </div>
      )}

      {me && draft.leaders.includes(me.id) && (
        (draft.phase === 'leader_lottery' && now >= lotteryEndsAt(draft)) || draft.phase === 'order_roulette'
      ) && (
        // 抽選の演出が終わってから知らせる（先に出すと結果が見えてしまう）
        <div className="td-welcome td-leader-notice td-pop-in" style={{ ['--team' as string]: teamColor(draft, me.id) }}>
          <div className="td-welcome-title">👑 あなたはリーダーに選ばれました！</div>
          <p className="td-hint">ドラフトが始まると「ドラフト指名へ進む」が出ます。1〜3巡目は全リーダーが同時に指名し、4巡目からはランダムに組んだ前衛・後衛のペアを、自分の番に1組指名します。この画面を開いたままお待ちください。</p>
        </div>
      )}

      <main>
        {draft.phase === 'lobby' && (
          <Lobby
            draft={draft} isHost={isHost} me={me} myName={myName ?? null} act={act} tokens={tokens} onSeat={saveSeat}
            uploadPhoto={uploadPhoto} viewOnly={viewOnly} passcode={passcode}
            onPasscodeRejected={() => savePasscode(null)}
          />
        )}
        {draft.phase === 'leader_lottery' && <LeaderLottery draft={draft} now={now} onHost={hostAct} />}
        {draft.phase === 'order_roulette' && <OrderRoulette draft={draft} now={now} onHost={hostAct} />}
        {(draft.phase === 'drafting' || (draft.phase === 'done' && now < announceStartsAt(draft))) && (
          <DraftBoard
            draft={draft} now={now} me={me?.id ?? null} isHost={isHost}
            onPick={async (player, pickIndex) => (await act({ action: 'pick', player, pick_index: pickIndex }, tokens)).error}
            onHost={hostAct}
            onBid={async (player, leader, attempt) =>
              (await act({ action: 'bid', player, attempt, ...(leader ? { leader } : {}) }, tokens)).error}
          />
        )}
        {draft.phase === 'done' && now >= announceStartsAt(draft) && <TeamAnnounce draft={draft} now={now} />}
      </main>
    </div>
  )
}

function isSpinning(steps: number[] | undefined, now: number, span: number): boolean {
  const last = steps?.[steps.length - 1]
  return last !== undefined && now < last + span
}

function isAnimating(d: DraftState, now: number): boolean {
  switch (d.phase) {
    // 1人分を回しているあいだだけ毎フレーム描く（進行役の合図を待つあいだは止める）
    case 'leader_lottery': return isSpinning(d.lottery_steps, now, LOTTERY_SPIN_MS + 1500)
    case 'order_roulette': return isSpinning(d.roulette_steps, now, ROULETTE_SPIN_MS + 2100)
    case 'drafting': {
      const last = d.picks[d.picks.length - 1]
      const ev = d.r1_events?.[d.r1_events.length - 1]
      // 一斉公開は、めくっている間とくじの間だけ毎フレーム描く
      const revealing = !!ev && now < r1StepReadyAt(ev) + R1_WINNER_HOLD_MS + R1_SUMMARY_MS + 200
      const pairEnd = pairingEndsAt(d)
      return revealing || (!!last && now - last.at < PICK_REVEAL_MS + 200) || (pairEnd !== null && now < pairEnd + 200)
    }
    case 'done': return now < announceStartsAt(d) + d.team_count * ANNOUNCE_STEP_MS + 12000
    default: return false
  }
}

/** 抽選を始められない理由（サーバーの start_problems と同じ判定） */
function startProblems(d: DraftState): string[] {
  const T = d.team_count
  const problems: string[] = []
  if (d.participants.length < T * 2) problems.push(`${T}チームに分けるには参加者が${T * 2}人以上必要です（いま${d.participants.length}人）`)
  if (d.leader_candidates.length < T) problems.push(`リーダー候補が${T}人以上必要です（いま${d.leader_candidates.length}人）`)
  return problems
}

type UploadPhoto = (player: string, photo: Blob, tokens: { host?: string | null; seat?: string | null }) => Promise<string | null>

function Lobby({ draft, isHost, me, myName, act, tokens, onSeat, uploadPhoto, viewOnly, passcode, onPasscodeRejected }: {
  uploadPhoto: UploadPhoto
  viewOnly: boolean
  passcode: string | null
  onPasscodeRejected: () => void
  draft: DraftState
  isHost: boolean
  me: Seat | null
  myName: string | null
  act: DraftAct
  tokens: { host: string | null; seat: string | null }
  onSeat: (seat: Seat | null) => void
}) {
  const [leaving, setLeaving] = useState(false)
  const [error, setError] = useState('')

  const join = async (name: string, position: string, photo: Blob | null) => {
    const { error: err, data } = await act({ action: 'join', name, position, ...(passcode ? { passcode } : {}) }, tokens)
    if (err) {
      // 進行役がパスコードを変えたときは、入口に戻して入れ直してもらう
      if (err.includes('パスコード')) onPasscodeRejected()
      return err
    }
    const s = data?.seat as Seat | undefined
    if (s) {
      onSeat(s)
      // 参加はできたので、写真が送れなくても参加は取り消さない（あとから登録し直せる）
      if (photo) {
        const photoErr = await uploadPhoto(s.id, photo, { seat: s.token })
        if (photoErr) setError(`参加しました。写真は登録できませんでした：${photoErr}`)
      }
    }
    return null
  }

  const leave = async () => {
    setLeaving(true)
    setError('')
    const { error: err } = await act({ action: 'leave' }, tokens)
    setLeaving(false)
    if (err) setError(err)
    else onSeat(null)
  }

  return (
    <div className="td-stage">
      <div className="td-stage-title">
        <span className="td-badge">ENTRY</span>
        <h2>参加受付中</h2>
        <p>{isHost ? '参加者がそろったら「リーダー抽選スタート」を押してください' : '進行役が始めると、この画面で抽選の様子が流れます'}</p>
      </div>

      {viewOnly ? (
        <div className="td-welcome td-pop-in">
          <div className="td-welcome-title">👀 閲覧用の画面です</div>
          <p className="td-hint">参加はせずに、抽選・指名の様子をこの画面で見られます。このまま開いておいてください。</p>
        </div>
      ) : me ? (
        <div className="td-welcome td-joined td-pop-in">
          <div className="td-welcome-title">
            ✅{' '}
            <EditableName
              name={myName ?? ''}
              onSave={async name => (await act({ action: 'rename_player', player: me.id, name }, tokens)).error ?? null}
            />{' '}
            さんとして参加しました
          </div>
          <p className="td-hint">このまま画面を開いて待っていてください。リーダーに選ばれたら、自分の番にこの端末から指名します。</p>
          <div className="td-photo-row">
            <Avatar draft={draft} pid={me.id} size={56} />
            <PhotoButton
              label={draft.participants.find(p => p.id === me.id)?.photo ? '写真を変える' : '顔写真を付ける（発表で大きく出ます）'}
              disabled={leaving}
              onPick={async blob => setError((await uploadPhoto(me.id, blob, tokens)) ?? '')}
            />
          </div>
          <div className="td-hint" style={{ marginTop: 4 }}>あなたのポジション（押すと変えられます）</div>
          <PositionSwitch
            position={draft.participants.find(p => p.id === me.id)?.position}
            disabled={leaving}
            onChange={async position => {
              const { error: err } = await act({ action: 'set_position', player: me.id, position }, tokens)
              setError(err ?? '')
            }}
          />
          <button className="td-btn td-btn-ghost" style={{ marginTop: 10 }} disabled={leaving} onClick={leave}>参加をやめる</button>
          {error && <div className="td-error">{error}</div>}
        </div>
      ) : (
        <div className="td-welcome td-pop-in">
          <div className="td-welcome-title">名前を入れて「参加する」を押してください</div>
          <p className="td-hint">見るだけの人は参加しなくてもかまいません。</p>
          <NameInput submitLabel="参加する" onSubmit={join} />
        </div>
      )}

      <div className="td-entry-count">
        <span className="td-entry-num">{draft.participants.length}</span>人が参加
      </div>

      {isHost ? (
        <HostEntryList draft={draft} act={act} tokens={tokens} uploadPhoto={uploadPhoto} />
      ) : (
        // 参加者には、だれがリーダー候補かは見せない（抽選の前に結果の見当がつかないように）
        <div className="td-lobby-grid">
          {draft.participants.map(p => (
            <span key={p.id} className={`td-chip td-chip-face td-pop-in ${p.id === me?.id ? 'td-chip-me' : ''}`}>
              <Avatar draft={draft} pid={p.id} size={22} />{p.name}<PositionTag position={p.position} />
            </span>
          ))}
        </div>
      )}
      {isHost && draft.participants.length > 0 && (
        <p className="td-hint" style={{ textAlign: 'center' }}>リーダー候補 {draft.leader_candidates.length}人（参加者の画面には出ません）</p>
      )}
    </div>
  )
}

/** 進行役の受付一覧。リーダー候補の付け外し、外す、代わりに追加 */
/** 名前と ✏️ ボタン。押すとその場で書き換えられる */
function EditableName({ name, className, onSave }: {
  name: string
  className?: string
  onSave: (name: string) => Promise<string | null>
}) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const save = async () => {
    if (!value.trim() || busy) return
    setBusy(true)
    const err = await onSave(value)
    setBusy(false)
    setError(err ?? '')
    if (!err) setEditing(false)
  }

  if (!editing) {
    return (
      <>
        <span className={className}>{name}</span>
        <button className="td-mini td-name-edit" onClick={() => { setValue(name); setError(''); setEditing(true) }} title="名前を変える">✏️</button>
      </>
    )
  }
  return (
    <span className="td-name-editor">
      <input
        value={value}
        maxLength={30}
        autoFocus
        onChange={e => setValue(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) save()
          if (e.key === 'Escape') setEditing(false)
        }}
      />
      <button className="td-mini td-mini-ok" disabled={busy || !value.trim()} onClick={save}>{busy ? '…' : '変更'}</button>
      <button className="td-mini" disabled={busy} onClick={() => setEditing(false)}>やめる</button>
      {error && <span className="td-error td-name-error">{error}</span>}
    </span>
  )
}

/** 余ったらペアにする組を、進行役が事前に決めておく（参加者の画面には出さない） */
function PresetPairs({ draft, run, busy }: {
  draft: DraftState
  run: (key: string, body: Record<string, unknown>) => Promise<void>
  busy: string | null
}) {
  const [first, setFirst] = useState<string | null>(null)
  const presets = draft.preset_pairs ?? []
  const inPair = new Set(presets.flat())
  const name = (pid: string) => draft.participants.find(p => p.id === pid)?.name ?? '?'
  const free = draft.participants.filter(p => !inPair.has(p.id))

  const tap = async (pid: string) => {
    if (!first) { setFirst(pid); return }
    if (first === pid) { setFirst(null); return }
    const a = first
    setFirst(null)
    await run('preset', { action: 'add_preset_pair', player: a, player2: pid })
  }

  return (
    <div className="td-preset">
      <div className="td-pool-head">余ったらペアにする（事前に決めておく）</div>
      <p className="td-hint">
        2人を続けてタップすると登録します。2人とも3巡目まで指名されずに残っていれば、ランダムでペアを組むときにこの組み合わせになります。
        片方が先に指名されたら、この組は無しになり、残った人はランダムに組まれます。参加者の画面には出ません。
      </p>
      {presets.length > 0 && (
        <div className="td-preset-list">
          {presets.map(([a, b]) => (
            <span key={a + b} className="td-preset-pair">
              {name(a)} ＆ {name(b)}
              <button className="td-mini" disabled={busy === 'preset'} onClick={() => run('preset', { action: 'remove_preset_pair', player: a })} title="この組を消す">✕</button>
            </span>
          ))}
        </div>
      )}
      <div className="td-preset-pool">
        {free.map(p => (
          <button
            key={p.id}
            className={`td-preset-chip ${first === p.id ? 'td-preset-chip-on' : ''}`}
            disabled={busy === 'preset'}
            onClick={() => tap(p.id)}
          >
            {p.position === 'front' ? '前 ' : p.position === 'back' ? '後 ' : ''}{p.name}
          </button>
        ))}
      </div>
      {first && <div className="td-hint">「{name(first)}」と組む人をタップしてください（もう一度押すと取り消し）</div>}
    </div>
  )
}

function HostEntryList({ draft, act, tokens, uploadPhoto }: {
  uploadPhoto: UploadPhoto
  draft: DraftState
  act: DraftAct
  tokens: { host: string | null; seat: string | null }
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const candidates = new Set(draft.leader_candidates)

  const run = async (key: string, body: Record<string, unknown>) => {
    setBusy(key)
    setError('')
    const { error: err } = await act(body, tokens)
    setBusy(null)
    setRemoving(null)
    if (err) setError(err)
  }

  return (
    <div className="td-host-entry">
      <p className="td-hint">黄色く光っている「★ 候補」の人がリーダー候補です。押すと「候補外」になり、抽選に入らず指名される側になります（もう一度押すと候補に戻ります）。</p>
      <div className="td-setup-list">
        {draft.participants.map(p => {
          const isCandidate = candidates.has(p.id)
          return (
            <div key={p.id} className={`td-setup-row td-setup-row-2 td-pop-in ${isCandidate ? 'td-row-candidate' : ''}`}>
              {/* 1行目: 名前（だれの行か分かるように、操作のボタンとは分ける） */}
              <div className="td-entry-top">
                <Avatar draft={draft} pid={p.id} size={28} />
                <EditableName
                  name={p.name}
                  className="td-entry-name"
                  onSave={async name => (await act({ action: 'rename_player', player: p.id, name }, tokens)).error ?? null}
                />
              </div>
              {/* 2行目: 前 後 候補（右に写真と外す） */}
              <div className="td-entry-bottom">
                <PositionSwitch
                  small
                  position={p.position}
                  disabled={busy === p.id}
                  onChange={position => run(p.id, { action: 'set_position', player: p.id, position })}
                />
                <button
                  className={`td-mini td-candidate ${isCandidate ? 'td-candidate-on' : ''}`}
                  disabled={busy === p.id}
                  onClick={() => run(p.id, { action: 'set_candidate', player: p.id, on: !isCandidate })}
                  title={isCandidate ? 'リーダー候補から外す' : 'リーダー候補に戻す'}
                >
                  {isCandidate ? '★ 候補' : '候補外'}
                </button>
                <span style={{ flex: 1 }} />
                <PhotoButton
                  small
                  label={p.photo ? '写真を変える' : '写真を付ける'}
                  disabled={busy === p.id}
                  onPick={async blob => {
                    setBusy(p.id)
                    setError((await uploadPhoto(p.id, blob, tokens)) ?? '')
                    setBusy(null)
                  }}
                />
                {removing === p.id ? (
                  <>
                    <button className="td-mini td-mini-danger" disabled={busy === p.id} onClick={() => run(p.id, { action: 'remove', player: p.id })}>外す</button>
                    <button className="td-mini" onClick={() => setRemoving(null)}>戻る</button>
                  </>
                ) : (
                  <button className="td-mini" onClick={() => setRemoving(p.id)} title="参加者から外す">✕</button>
                )}
              </div>
            </div>
          )
        })}
      </div>
      {error && <div className="td-error">{error}</div>}
      <PresetPairs draft={draft} run={run} busy={busy} />
      <div className="td-host-add">
        <div className="td-pool-head">スマホを持っていない人を代わりに追加</div>
        <NameInput
          submitLabel="追加"
          onSubmit={async (name, position, photo) => {
            const { error: err, data } = await act({ action: 'add', name, position }, tokens)
            if (err) return err
            if (photo) {
              // 追加した人のIDは、返ってきた参加者一覧の最後の同じ名前の人
              const added = ((data?.participants ?? []) as { id: string; name: string }[]).filter(p => p.name === name).pop()
              const photoErr = added ? await uploadPhoto(added.id, photo, tokens) : '追加した人が見つかりません'
              if (photoErr) return `追加しました。写真は登録できませんでした：${photoErr}`
            }
            return null
          }}
        />
      </div>
    </div>
  )
}

function HostPanel({ draft, now, hostToken, act }: {
  draft: DraftState
  now: number
  hostToken: string
  act: DraftAct
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState<'undo' | 'reset' | 'delete' | null>(null)
  const names = useMemo(() => nameMap(draft), [draft])
  const tokens = { host: hostToken }

  // ドラフトを消して、作成画面に戻る。参加者の画面は次の読み込みで「見つからない」になる
  const remove = async () => {
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`${apiUrl}/api/team-draft/${encodeURIComponent(draft.id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host_token: hostToken }),
      })
      if (!res.ok && res.status !== 404) {
        const data = await res.json().catch(() => ({}))
        setError(typeof data.detail === 'string' ? data.detail : '削除できませんでした')
        return
      }
      localStorage.removeItem(hostKey(draft.id))
      localStorage.removeItem(seatKey(draft.id))
      window.location.href = window.location.pathname
    } catch {
      setError('通信に失敗しました。もう一度お試しください')
    } finally {
      setBusy(false)
      setConfirming(null)
    }
  }

  const run = async (body: Record<string, unknown>) => {
    setBusy(true)
    setError('')
    const { error: err } = await act(body, tokens)
    setBusy(false)
    setConfirming(null)
    if (err) setError(err)
  }

  const lastPick = draft.picks[draft.picks.length - 1]
  const problems = startProblems(draft)

  return (
    <div className="td-host">
      <div className="td-host-head">🎙 進行役メニュー</div>
      <CopyRow label="参加者用URL（全員に配る）" url={draftUrl(draft.id)} />
      <CopyRow label="閲覧用URL（参加せずに見るだけの人に配る）" url={viewUrl(draft.id)} />
      <PasscodeSetting draft={draft} hostToken={hostToken} act={act} />
      <CopyRow label="管理用URL（別の端末で進行するとき用。参加者には配らない）" url={hostUrl(draft.id, hostToken)} secret />

      {draft.phase === 'lobby' && <Settings draft={draft} busy={busy} onSave={body => run({ action: 'configure', ...body })} />}

      <div className="td-host-actions">
        {draft.phase === 'lobby' && (
          <button
            className="td-btn td-btn-primary td-btn-big"
            disabled={busy || problems.length > 0}
            onClick={() => run({ action: 'start_lottery' })}
          >
            🎲 受付を締め切ってリーダー抽選スタート
          </button>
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
        {(draft.phase === 'drafting' || draft.phase === 'done') && (lastPick || (draft.r1_events ?? []).length > 0) && (
          confirming === 'undo' ? (
            <ConfirmRow
              text={lastPick && lastPick.round > simRounds(draft)
                ? `${names.get(lastPick.leader)} チームの「${names.get(lastPick.player)}」の指名を取り消しますか？`
                : '直前の一斉公開を取り消して、その回の指名からやり直しますか？'}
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
              text="リーダーの抽選・順番・指名の結果をすべて消して、参加受付の画面から始め直しますか？参加者（前衛・後衛も）はそのまま残ります。"
              busy={busy}
              onYes={() => run({ action: 'reset' })}
              onNo={() => setConfirming(null)}
            />
          ) : (
            <button className="td-btn td-btn-danger" disabled={busy} onClick={() => setConfirming('reset')}>🔄 参加者はそのままで最初から始める</button>
          )
        )}
      </div>
      {draft.phase === 'lobby' && problems.map(p => <div key={p} className="td-hint" style={{ marginTop: 6 }}>・{p}</div>)}
      <div className="td-host-delete">
        {confirming === 'delete' ? (
          <ConfirmRow
            text="このドラフトを削除しますか？参加者・抽選・指名の結果がすべて消え、元に戻せません。"
            busy={busy}
            onYes={remove}
            onNo={() => setConfirming(null)}
          />
        ) : (
          <button className="td-link td-link-danger" disabled={busy} onClick={() => setConfirming('delete')}>このドラフトを削除する</button>
        )}
      </div>
      {draft.phase === 'drafting' && (
        <p className="td-hint" style={{ marginTop: 6 }}>スマホを持っていないリーダーの番が来たら、この画面から代わりに指名できます。</p>
      )}
      {error && <div className="td-error">{error}</div>}
      {draft.phase === 'drafting' && draft.order.length > 0 && (
        <div className="td-hint" style={{ marginTop: 6 }}>
          ルーレットの順（外れの数が同じときの順）: {draft.order.map((lid, i) => (
            <span key={lid} style={{ color: teamColor(draft, lid), marginRight: 8 }}>{i + 1}.{names.get(lid)}</span>
          ))}
        </div>
      )}
    </div>
  )
}

function Settings({ draft, busy, onSave }: {
  draft: DraftState
  busy: boolean
  onSave: (body: { title: string; team_count: number }) => void
}) {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState(draft.title)
  const [teamCount, setTeamCount] = useState(draft.team_count)
  if (!open) {
    return (
      <button className="td-link" onClick={() => { setTitle(draft.title); setTeamCount(draft.team_count); setOpen(true) }}>
        タイトル・チーム数を変える
      </button>
    )
  }
  return (
    <div className="td-setup-tools" style={{ margin: '4px 0 10px' }}>
      <input value={title} onChange={e => setTitle(e.target.value)} maxLength={60} />
      <select value={teamCount} onChange={e => setTeamCount(Number(e.target.value))} style={{ flex: '0 0 auto' }}>
        {Array.from({ length: 11 }, (_, i) => i + 2).map(n => <option key={n} value={n}>{n}チーム</option>)}
      </select>
      <button className="td-btn td-btn-ghost" onClick={() => setOpen(false)}>やめる</button>
      <button className="td-btn td-btn-primary" disabled={busy} onClick={() => { onSave({ title, team_count: teamCount }); setOpen(false) }}>保存</button>
    </div>
  )
}

/** 参加者用URLの入口。パスコードが合えばこの端末に覚えて、いつもの画面に進む */
function PasscodeGate({ id, title, onOk }: { id: string; title: string; onOk: (passcode: string) => void }) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    if (!value.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`${apiUrl}/api/team-draft/${encodeURIComponent(id)}/passcode-check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: value }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.ok) onOk(value.trim())
      else setError(res.ok ? 'パスコードが違います' : '確かめられませんでした。もう一度お試しください')
    } catch {
      setError('通信に失敗しました。もう一度お試しください')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="td-center">
      <div className="td-welcome td-passgate td-pop-in">
        <div className="td-welcome-title">🔒 {title}</div>
        <p className="td-hint">参加するにはパスコードが必要です。進行役から聞いたパスコードを入れてください。</p>
        <div className="td-passgate-row">
          <input
            value={value}
            autoFocus
            inputMode="text"
            maxLength={20}
            placeholder="パスコード"
            onChange={e => setValue(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit() }}
          />
          <button className="td-btn td-btn-primary" disabled={busy || !value.trim()} onClick={submit}>{busy ? '確認中…' : '入る'}</button>
        </div>
        {error && <div className="td-error">{error}</div>}
      </div>
    </div>
  )
}

/** 進行役メニューのパスコード。空で保存するとパスコード無し（だれでも参加できる） */
function PasscodeSetting({ draft, hostToken, act }: { draft: DraftState; hostToken: string; act: DraftAct }) {
  const [current, setCurrent] = useState('')
  const [value, setValue] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    fetch(`${apiUrl}/api/team-draft/${encodeURIComponent(draft.id)}/passcode-view`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host_token: hostToken }),
    })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (alive && d) setCurrent(d.passcode ?? '') })
      .catch(() => {})
    return () => { alive = false }
  }, [draft.id, draft.has_passcode, hostToken])

  const save = async (next: string) => {
    setBusy(true)
    setError('')
    const { error: err } = await act({ action: 'set_passcode', passcode: next }, { host: hostToken })
    setBusy(false)
    if (err) { setError(err); return }
    setCurrent(next.trim())
    setEditing(false)
  }

  return (
    <div className="td-share">
      <div className="td-share-label">参加者用URLのパスコード（入れた人だけ参加できる。閲覧用URLには要らない）</div>
      {editing ? (
        <div className="td-share-row">
          <input
            className="td-passcode-input"
            value={value}
            autoFocus
            maxLength={20}
            placeholder="空にするとパスコード無し"
            onChange={e => setValue(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) save(value) }}
          />
          <button className="td-btn td-btn-ghost" disabled={busy} onClick={() => setEditing(false)}>やめる</button>
          <button className="td-btn td-btn-primary" disabled={busy} onClick={() => save(value)}>{busy ? '保存中…' : '保存'}</button>
        </div>
      ) : (
        <div className="td-share-row">
          <span className="td-share-url">{current ? <>🔒 <b>{current}</b></> : 'なし（だれでも参加できる）'}</span>
          <button className="td-btn td-btn-ghost" onClick={() => { setValue(current); setEditing(true) }}>{current ? '変える' : '設定する'}</button>
          {current && <button className="td-btn td-btn-ghost" disabled={busy} onClick={() => save('')}>外す</button>}
        </div>
      )}
      {error && <div className="td-error">{error}</div>}
    </div>
  )
}

function CopyRow({ label, url, secret = false }: { label: string; url: string; secret?: boolean }) {
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setFailed(true)
    }
  }
  return (
    <div className="td-share">
      <div className="td-share-label">{label}</div>
      <div className="td-share-row">
        {/* 管理用URLは合言葉が入るので、画面共有で見えないよう伏せる */}
        <span className="td-share-url">{secret ? '••••••••（コピーして使う）' : url}</span>
        <button className="td-btn td-btn-ghost" onClick={copy}>{copied ? 'コピーしました' : 'コピー'}</button>
      </div>
      {failed && <div className="td-hint">コピーできませんでした。{secret ? '' : 'URLを長押ししてコピーしてください'}</div>}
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
