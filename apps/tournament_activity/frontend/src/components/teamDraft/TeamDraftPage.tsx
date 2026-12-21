import { useEffect, useState } from 'react'
import { hostKey } from '../../utils/teamDraft'
import { apiUrl } from './useDraft'
import DraftRoom from './DraftRoom'
import './teamDraft.css'

interface RecentDraft {
  id: string
  title: string
  phase: string
  participant_count: number
  created_at: string | null
}

const PHASE_LABEL: Record<string, string> = {
  lobby: '参加受付中', leader_lottery: 'リーダー抽選', order_roulette: '順番決め', drafting: 'ドラフト中', done: '発表済み',
}

/**
 * 管理用URL（?host=）で開かれたら、合言葉をこの端末に保存してURLから消す。
 * 画面共有などでURLが映っても、進行役の合言葉が見えないようにするため。
 */
function readIdFromUrl(): string | null {
  const params = new URLSearchParams(window.location.search)
  const id = params.get('id')
  const host = params.get('host')
  if (id && host) {
    localStorage.setItem(hostKey(id), host)
    window.history.replaceState({}, '', `${window.location.pathname}?id=${id}`)
  }
  return id
}

/**
 * チーム分けドラフト（ログイン不要 /team-draft）
 *
 * ?id= があればそのドラフトを開き、無ければ新しく作る画面を出す。
 * 作った端末（と管理用URLを開いた端末）が進行役になる。参加者は参加者用URLから名前を選んで参加する。
 */
export default function TeamDraftPage() {
  const [id, setId] = useState(readIdFromUrl)

  useEffect(() => {
    const onPop = () => setId(new URLSearchParams(window.location.search).get('id'))
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const open = (draftId: string) => {
    window.history.pushState({}, '', `${window.location.pathname}?id=${draftId}`)
    setId(draftId)
  }

  return (
    <div className="td-page">
      <div className="td-bg" />
      <div className="td-container">
        {id ? <DraftRoom key={id} id={id} /> : <CreateView onOpen={open} />}
      </div>
    </div>
  )
}

function CreateView({ onOpen }: { onOpen: (id: string) => void }) {
  const [recent, setRecent] = useState<RecentDraft[]>([])
  const [title, setTitle] = useState('団体戦チーム分け')
  const [teamCount, setTeamCount] = useState(6)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    fetch(`${apiUrl}/api/team-draft/recent`)
      .then(r => (r.ok ? r.json() : { drafts: [] }))
      .then(data => setRecent(data.drafts ?? []))
      .catch(() => {})
  }, [])

  const create = async () => {
    setSending(true)
    setError('')
    try {
      const res = await fetch(`${apiUrl}/api/team-draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, team_count: teamCount }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(typeof data.detail === 'string' ? data.detail : '作成に失敗しました')
        return
      }
      localStorage.setItem(hostKey(data.id), data.host_token)
      onOpen(data.id)
    } catch {
      setError('通信に失敗しました。もう一度お試しください')
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      <div className="td-hero">
        <span className="td-badge">TEAM DRAFT</span>
        <h1>チーム分けドラフト</h1>
        <p>参加者用のURLを配ると、各自が名前を選んで参加します。そろったら進行役が開始し、リーダーのくじ引き・指名順のルーレット・ドラフトを全員の画面で進めます。</p>
      </div>

      {recent.length > 0 && (
        <div className="td-recent">
          <div className="td-pool-head">最近のドラフト</div>
          {recent.map(d => (
            <button key={d.id} className="td-recent-row" onClick={() => onOpen(d.id)}>
              <span>{d.title}</span>
              <span className="td-hint">{d.participant_count}人・{PHASE_LABEL[d.phase] ?? d.phase}{d.created_at ? `・${d.created_at.slice(5, 16).replace('T', ' ')}` : ''}</span>
            </button>
          ))}
        </div>
      )}

      <h2 className="td-section-title">新しく作る（進行役）</h2>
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
        <p className="td-hint">作ると参加者用のURLが出ます。参加者がそろうまで受付を続けられます。</p>
        {error && <div className="td-error">{error}</div>}
        <div className="td-setup-actions">
          <button className="td-btn td-btn-primary td-btn-big" onClick={create} disabled={sending}>
            {sending ? '作成中…' : '作成して参加受付を始める'}
          </button>
        </div>
      </div>
    </>
  )
}
