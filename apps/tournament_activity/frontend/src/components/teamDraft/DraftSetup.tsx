import { useEffect, useMemo, useState } from 'react'
import { apiUrl } from './useDraft'

export interface DraftConfig {
  title: string
  team_count: number
  participants: string[]
  leader_candidates: string[]
}

interface Props {
  initial?: DraftConfig
  submitLabel: string
  onSubmit: (config: DraftConfig) => Promise<string | null>
  onCancel?: () => void
}

/**
 * 参加者とリーダー候補を決める。候補は正会員・準会員の名前を最初から全員選んだ状態で出し、
 * 来ない人を外す。会員以外の人は名前を入れて足す。
 */
export default function DraftSetup({ initial, submitLabel, onSubmit, onCancel }: Props) {
  const [title, setTitle] = useState(initial?.title ?? '団体戦チーム分け')
  const [teamCount, setTeamCount] = useState(initial?.team_count ?? 6)
  const [all, setAll] = useState<string[]>(initial?.participants ?? [])
  const [joined, setJoined] = useState<Set<string>>(new Set(initial?.participants ?? []))
  const [leaders, setLeaders] = useState<Set<string>>(new Set(initial?.leader_candidates ?? []))
  const [loading, setLoading] = useState(!initial)
  const [query, setQuery] = useState('')
  const [guest, setGuest] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    fetch(`${apiUrl}/api/team-draft/candidates`)
      .then(r => (r.ok ? r.json() : { names: [] }))
      .then((data: { names: string[] }) => {
        if (cancelled) return
        setAll(prev => [...prev, ...data.names.filter(n => !prev.includes(n))])
        if (!initial) {
          setJoined(new Set(data.names))
          setLeaders(new Set(data.names))
        }
      })
      .catch(() => { if (!cancelled) setError('会員の名前を読み込めませんでした。名前を入れて追加してください') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
    // 候補は開いたときに1回だけ読む（initial は開いたときの値を使う）
  }, [])

  const participants = all.filter(n => joined.has(n))
  const candidates = participants.filter(n => leaders.has(n))
  const filtered = useMemo(() => {
    const q = query.trim()
    return q ? all.filter(n => n.includes(q)) : all
  }, [all, query])

  const problems: string[] = []
  if (participants.length < teamCount * 2) problems.push(`${teamCount}チームに分けるには参加者が${teamCount * 2}人以上必要です`)
  if (candidates.length < teamCount) problems.push(`リーダー候補が${teamCount}人以上必要です`)

  const toggle = (set: Set<string>, name: string, on: boolean) => {
    const next = new Set(set)
    if (on) next.add(name)
    else next.delete(name)
    return next
  }

  const addGuest = () => {
    const name = guest.split(/\s+/).filter(Boolean).join(' ')
    if (!name) return
    if (!all.includes(name)) setAll(prev => [...prev, name])
    setJoined(prev => toggle(prev, name, true))
    setLeaders(prev => toggle(prev, name, true))
    setGuest('')
  }

  const submit = async () => {
    setSending(true)
    setError('')
    const err = await onSubmit({ title, team_count: teamCount, participants, leader_candidates: candidates })
    setSending(false)
    if (err) setError(err)
  }

  const perTeam = participants.length / teamCount

  return (
    <div className="td-setup">
      <label className="td-field">
        <span>タイトル</span>
        <input value={title} onChange={e => setTitle(e.target.value)} maxLength={60} />
      </label>
      <label className="td-field">
        <span>チーム数（＝リーダーの人数）</span>
        <select value={teamCount} onChange={e => setTeamCount(Number(e.target.value))}>
          {Array.from({ length: 11 }, (_, i) => i + 2).map(n => <option key={n} value={n}>{n}チーム</option>)}
        </select>
      </label>

      <div className="td-setup-summary">
        参加 <b>{participants.length}</b>人 ／ リーダー候補 <b>{candidates.length}</b>人 ／ {teamCount}チーム
        {participants.length > 0 && <>（1チーム{Number.isInteger(perTeam) ? perTeam : `${Math.floor(perTeam)}〜${Math.ceil(perTeam)}`}人）</>}
      </div>

      <div className="td-setup-tools">
        <input placeholder="名前で絞り込み" value={query} onChange={e => setQuery(e.target.value)} />
        <button className="td-btn td-btn-ghost" onClick={() => setJoined(new Set(all))}>全員参加</button>
        <button className="td-btn td-btn-ghost" onClick={() => setJoined(new Set())}>全員外す</button>
      </div>
      <p className="td-hint">左の✓が参加、右の👑がリーダー候補です。👑を外した人は抽選に入らず、指名される側になります。</p>

      {loading ? (
        <p className="td-hint">会員の名前を読み込んでいます…</p>
      ) : (
        <div className="td-setup-list">
          {filtered.map(name => {
            const isIn = joined.has(name)
            const isLeader = isIn && leaders.has(name)
            return (
              <div key={name} className={`td-setup-row ${isIn ? '' : 'td-setup-out'}`}>
                <label className="td-setup-check">
                  <input type="checkbox" checked={isIn} onChange={e => setJoined(prev => toggle(prev, name, e.target.checked))} />
                  <span>{name}</span>
                </label>
                <button
                  className={`td-crown ${isLeader ? 'td-crown-on' : ''}`}
                  disabled={!isIn}
                  onClick={() => setLeaders(prev => toggle(prev, name, !prev.has(name)))}
                  title="リーダー候補"
                >
                  👑
                </button>
              </div>
            )
          })}
        </div>
      )}

      <div className="td-setup-tools">
        <input
          placeholder="会員以外の人を追加（名前）"
          value={guest}
          onChange={e => setGuest(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) addGuest() }}
        />
        <button className="td-btn td-btn-ghost" onClick={addGuest}>追加</button>
      </div>

      {problems.map(p => <div key={p} className="td-error">{p}</div>)}
      {error && <div className="td-error">{error}</div>}

      <div className="td-setup-actions">
        {onCancel && <button className="td-btn td-btn-ghost" onClick={onCancel} disabled={sending}>やめる</button>}
        <button className="td-btn td-btn-primary td-btn-big" onClick={submit} disabled={sending || problems.length > 0}>
          {sending ? '送信中…' : submitLabel}
        </button>
      </div>
    </div>
  )
}
