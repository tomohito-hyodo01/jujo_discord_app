import { useState } from 'react'

interface Props {
  submitLabel: string
  placeholder?: string
  onSubmit: (name: string) => Promise<string | null>
}

/**
 * 名前の入力。参加者が自分の名前を入れて参加する（進行役の代わりの追加でも使う）。
 * 同じ名前がすでに参加していれば、サーバーが断ってその理由を出す。
 */
export default function NameInput({ submitLabel, placeholder = '名前（例: 山田 太郎）', onSubmit }: Props) {
  const [value, setValue] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  const name = value.split(/\s+/).filter(Boolean).join(' ')

  const submit = async () => {
    if (!name || sending) return
    setSending(true)
    setError('')
    const err = await onSubmit(name)
    setSending(false)
    if (err) setError(err)
    else setValue('')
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
        <button className="td-btn td-btn-primary" disabled={!name || sending} onClick={submit}>
          {sending ? '送信中…' : submitLabel}
        </button>
      </div>
      {error && <div className="td-error">{error}</div>}
    </div>
  )
}
