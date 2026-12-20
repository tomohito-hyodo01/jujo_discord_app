import { useEffect, type ReactNode } from 'react'

/**
 * ポータルサイトの使い方（ログイン不要）
 *
 * 誰でも見られるページなので、画像は見本データで撮ったものだけを置く（public/manual/）。
 * 画面の文言やボタン名を変えたときは、ここの説明と画像も直す。
 */

const IMAGE_BASE = `${import.meta.env.BASE_URL}manual/`

interface ShotProps {
  file: string
  alt: string
  /** 画像の実寸（読み込み中に本文がずれないように指定する） */
  width: number
  height: number
}

function Shot({ file, alt, width, height }: ShotProps) {
  return (
    <img
      src={`${IMAGE_BASE}${file}`} alt={alt} width={width} height={height} loading="lazy"
      style={{
        display: 'block', width: '100%', maxWidth: '340px', height: 'auto',
        margin: '16px auto 0', borderRadius: '10px', border: '1px solid #334155',
      }}
    />
  )
}

function Steps({ children }: { children: ReactNode }) {
  return <ol style={{ margin: 0, paddingLeft: '24px', display: 'flex', flexDirection: 'column', gap: '8px' }}>{children}</ol>
}

function Note({ children }: { children: ReactNode }) {
  return (
    <div style={{
      marginTop: '16px', padding: '12px 14px', borderRadius: '8px',
      backgroundColor: '#1e293b', fontSize: '14px', color: '#cbd5e1',
    }}>{children}</div>
  )
}

function B({ children }: { children: ReactNode }) {
  return <strong style={{ color: '#93c5fd', fontWeight: 600 }}>{children}</strong>
}

const SECTIONS: { id: string; title: string; body: ReactNode }[] = [
  {
    id: 'login',
    title: 'ログインする',
    body: (
      <>
        <Steps>
          <li>SafariやChromeなど、いつものブラウザでポータルサイトを開く</li>
          <li><B>Discordでログイン</B>を押す</li>
          <li>Discordの確認画面で許可する</li>
        </Steps>
        <Note>ブックマークしておくと便利です。同じブラウザで開けば、毎回ログインしなくて済みます。</Note>
        <Shot file="login.webp" alt="ログイン画面。中央に「Discordでログイン」ボタンがある" width={780} height={1160} />
      </>
    ),
  },
  {
    id: 'register',
    title: '選手情報を登録する',
    body: (
      <>
        <p>初めてログインすると、登録画面が出ます。<B>*</B>の付いた項目を入力して、<B>登録する</B>を押してください。</p>
        <Note>
          入力する項目は会員の種類で変わります。ゲストの方は名前と性別だけです。<br />
          「同じ名前・生年月日の選手が見つかりました」と出て、それがご自分なら<B>この選手と紐付ける</B>を押してください。
        </Note>
        <Shot file="register.webp" alt="選手登録の画面。姓、名、性別、生年月日などの入力欄が並ぶ" width={780} height={1180} />
      </>
    ),
  },
  {
    id: 'practice',
    title: '練習に参加する',
    body: (
      <>
        <Steps>
          <li>ホームの<B>イベント一覧</B>を開く</li>
          <li>参加したい練習の<B>練習参加</B>を押す</li>
        </Steps>
        <Shot file="events.webp" alt="イベント一覧。練習と大会が日付順に並び、右側に「練習参加」「大会申込」ボタンがある" width={780} height={940} />
        <p style={{ marginTop: '20px' }}>練習の行を押すと、時間や場所、参加者を確認できます。</p>
        <p style={{ marginTop: '8px' }}>行けなくなったときは、同じ画面の<B>参加をキャンセル</B>を押してください。締切後は押せないので、管理者に連絡してください。</p>
        <Shot file="practice.webp" alt="練習詳細の画面。日付、時間、場所、コート、参加者が表示される" width={780} height={1170} />
      </>
    ),
  },
  {
    id: 'court',
    title: 'コート番号を確認する',
    body: (
      <>
        <p>練習当日、コート番号が登録されると、ホームの<B>お知らせ</B>に表示されます。練習が中止になったときも、ここに出ます。</p>
        <Shot file="home.webp" alt="ホーム画面。お知らせに本日の練習とコート番号が表示されている" width={780} height={600} />
        <Note>コートの受付をした方は、練習詳細の<B>コート</B>の欄を押して番号を入力し、<B>保存</B>を押してください。</Note>
      </>
    ),
  },
  {
    id: 'tournament',
    title: '大会に申し込む（正会員・準会員）',
    body: (
      <>
        <Steps>
          <li><B>イベント一覧</B>で大会の行を押し、日程や要項を確認する</li>
          <li><B>この大会に申し込む</B>を押す</li>
          <li>種別とペアを選び、<B>申し込む</B>を押す</li>
        </Steps>
        <Shot file="tournament.webp" alt="大会の詳細画面。開催日や締切日の下に「要項の確認」「この大会に申し込む」ボタンがある" width={780} height={1370} />
        <Shot file="apply.webp" alt="大会申込の画面。地域、大会名、種別、ペア選手を選び「申し込む」を押す" width={780} height={1060} />
        <Note>
          ペアの方が一覧にいないときは、申込画面に出ているURLを送ると、ご本人に登録してもらえます。ログインは要りません。<br />
          申し込んだ内容は<B>申込履歴</B>で確認できます。ペアの変更やキャンセルも、締切前ならここからできます。
        </Note>
      </>
    ),
  },
  {
    id: 'help',
    title: '困ったときは',
    body: (
      <>
        <h3 style={{ fontSize: '15px', color: '#f1f5f9', marginBottom: '4px' }}>「利用権限がありません」と出る</h3>
        <p>Discordのロールがまだ付いていない可能性があります。管理者に連絡し、ロールが付いてからもう一度ログインしてください。</p>
        <h3 style={{ fontSize: '15px', color: '#f1f5f9', margin: '16px 0 4px' }}>登録した情報を直したい</h3>
        <p>左上の<B>☰</B>を押し、自分の名前から<B>マイページ</B>を開くと直せます。</p>
        <h3 style={{ fontSize: '15px', color: '#f1f5f9', margin: '16px 0 4px' }}>それでも解決しない</h3>
        <p>Discordで管理者に連絡してください。</p>
      </>
    ),
  },
]

export default function ManualPage() {
  useEffect(() => {
    const previous = document.title
    document.title = 'ポータルサイトの使い方 | 十条クラブ'
    return () => { document.title = previous }
  }, [])

  const portalUrl = import.meta.env.BASE_URL

  return (
    <div style={{ minHeight: '100%', backgroundColor: '#0a1628', color: '#e2e8f0' }}>
      <main style={{ maxWidth: '640px', margin: '0 auto', padding: '32px 16px 64px', fontSize: '16px', lineHeight: 1.8 }}>
        <p style={{ fontSize: '14px', color: '#94a3b8' }}>十条クラブ</p>
        <h1 style={{ fontSize: '26px', lineHeight: 1.4, color: '#fff', marginBottom: '20px' }}>ポータルサイトの使い方</h1>
        <a href={portalUrl} style={{
          display: 'block', padding: '14px', borderRadius: '8px', textAlign: 'center',
          backgroundColor: '#2563eb', color: '#fff', fontWeight: 600, textDecoration: 'none',
        }}>ポータルサイトを開く</a>

        <nav aria-label="目次" style={{ margin: '28px 0 0', borderTop: '1px solid #1e293b' }}>
          {SECTIONS.map(s => (
            <a key={s.id} href={`#${s.id}`} style={{
              display: 'block', padding: '10px 4px', borderBottom: '1px solid #1e293b',
              color: '#93c5fd', textDecoration: 'none',
            }}>{s.title}</a>
          ))}
        </nav>

        {SECTIONS.map(s => (
          <section key={s.id} id={s.id} style={{ paddingTop: '44px' }}>
            <h2 style={{ fontSize: '20px', lineHeight: 1.5, color: '#fff', marginBottom: '12px' }}>{s.title}</h2>
            {s.body}
          </section>
        ))}

        <p style={{ marginTop: '48px', fontSize: '13px', color: '#94a3b8' }}>画面の画像は見本です。名前や大会は実在しません。</p>
      </main>
    </div>
  )
}
