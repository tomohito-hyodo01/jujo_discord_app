import { useCallback, useEffect, useRef, useState } from 'react'
import type { DraftState } from '../../utils/teamDraft'

export const apiUrl = import.meta.env.VITE_API_URL || 'http://localhost:8000'

const POLL_MS = 1000
const HIDDEN_POLL_MS = 5000

/**
 * ドラフトの状態を1秒ごとに取りに行き、サーバー時計とのずれも測る。
 * 演出はサーバー時刻で進めるので、端末の時計がずれていても全員同じ場面が出る。
 */
export function useDraft(id: string) {
  const [draft, setDraft] = useState<DraftState | null>(null)
  const [error, setError] = useState('')
  const versionRef = useRef<number | null>(null)
  // 往復が一番短かったときのずれを使う（測定の誤差が小さい）
  const clockRef = useRef<{ offset: number; rtt: number }>({ offset: 0, rtt: Infinity })

  const sample = (serverTime: number, sentAt: number, receivedAt: number) => {
    const rtt = receivedAt - sentAt
    const offset = serverTime - (sentAt + receivedAt) / 2
    const c = clockRef.current
    // 古い測定は少しずつ信用を下げ、回線状況が変わっても追従する
    c.rtt += 20
    if (rtt <= c.rtt) clockRef.current = { offset, rtt }
  }

  const accept = useCallback((data: DraftState) => {
    versionRef.current = data.version
    setDraft(data)
  }, [])

  useEffect(() => {
    let stopped = false
    let timer: number | undefined
    const tick = async () => {
      const sentAt = Date.now()
      try {
        const v = versionRef.current
        const res = await fetch(`${apiUrl}/api/team-draft/${encodeURIComponent(id)}${v != null ? `?v=${v}` : ''}`)
        const receivedAt = Date.now()
        if (res.status === 404) {
          setError('このドラフトは見つかりません。削除されたか、URLが間違っています。')
          return
        }
        if (res.ok) {
          const data = await res.json()
          sample(data.server_time, sentAt, receivedAt)
          if (!data.unchanged) accept(data)
          setError('')
        }
      } catch {
        // 一時的な通信切れは次の回で取り直す
      }
      if (!stopped) timer = window.setTimeout(tick, document.hidden ? HIDDEN_POLL_MS : POLL_MS)
    }
    const onVisible = () => {
      if (!document.hidden) {
        window.clearTimeout(timer)
        tick()
      }
    }
    tick()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [id, accept])

  const serverNow = useCallback(() => Date.now() + clockRef.current.offset, [])

  /** 操作を送る。成功したら返ってきた状態をすぐ反映し、返ってきた中身も渡す */
  const act = useCallback(async (
    body: Record<string, unknown>,
    tokens: { host?: string | null; seat?: string | null } = {},
  ): Promise<{ error: string | null; data?: Record<string, unknown> }> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    // 合言葉は本文で送る（本番サーバーの手前の層が独自ヘッダーを通さないため）
    body = {
      ...body,
      ...(tokens.host ? { host_token: tokens.host } : {}),
      ...(tokens.seat ? { seat_token: tokens.seat } : {}),
    }
    try {
      const res = await fetch(`${apiUrl}/api/team-draft/${encodeURIComponent(id)}/action`, {
        method: 'POST', headers, body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return { error: typeof data.detail === 'string' ? data.detail : '操作に失敗しました' }
      accept(data)
      return { error: null, data }
    } catch {
      return { error: '通信に失敗しました。もう一度お試しください' }
    }
  }, [id, accept])

  return { draft, error, serverNow, act }
}

export type DraftAct = ReturnType<typeof useDraft>['act']

/**
 * サーバー時刻を描画のたびに返す。active の間は毎フレーム、それ以外は0.25秒ごとに更新する。
 */
export function useNow(serverNow: () => number, active: boolean): number {
  const [now, setNow] = useState(serverNow)
  useEffect(() => {
    let raf = 0
    let timer = 0
    if (active) {
      const loop = () => { setNow(serverNow()); raf = requestAnimationFrame(loop) }
      raf = requestAnimationFrame(loop)
    } else {
      timer = window.setInterval(() => setNow(serverNow()), 250)
    }
    return () => { cancelAnimationFrame(raf); window.clearInterval(timer) }
  }, [serverNow, active])
  return now
}

/** ポータルにログインしている人の Discord ID（ログインしていなければ null） */
export function portalDiscordId(): string | null {
  try {
    const raw = localStorage.getItem('jujo_auth')
    const id = raw ? JSON.parse(raw)?.userId : null
    return typeof id === 'string' && id ? id : null
  } catch {
    return null
  }
}

/** ポータルの管理者か（サーバーに問い合わせる） */
export async function checkPortalAdmin(): Promise<boolean> {
  const discordId = portalDiscordId()
  if (!discordId) return false
  try {
    const res = await fetch(`${apiUrl}/api/team-draft/admin-check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ discord_id: discordId }),
    })
    return res.ok && !!(await res.json()).is_admin
  } catch {
    return false
  }
}

/**
 * ポータルの管理者なら、そのドラフトの進行役の合言葉を受け取って端末に覚えておく。
 * 作った端末でなくても、削除・最初からやり直しなどができるようにするため。
 */
export async function claimHostToken(id: string): Promise<string | null> {
  const discordId = portalDiscordId()
  if (!discordId) return null
  try {
    const res = await fetch(`${apiUrl}/api/team-draft/${encodeURIComponent(id)}/admin-host`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ discord_id: discordId }),
    })
    if (!res.ok) return null
    const token = (await res.json()).host_token
    if (typeof token !== 'string') return null
    localStorage.setItem(`team_draft_host_${id}`, token)
    return token
  } catch {
    return null
  }
}
