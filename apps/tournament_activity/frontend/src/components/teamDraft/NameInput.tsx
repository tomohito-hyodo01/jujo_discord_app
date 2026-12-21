import { useState } from 'react'
import { POSITION_LABEL, type Position } from '../../utils/teamDraft'
import { PhotoButton } from './Avatar'

interface Props {
  submitLabel: string
  placeholder?: string
  onSubmit: (name: string, position: Position, photo: Blob | null) => Promise<string | null>
}

/**
 * 名前と前衛・後衛（と、任意で顔写真）の入力。参加者が自分で参加する（進行役の代わりの追加でも使う）。
 * 前衛・後衛はプルダウンではなく、名前の下の2つのボタンから選ぶ。
 * 同じ名前がすでに参加していれば、サーバーが断ってその理由を出す。
 */
export default function NameInput({ submitLabel, placeholder = '名前（例: 山田 太郎）', onSubmit }: Props) {
  const [value, setValue] = useState('')
  const [position, setPosition] = useState<Position | null>(null)
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  const name = value.split(/\s+/).filter(Boolean).join(' ')
  const canSubmit = !!name && !!position && !sending

  const submit = async () => {
    if (!canSubmit) return
    setSending(true)
    setError('')
    const err = await onSubmit(name, position!, photo?.blob ?? null)
    setSending(false)
    if (err) setError(err)
    else {
      setValue('')
      setPosition(null)
      setPhoto(null)
    }
  }

  return (
    <div>
      <div className="td-setup-tools">
        <input
          placeholder={placeholder}
          value={value}
          maxLength={30}
          onChange={e => { setValue(e.target.value); setError('') }}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit() }}
        />
        <button className="td-btn td-btn-primary" disabled={!canSubmit} onClick={submit}>
          {sending ? '送信中…' : submitLabel}
        </button>
      </div>
      <div className="td-position-pick" role="radiogroup" aria-label="ポジション">
        {(['front', 'back'] as Position[]).map(pos => (
          <button
            key={pos}
            type="button"
            role="radio"
            aria-checked={position === pos}
            className={`td-position-btn td-position-${pos} ${position === pos ? 'td-position-on' : ''}`}
            onClick={() => { setPosition(pos); setError('') }}
          >
            {position === pos && '✓ '}{POSITION_LABEL[pos]}
          </button>
        ))}
        {!position && <span className="td-position-hint">前衛か後衛を選んでください</span>}
      </div>
      <div className="td-photo-row">
        {photo && <img className="td-avatar" src={photo.url} alt="" style={{ width: 44, height: 44 }} />}
        <PhotoButton
          label={photo ? '写真を変える' : '顔写真を付ける（任意・発表で大きく出ます）'}
          disabled={sending}
          onPick={(blob, url) => setPhoto({ blob, url })}
        />
        {photo && <button type="button" className="td-link" onClick={() => setPhoto(null)}>写真をやめる</button>}
      </div>
      {error && <div className="td-error">{error}</div>}
    </div>
  )
}

/**
 * 参加済みの人の前衛・後衛を切り替えるボタン（いま選ばれている方が光る）。
 * small は進行役の一覧の行に並べる小さい版。
 */
export function PositionSwitch({ position, disabled, small, onChange }: {
  position?: Position | null
  disabled?: boolean
  small?: boolean
  onChange: (position: Position) => void
}) {
  return (
    <div className={`td-position-pick ${small ? 'td-position-small' : ''}`} role="radiogroup" aria-label="ポジション">
      {(['front', 'back'] as Position[]).map(pos => (
        <button
          key={pos}
          type="button"
          role="radio"
          aria-checked={position === pos}
          disabled={disabled}
          className={`td-position-btn td-position-${pos} ${position === pos ? 'td-position-on' : ''}`}
          onClick={() => { if (position !== pos) onChange(pos) }}
        >
          {small ? (pos === 'front' ? '前' : '後') : <>{position === pos && '✓ '}{POSITION_LABEL[pos]}</>}
        </button>
      ))}
      {!position && !small && <span className="td-position-hint">前衛か後衛を選んでください</span>}
    </div>
  )
}

/** 名前の横に出す前衛・後衛の小さな印 */
export function PositionTag({ position }: { position?: Position | null }) {
  if (!position) return null
  return <span className={`td-pos-tag td-pos-${position}`}>{position === 'front' ? '前' : '後'}</span>
}
