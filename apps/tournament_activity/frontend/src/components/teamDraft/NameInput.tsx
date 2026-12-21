import { useEffect, useState } from 'react'
import { apiUrl } from './useDraft'

const OTHER = '__other__'

// 会員の名前は一度読めば足りるので、画面をまたいで使い回す
let memberCache: Promise<string[]> | null = null
function loadMembers(): Promise<string[]> {
  if (!memberCache) {
    memberCache = fetch(`${apiUrl}/api/team-draft/candidates`)
      .then(r => (r.ok ? r.json() : { names: [] }))
      .then((d: { names?: string[] }) => d.names ?? [])
      .catch(() => {
        memberCache = null
        return []
      })
  }
  return memberCache
}

interface Props {
  /** もう参加している名前（一覧から外す） */
  taken: string[]
  submitLabel: string
  onSubmit: (name: string) => Promise<string | null>
}

/**
 * 名前の入力。会員（正会員・準会員）は一覧から選び、会員以外の人だけ手で入力する。
 * 一覧から選ばせるのは、表記ゆれで同じ人が二重に参加するのを防ぐため。
 */
export default function NameInput({ taken, submitLabel, onSubmit }: Props) {
  const [members, setMembers] = useState<string[] | null>(null)
  const [choice, setChoice] = useState('')
  const [other, setOther] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    loadMembers().then(names => { if (alive) setMembers(names) })
    return () => { alive = false }
  }, [])

  const takenSet = new Set(taken)
  const options = (members ?? []).filter(n => !takenSet.has(n))
  const name = choice === OTHER ? other.split(/\s+/).filter(Boolean).join(' ') : choice

  const submit = async () => {
    if (!name) return
    setSending(true)
    setError('')
    const err = await onSubmit(name)
    setSending(false)
    if (err) setError(err)
    else { setChoice(''); setOther('') }
  }

  return (
    <div>
      <div className="td-setup-tools">
        <select value={choice} onChange={e => { setChoice(e.target.value); setError('') }} disabled={members === null}>
          <option value="">{members === null ? '名前を読み込んでいます…' : '名前を選んでください'}</option>
          {options.map(n => <option key={n} value={n}>{n}</option>)}
          <option value={OTHER}>一覧にない（会員以外の方）</option>
        </select>
        {choice !== OTHER && (
          <button className="td-btn td-btn-primary" disabled={!name || sending} onClick={submit}>
            {sending ? '送信中…' : submitLabel}
          </button>
        )}
      </div>
      {choice === OTHER && (
        <div className="td-setup-tools" style={{ marginTop: 8 }}>
          <input
            placeholder="名前（例: 山田 太郎）"
            value={other}
            maxLength={30}
            onChange={e => setOther(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit() }}
            autoFocus
          />
          <button className="td-btn td-btn-primary" disabled={!name || sending} onClick={submit}>
            {sending ? '送信中…' : submitLabel}
          </button>
        </div>
      )}
      {error && <div className="td-error">{error}</div>}
    </div>
  )
}
