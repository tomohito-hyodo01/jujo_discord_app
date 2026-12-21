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

  /** 顔写真を登録する（本人か進行役）。写真はフォームで送る（合言葉も同じフォームに入れる） */
  const uploadPhoto = useCallback(async (
    player: string,
    photo: Blob,
    tokens: { host?: string | null; seat?: string | null } = {},
  ): Promise<string | null> => {
    const form = new FormData()
    form.append('player', player)
    form.append('image', photo, 'photo.jpg')
    if (tokens.host) form.append('host_token', tokens.host)
    if (tokens.seat) form.append('seat_token', tokens.seat)
    try {
      const res = await fetch(`${apiUrl}/api/team-draft/${encodeURIComponent(id)}/photo`, { method: 'POST', body: form })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return typeof data.detail === 'string' ? data.detail : '写真を登録できませんでした'
      accept(data)
      return null
    } catch {
      return '通信に失敗しました。もう一度お試しください'
    }
  }, [id, accept])

  return { draft, error, serverNow, act, uploadPhoto }
}

/** 顔写真のURL（登録していなければ null）。版の番号を付けるので、変えたらすぐ読み直される */
export function photoUrl(draftId: string, p: { id: string; photo?: number | null } | undefined): string | null {
  if (!p?.photo) return null
  return `${apiUrl}/api/team-draft/${encodeURIComponent(draftId)}/photo/${encodeURIComponent(p.id)}?v=${p.photo}`
}

/** 選んだ画像を、真ん中を正方形に切り抜いて 320px の JPEG に縮める（送る量を小さくするため） */
export async function shrinkPhoto(file: File, size = 320): Promise<Blob> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('画像を読み込めませんでした'))
      el.src = url
    })
    const side = Math.min(img.naturalWidth, img.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('画像を加工できませんでした')
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size)
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('画像を加工できませんでした'))), 'image/jpeg', 0.85))
  } finally {
    URL.revokeObjectURL(url)
  }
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

/**
 * 進行役の合言葉を受け取って端末に覚えておく。進行役のURL（&admin）を開いた人は、
 * 作った端末でなくても進行役として操作できる。
 */
export async function fetchHostToken(id: string): Promise<string | null> {
  try {
    const res = await fetch(`${apiUrl}/api/team-draft/${encodeURIComponent(id)}/host-token`, { method: 'POST' })
    if (!res.ok) return null
    const token = (await res.json()).host_token
    if (typeof token !== 'string') return null
    localStorage.setItem(`team_draft_host_${id}`, token)
    return token
  } catch {
    return null
  }
}
