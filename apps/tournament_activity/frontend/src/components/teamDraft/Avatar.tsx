import { useRef, useState } from 'react'
import type { DraftState } from '../../utils/teamDraft'
import { photoUrl, shrinkPhoto } from './useDraft'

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
 * 写真を選ぶボタン。選んだ画像は 320px の正方形に縮めて onPick に渡す。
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
        onChange={async e => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          setError('')
          try {
            const blob = await shrinkPhoto(file)
            await onPick(blob, URL.createObjectURL(blob))
          } catch (err) {
            setError(err instanceof Error ? err.message : '写真を読み込めませんでした')
          }
        }}
      />
      {error && <div className="td-error">{error}</div>}
    </>
  )
}
