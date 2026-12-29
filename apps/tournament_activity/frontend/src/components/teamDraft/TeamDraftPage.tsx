import { useEffect, useState } from 'react'
import { hostKey, seatKey } from '../../utils/teamDraft'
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

interface Route {
  id: string | null
  /** 進行役の画面（&admin）で開いているか */
  admin: boolean
  /** 閲覧用URL（&view）で開いているか。参加も操作もできず、見るだけ */
  view: boolean
}

/**
 * URLから開く画面を決める。管理用URL（&host=）で開かれたら、合言葉をこの端末に保存して
 * URLから消す。画面共有などでURLが映っても、進行役の合言葉が見えないようにするため。
 */
function readRoute(): Route {
  const params = new URLSearchParams(window.location.search)
  const id = params.get('id')
  const host = params.get('host')
  if (id && host) {
    localStorage.setItem(hostKey(id), host)
    window.history.replaceState({}, '', `${window.location.pathname}?id=${id}&admin`)
  }
  return { id, admin: params.has('admin'), view: params.has('view') }
}

/**
 * チーム分けドラフト（ログイン不要 /team-draft）
 *
 * ?id= があればそのドラフトを開き、無ければ新しく作る画面を出す。
 * ?id=…（参加者用URL）はだれが開いても参加者の画面、?id=…&admin は進行役の画面。
 * ?id=…&view（閲覧用URL）は、参加も操作もできない見るだけの画面。
 * 進行役の画面は、作った端末（と管理用URLを開いた端末）でだけ進行役メニューが出る。
 */
export default function TeamDraftPage() {
  const [route, setRoute] = useState(readRoute)

  useEffect(() => {
    const onPop = () => setRoute(readRoute())
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const open = (draftId: string, admin: boolean) => {
    window.history.pushState({}, '', `${window.location.pathname}?id=${draftId}${admin ? '&admin' : ''}`)
    setRoute({ id: draftId, admin, view: false })
  }

  return (
    <div className="td-page">
      <div className="td-bg" />
      <div className="td-container">
        {route.id
          ? <DraftRoom key={`${route.id}-${route.admin}-${route.view}`} id={route.id} adminView={route.admin && !route.view} viewOnly={route.view} />
          : <CreateView onOpen={open} />}
      </div>
    </div>
  )
}

/**
 * 「最近のドラフト」の1行。どの行にも「最初から」と「削除」を出す（作った端末でなくても使える）。
 * 「最初から」は参加者はそのままで、抽選・順番・指名の結果を消して参加受付に戻す。
 */
function RecentRow({ draft, onOpen, onDeleted, onRestarted, onRenamed }: {
  onRenamed: (title: string) => void
  draft: RecentDraft
  onOpen: (id: string, admin: boolean) => void
  onDeleted: () => void
  onRestarted: () => void
}) {
  const hostToken = localStorage.getItem(hostKey(draft.id))
  const [confirming, setConfirming] = useState<'delete' | 'restart' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [newTitle, setNewTitle] = useState(draft.title)

  const rename = async () => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const res = await fetch(`${apiUrl}/api/team-draft/${encodeURIComponent(draft.id)}/rename`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: newTitle }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(typeof data.detail === 'string' ? data.detail : '名前を変えられませんでした')
        return
      }
      setRenaming(false)
      onRenamed(data.title)
    } catch {
      setError('通信に失敗しました。もう一度お試しください')
    } finally {
      setBusy(false)
    }
  }

  const send = async (kind: 'delete' | 'restart') => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const id = encodeURIComponent(draft.id)
      const res = kind === 'delete'
        ? await fetch(`${apiUrl}/api/team-draft/${id}`, { method: 'DELETE' })
        : await fetch(`${apiUrl}/api/team-draft/${id}/restart`, { method: 'POST' })
      if (!res.ok && !(kind === 'delete' && res.status === 404)) {
        const data = await res.json().catch(() => ({}))
        setError(typeof data.detail === 'string' ? data.detail : kind === 'delete' ? '削除できませんでした' : '最初からにできませんでした')
        return
      }
      setConfirming(null)
      if (kind === 'delete') {
        localStorage.removeItem(hostKey(draft.id))
        localStorage.removeItem(seatKey(draft.id))
        onDeleted()
      } else {
        setMessage('参加受付に戻しました（参加者はそのままです）')
        onRestarted()
      }
    } catch {
      setError('通信に失敗しました。もう一度お試しください')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="td-recent-item">
      <div className="td-recent-line">
        <button className="td-recent-row" onClick={() => onOpen(draft.id, true)}>
          <span>{draft.title}{hostToken && <span className="td-recent-mine">進行役</span>}</span>
          <span className="td-hint">
            {draft.participant_count}人・{PHASE_LABEL[draft.phase] ?? draft.phase}
            {draft.created_at ? `・${draft.created_at.slice(5, 16).replace('T', ' ')}` : ''}
          </span>
        </button>
        <button className="td-mini td-recent-restart" disabled={busy} onClick={() => { setNewTitle(draft.title); setRenaming(true) }}>名前変更</button>
        <button className="td-mini td-recent-restart" disabled={busy} onClick={() => setConfirming('restart')}>最初から</button>
        <button className="td-mini td-mini-danger td-recent-delete" disabled={busy} onClick={() => setConfirming('delete')}>削除</button>
      </div>
      {renaming && (
        <div className="td-confirm td-rename" style={{ marginTop: 6 }}>
          <input
            value={newTitle}
            maxLength={60}
            autoFocus
            onChange={e => setNewTitle(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) rename() }}
          />
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="td-btn td-btn-ghost" disabled={busy} onClick={() => setRenaming(false)}>やめる</button>
            <button className="td-btn td-btn-primary" disabled={busy || !newTitle.trim()} onClick={rename}>{busy ? '送信中…' : '変更する'}</button>
          </div>
        </div>
      )}
      {confirming && (
        <div className="td-confirm" style={{ marginTop: 6 }}>
          <span>
            {confirming === 'delete'
              ? `「${draft.title}」を削除しますか？参加者・抽選・指名の結果がすべて消え、元に戻せません。`
              : `「${draft.title}」を最初からにしますか？リーダーの抽選・順番・指名の結果が消えて参加受付に戻ります。参加者（前衛・後衛も）はそのまま残ります。`}
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="td-btn td-btn-ghost" disabled={busy} onClick={() => setConfirming(null)}>やめる</button>
            <button className="td-btn td-btn-danger" disabled={busy} onClick={() => send(confirming)}>
              {busy ? '送信中…' : confirming === 'delete' ? '削除する' : '最初からにする'}
            </button>
          </div>
        </div>
      )}
      {message && <div className="td-hint" style={{ marginTop: 4 }}>{message}</div>}
      {error && <div className="td-error">{error}</div>}
    </div>
  )
}

/** この端末が進行役のドラフトのIDと合言葉（一覧に出ていない古いものも含む） */
function hostedDrafts(): { id: string; token: string }[] {
  const prefix = hostKey('')
  const result: { id: string; token: string }[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    const token = key && key.startsWith(prefix) ? localStorage.getItem(key) : null
    if (key && token) result.push({ id: key.slice(prefix.length), token })
  }
  return result
}

/** 一覧にあるドラフトと、この端末が進行役のドラフト（一覧に出ていない古いもの）をすべて削除する */
function DeleteAll({ listedIds, onDeleted }: { listedIds: string[]; onDeleted: (ids: string[]) => void }) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const targets = Array.from(new Set([...listedIds, ...hostedDrafts().map(h => h.id)]))
  if (targets.length === 0 && !message) return null

  const removeAll = async () => {
    setBusy(true)
    setMessage('')
    const deleted: string[] = []
    let failed = 0
    for (const id of targets) {
      try {
        const res = await fetch(`${apiUrl}/api/team-draft/${encodeURIComponent(id)}`, { method: 'DELETE' })
        // 404 はもう無いドラフトなので、消せたものとして扱う
        if (res.ok || res.status === 404) {
          localStorage.removeItem(hostKey(id))
          localStorage.removeItem(seatKey(id))
          deleted.push(id)
        } else {
          failed++
        }
      } catch {
        failed++
      }
    }
    setBusy(false)
    setConfirming(false)
    onDeleted(deleted)
    setMessage(failed > 0
      ? `${deleted.length}件を削除しました。${failed}件は削除できませんでした。もう一度お試しください`
      : `${deleted.length}件を削除しました`)
  }

  return (
    <div className="td-delete-all">
      {message && <div className="td-hint">{message}</div>}
      {targets.length > 0 && (confirming ? (
        <div className="td-confirm">
          <span>ドラフト{targets.length}件をすべて削除しますか？参加者・抽選・指名の結果がすべて消え、元に戻せません。</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="td-btn td-btn-ghost" disabled={busy} onClick={() => setConfirming(false)}>やめる</button>
            <button className="td-btn td-btn-danger" disabled={busy} onClick={removeAll}>{busy ? '削除中…' : 'すべて削除する'}</button>
          </div>
        </div>
      ) : (
        <button className="td-link td-link-danger" onClick={() => setConfirming(true)}>
          ドラフトをすべて削除する（{targets.length}件）
        </button>
      ))}
    </div>
  )
}

function CreateView({ onOpen }: { onOpen: (id: string, admin: boolean) => void }) {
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
      onOpen(data.id, true)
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
            <RecentRow
              key={d.id}
              draft={d}
              onOpen={onOpen}
              onDeleted={() => setRecent(prev => prev.filter(x => x.id !== d.id))}
              onRestarted={() => setRecent(prev => prev.map(x => (x.id === d.id ? { ...x, phase: 'lobby' } : x)))}
              onRenamed={title => setRecent(prev => prev.map(x => (x.id === d.id ? { ...x, title } : x)))}
            />
          ))}
        </div>
      )}
      <DeleteAll listedIds={recent.map(d => d.id)} onDeleted={ids => setRecent(prev => prev.filter(x => !ids.includes(x.id)))} />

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
