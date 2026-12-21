import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DraftState } from '../../utils/teamDraft'
import { photoUrl } from './useDraft'

/**
 * 参加者の顔。写真を登録していれば写真、していなければ名前の頭文字を丸に入れて出す。
 * ring はチームの色の縁取り（発表のときに使う）。
 */
export function Avatar({ draft, pid, size = 40, ring, className = '' }: {
  draft: DraftState; pid: string; size?: number; ring?: string; className?: string
}) {
  const p = draft.participants.find(x => x.id === pid)
  const url = photoUrl(draft.id, p)
  const [broken, setBroken] = useState<string | null>(null)
  const style = {
    width: size, height: size, fontSize: Math.round(size * 0.42),
    ...(ring ? { boxShadow: `0 0 0 ${Math.max(2, Math.round(size / 30))}px ${ring}, 0 0 ${Math.round(size / 3)}px ${ring}` } : {}),
  }
  if (url && broken !== url) {
    return <img className={`td-avatar ${className}`} style={style} src={url} alt="" onError={() => setBroken(url)} />
  }
  const initial = (p?.name ?? '?').trim().charAt(0) || '?'
  return <span className={`td-avatar td-avatar-initial ${className}`} style={style}>{initial}</span>
}

/**
 * 写真を選ぶボタン。選んだ画像はトリミングの画面で位置と大きさを合わせ、320px の正方形にして onPick に渡す。
 * スマホではカメラか写真アプリから選べる。
 */
export function PhotoButton({ label, disabled, small, onPick }: {
  label: string
  disabled?: boolean
  small?: boolean
  onPick: (photo: Blob, previewUrl: string) => void | Promise<void>
}) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [file, setFile] = useState<File | null>(null)
  return (
    <>
      <button
        type="button"
        className={small ? 'td-mini td-photo-mini' : 'td-btn td-btn-ghost td-photo-btn'}
        disabled={disabled}
        title={label}
        onClick={() => input.current?.click()}
      >
        {small ? '📷' : `📷 ${label}`}
      </button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={e => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (!f) return
          setError('')
          setFile(f)
        }}
      />
      {file && (
        <PhotoCropper
          file={file}
          onCancel={() => setFile(null)}
          onDone={async blob => {
            setFile(null)
            try {
              await onPick(blob, URL.createObjectURL(blob))
            } catch (err) {
              setError(err instanceof Error ? err.message : '写真を登録できませんでした')
            }
          }}
          onError={msg => { setFile(null); setError(msg) }}
        />
      )}
      {error && <div className="td-error">{error}</div>}
    </>
  )
}

const VIEW = 280      // トリミング枠の大きさ（px）
const OUT = 320       // 登録する画像の大きさ（px）
const MAX_ZOOM = 5

/**
 * 写真のトリミング。丸い枠の中に写る部分を切り取る。
 * ドラッグで位置、スライダー・2本指・ホイールで大きさを変える。
 */
function PhotoCropper({ file, onCancel, onDone, onError }: {
  file: File
  onCancel: () => void
  onDone: (blob: Blob) => void
  onError: (message: string) => void
}) {
  const [img, setImg] = useState<HTMLImageElement | null>(null)
  const [url, setUrl] = useState('')
  const [zoom, setZoom] = useState(1)
  const [pos, setPos] = useState({ x: 0, y: 0 })   // 画像の左上（枠の左上が原点）
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ dist: number; zoom: number } | null>(null)

  useEffect(() => {
    let alive = true
    const u = URL.createObjectURL(file)
    const el = new Image()
    el.onload = () => {
      if (!alive) return
      setImg(el)
      const b = VIEW / Math.min(el.naturalWidth, el.naturalHeight)
      setPos({ x: (VIEW - el.naturalWidth * b) / 2, y: (VIEW - el.naturalHeight * b) / 2 })
    }
    el.onerror = () => { if (alive) onError('画像を読み込めませんでした') }
    el.src = u
    setUrl(u)
    return () => { alive = false; URL.revokeObjectURL(u) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file])

  const base = img ? VIEW / Math.min(img.naturalWidth, img.naturalHeight) : 1
  const w = img ? img.naturalWidth * base * zoom : VIEW
  const h = img ? img.naturalHeight * base * zoom : VIEW
  const clamp = (p: { x: number; y: number }, ww = w, hh = h) => ({
    x: Math.min(0, Math.max(VIEW - ww, p.x)),
    y: Math.min(0, Math.max(VIEW - hh, p.y)),
  })

  // 枠の真ん中を中心に拡大・縮小する
  const applyZoom = (z: number) => {
    if (!img) return
    const nz = Math.min(MAX_ZOOM, Math.max(1, z))
    const r = nz / zoom
    const c = VIEW / 2
    setPos(p => clamp(
      { x: c - (c - p.x) * r, y: c - (c - p.y) * r },
      img.naturalWidth * base * nz, img.naturalHeight * base * nz,
    ))
    setZoom(nz)
  }

  const onDown = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom }
    }
  }
  const onMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId)
    if (!prev) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.current.size >= 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()]
      applyZoom(pinch.current.zoom * Math.hypot(a.x - b.x, a.y - b.y) / pinch.current.dist)
    } else if (pointers.current.size === 1) {
      setPos(p => clamp({ x: p.x + e.clientX - prev.x, y: p.y + e.clientY - prev.y }))
    }
  }
  const onUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId)
    if (pointers.current.size < 2) pinch.current = null
  }

  const done = () => {
    if (!img) return
    const scale = base * zoom
    const canvas = document.createElement('canvas')
    canvas.width = OUT
    canvas.height = OUT
    const ctx = canvas.getContext('2d')
    if (!ctx) { onError('画像を加工できませんでした'); return }
    ctx.drawImage(img, -pos.x / scale, -pos.y / scale, VIEW / scale, VIEW / scale, 0, 0, OUT, OUT)
    canvas.toBlob(b => (b ? onDone(b) : onError('画像を加工できませんでした')), 'image/jpeg', 0.85)
  }

  // 一覧の行はアニメーションの transform を持つので、画面全体に重ねるため body に出す
  return createPortal(
    <div className="td-crop-overlay" onClick={e => { if (e.target === e.currentTarget) onCancel() }}>
      <div className="td-crop-box td-pop-in">
        <div className="td-crop-title">写真の位置と大きさを合わせてください</div>
        <div
          className="td-crop-view"
          style={{ width: VIEW, height: VIEW }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onWheel={e => applyZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1))}
        >
          {img && (
            <img src={url} alt="" draggable={false} style={{ width: w, height: h, transform: `translate(${pos.x}px, ${pos.y}px)` }} />
          )}
          <div className="td-crop-mask" />
        </div>
        <div className="td-crop-zoom">
          <span>－</span>
          <input type="range" min={1} max={MAX_ZOOM} step={0.01} value={zoom} onChange={e => applyZoom(Number(e.target.value))} />
          <span>＋</span>
        </div>
        <div className="td-hint">ドラッグで位置、スライダーや2本指で大きさを変えられます</div>
        <div className="td-crop-actions">
          <button type="button" className="td-btn td-btn-ghost" onClick={onCancel}>やめる</button>
          <button type="button" className="td-btn td-btn-primary" disabled={!img} onClick={done}>決定</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
