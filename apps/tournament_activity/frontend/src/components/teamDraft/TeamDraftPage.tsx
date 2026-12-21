import { useEffect, useState } from 'react'
import { hostKey } from '../../utils/teamDraft'
import { apiUrl } from './useDraft'
import DraftRoom from './DraftRoom'
import DraftSetup from './DraftSetup'
import './teamDraft.css'

interface RecentDraft {
  id: string
  title: string
  phase: string
  participant_count: number
  created_at: string | null
}

const PHASE_LABEL: Record<string, string> = {
  lobby: '開始前', leader_lottery: 'リーダー抽選', order_roulette: '順番決め', drafting: 'ドラフト中', done: '発表済み',
}

/**
 * チーム分けドラフト（ログイン不要 /team-draft）
 *
 * ?id= があればそのドラフトを開き、無ければ新しく作る画面を出す。
 * 作った端末には進行役の合言葉を保存し、その端末だけが抽選やドラフトを進められる。
 */
export default function TeamDraftPage() {
  const [id, setId] = useState(() => new URLSearchParams(window.location.search).get('id'))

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

  useEffect(() => {
    fetch(`${apiUrl}/api/team-draft/recent`)
      .then(r => (r.ok ? r.json() : { drafts: [] }))
      .then(data => setRecent(data.drafts ?? []))
      .catch(() => {})
  }, [])

  return (
    <>
      <div className="td-hero">
        <span className="td-badge">TEAM DRAFT</span>
        <h1>チーム分けドラフト</h1>
        <p>リーダーをくじで選び、ルーレットで決めた順に選手を指名していきます。URLを共有すれば、全員が同じ画面で様子を見られます。</p>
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

      <h2 className="td-section-title">新しく作る</h2>
      <DraftSetup
        submitLabel="この内容で作成する"
        onSubmit={async config => {
          try {
            const res = await fetch(`${apiUrl}/api/team-draft`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(config),
            })
            const data = await res.json().catch(() => ({}))
            if (!res.ok) return typeof data.detail === 'string' ? data.detail : '作成に失敗しました'
            localStorage.setItem(hostKey(data.id), data.host_token)
            onOpen(data.id)
            return null
          } catch {
            return '通信に失敗しました。もう一度お試しください'
          }
        }}
      />
    </>
  )
}
