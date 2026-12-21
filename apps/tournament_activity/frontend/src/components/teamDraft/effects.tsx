import { useEffect, useRef, useState } from 'react'

interface Particle {
  x: number; y: number; vx: number; vy: number
  rot: number; vr: number; w: number; h: number
  color: string; life: number; shape: 0 | 1
}

const CONFETTI_COLORS = ['#fde047', '#f59e0b', '#f472b6', '#60a5fa', '#34d399', '#ffffff', '#c084fc']

/**
 * 紙吹雪。burstKey が変わるたびに画面中央付近から弾け、rain の間は上から降り続ける。
 * 画面全体に重ねるが、クリックは下の要素に通す。
 */
export function Confetti({ burstKey, rain = false, colors = CONFETTI_COLORS, origin = 0.4 }: {
  burstKey?: string | number | null
  rain?: boolean
  colors?: string[]
  origin?: number
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const particles = useRef<Particle[]>([])
  const rainRef = useRef(rain)
  rainRef.current = rain
  const colorsRef = useRef(colors)
  colorsRef.current = colors

  // 描画ループ（1つだけ回す）
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    let raf = 0
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = window.innerWidth * dpr
      canvas.height = window.innerHeight * dpr
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    window.addEventListener('resize', resize)
    const loop = () => {
      const W = window.innerWidth
      const H = window.innerHeight
      ctx.clearRect(0, 0, W, H)
      if (rainRef.current && particles.current.length < 220) {
        for (let i = 0; i < 3; i++) particles.current.push(makeParticle(Math.random() * W, -20, 0, 2 + Math.random() * 2, colorsRef.current))
      }
      const next: Particle[] = []
      for (const p of particles.current) {
        p.vy += 0.12
        p.vx *= 0.985
        p.vy *= 0.985
        p.x += p.vx + Math.sin((p.life + p.rot) / 12) * 0.6
        p.y += p.vy
        p.rot += p.vr
        p.life++
        if (p.y < H + 40 && p.life < 360) next.push(p)
        ctx.save()
        ctx.translate(p.x, p.y)
        ctx.rotate(p.rot)
        ctx.fillStyle = p.color
        // くるくる回って見えるよう、幅を周期的に縮める
        const sx = Math.cos(p.life / 6 + p.rot)
        if (p.shape === 0) ctx.fillRect(-p.w / 2 * sx, -p.h / 2, p.w * sx, p.h)
        else { ctx.beginPath(); ctx.arc(0, 0, p.w / 2, 0, Math.PI * 2); ctx.fill() }
        ctx.restore()
      }
      particles.current = next
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', resize) }
  }, [])

  useEffect(() => {
    if (burstKey == null) return
    const W = window.innerWidth
    const H = window.innerHeight
    for (let i = 0; i < 90; i++) {
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.3
      const speed = 6 + Math.random() * 11
      particles.current.push(makeParticle(W / 2, H * origin, Math.cos(angle) * speed, Math.sin(angle) * speed, colorsRef.current))
    }
  }, [burstKey, origin])

  return <canvas ref={canvasRef} className="td-confetti" />
}

function makeParticle(x: number, y: number, vx: number, vy: number, colors: string[]): Particle {
  return {
    x, y, vx, vy,
    rot: Math.random() * Math.PI * 2,
    vr: (Math.random() - 0.5) * 0.3,
    w: 6 + Math.random() * 6,
    h: 10 + Math.random() * 8,
    color: colors[Math.floor(Math.random() * colors.length)],
    life: 0,
    shape: Math.random() < 0.8 ? 0 : 1,
  }
}

/** 選んでいる最中のぐるぐる */
export function Spinner({ size = 48, color = '#60a5fa' }: { size?: number; color?: string }) {
  return (
    <div className="td-spinner" style={{ width: size, height: size, borderTopColor: color, borderRightColor: color }} />
  )
}

/** くじ引き前のカウントダウン（3, 2, 1） */
export function Countdown({ msLeft }: { msLeft: number }) {
  const n = Math.ceil(msLeft / 1000)
  if (n <= 0) return null
  return (
    <div className="td-countdown-wrap">
      <div key={n} className="td-countdown">{n}</div>
    </div>
  )
}

/**
 * 進行役が演出を1人分ずつ進めるボタン。進行役の画面にだけ出し、画面の下に固定する
 * （一斉公開の全画面の上にも出るよう、重なり順は演出より上）
 */
export function HostStepButton({ label, disabled, onClick }: {
  label: string
  disabled?: boolean
  onClick: () => Promise<string | null>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <div className="td-host-step">
      {error && <div className="td-error">{error}</div>}
      <button
        className="td-btn td-btn-primary td-btn-big"
        disabled={disabled || busy}
        onClick={async () => {
          setBusy(true)
          setError('')
          const err = await onClick()
          setBusy(false)
          if (err) setError(err)
        }}
      >
        {busy ? '送信中…' : label}
      </button>
      <div className="td-host-step-note">進行役の画面にだけ出ています</div>
    </div>
  )
}
