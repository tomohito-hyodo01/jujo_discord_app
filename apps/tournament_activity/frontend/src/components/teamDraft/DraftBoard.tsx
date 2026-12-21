import { useEffect, useMemo, useState } from 'react'
import {
  type DraftPick, type DraftState, type R1Event, PICK_REVEAL_MS, R1_CONTEST_SPIN_FROM, R1_CONTEST_SPIN_MS,
  availableIds, clamp01, currentLeader, easeOutCubic, nameMap, pendingBidders, r1EventEndsAt, r1StepCount,
  r1StepReadyAt, r1SummaryAt, currentSimRound, lossCounts, priorityOrder, simRounds, slotCounts,
  openPairs, pairingEndsAt, positionOf, turnsTaken, POSITION_LABEL,
  PAIR_SHUFFLE_MS, PAIR_SETTLE_STEP_MS, R1_CARD_MS, teamColor, totalRounds,
} from '../../utils/teamDraft'
import { Confetti, HostStepButton, Spinner } from './effects'
import { PositionTag } from './NameInput'
import { Avatar } from './Avatar'

interface Props {
  draft: DraftState
  now: number
  me: string | null
  isHost: boolean
  onPick: (playerId: string, pickIndex: number) => Promise<string | null>
  /** 1〜3巡目の同時指名。leader は進行役が代わりに指名するときだけ渡す */
  onBid: (playerId: string, leader: string | null, attempt: number) => Promise<string | null>
  /** 進行役の画面でだけ渡す。同時指名の一斉公開を1枚ずつめくる */
  onHost?: (body: Record<string, unknown>) => Promise<string | null>
}

/**
 * ドラフト本番。プロ野球のドラフトと同じやり方で進める。
 * 1〜3巡目: 全リーダーが同時に指名し、そろったら一斉に公開する。被ったらくじで交渉権を決め、
 *        外れたリーダーは再指名する（外れ1位・外れ2位…）。
 * 4巡目以降: 番のリーダーの端末にだけ「ドラフト指名へ進む」が出て、ほかの人には「選択中」のぐるぐるが出る。
 *        同時指名が終わったら進行役が「ランダムでペアを組む」を押し、全員の画面で高速シャッフルの演出が流れる。
 *        そのあと1回の番で、前衛・後衛のペアを1組指名する。
 *        順番は、同時指名のくじで外れた回数が多いチームから（同じならルーレットの順）で毎巡同じ。
 *        指名が入ると全員の画面で発表の演出が流れる。
 */
export default function DraftBoard({ draft, now, me, isHost, onPick, onBid, onHost }: Props) {
  const names = useMemo(() => nameMap(draft), [draft])
  // 開いている指名画面。'mine' は自分の指名、'proxy' は進行役の代理指名
  const [pickMode, setPickMode] = useState<{ kind: 'mine' | 'proxy'; leader: string } | null>(null)
  // 1巡目に自分が出した指名（中身はサーバーから返ってこないので手元で覚えておく）
  const [myBid, setMyBid] = useState<{ attempt: number; player: string } | null>(null)

  const T = draft.team_count
  const events = draft.r1_events ?? []
  const attempt = events.length
  const lastEvent = events[events.length - 1]
  const r1Revealing = !!lastEvent && now < r1EventEndsAt(lastEvent)
  const simRound = currentSimRound(draft)
  const inRound1 = simRound !== null
  const nSim = simRounds(draft)
  // いまの巡で何回目の同時指名か（0なら最初の指名、1以上は外れ○位の再指名）
  const attemptInRound = events.filter(e => (e.round ?? 1) === simRound).length
  const latest = draft.picks[draft.picks.length - 1]
  const seqRevealing = !!latest && latest.round > nSim && now - latest.at < PICK_REVEAL_MS
  // 発表中の番の指名（ペアなら2人）
  const latestTurn = seqRevealing
    ? draft.picks.filter(p => p.round > nSim && (latest.turn !== undefined ? p.turn === latest.turn : p === latest))
    : []
  // 発表中のペアは、発表が終わるまで「まだ指名されていないペア」に残しておく
  const latestTurnPairCount = latestTurn.length > 0 ? 1 : 0
  const pairEnd = pairingEndsAt(draft)
  const pairingAnim = pairEnd !== null && now < pairEnd
  const revealing = r1Revealing || seqRevealing || pairingAnim
  const needPairs = draft.phase === 'drafting' && currentSimRound(draft) === null && !(draft.pairs?.length)
  const ready = draft.phase === 'drafting' && !revealing && !needPairs

  const leader = currentLeader(draft)
  const pickNo = draft.picks.length
  const turn = turnsTaken(draft)
  const round = simRound ?? nSim + 1 + Math.floor(turn / T)
  const pairs = openPairs(draft)
  const losses = lossCounts(draft)
  const available = availableIds(draft)
  const pending = inRound1 ? pendingBidders(draft) : []
  const bidLeaders = new Set(draft.bid_leaders ?? [])
  const myTurn = !!me && (inRound1 ? pending.includes(me) : leader === me)
  const isLeader = !!me && draft.order.includes(me)
  // 発表中は、その発表で決まった指名を盤に出さない（発表の前に名前が見えないように）
  const visiblePicks = draft.picks.filter(p =>
    !(r1Revealing && p.round === (lastEvent.round ?? 1) && p.at === lastEvent.at) && !latestTurn.includes(p))

  // 指名が入ったり一斉公開が始まったら（ほかの端末や取り消しでも）指名画面を閉じる
  useEffect(() => { setPickMode(null) }, [pickNo, attempt])

  const submit = async (player: string) => {
    if (!pickMode) return '指名画面を開き直してください'
    const proxyLeader = pickMode.kind === 'proxy' ? pickMode.leader : null
    const err = inRound1 ? await onBid(player, proxyLeader, attempt) : await onPick(player, pickNo)
    if (!err) {
      if (inRound1 && !proxyLeader) setMyBid({ attempt, player })
      setPickMode(null)
    }
    return err
  }

  const goButton = (label: string) => (
    <button
      className="td-btn td-btn-primary td-btn-big td-go-pick"
      disabled={!ready}
      onClick={() => setPickMode({ kind: 'mine', leader: me! })}
    >
      {ready ? label : '発表が終わるまでお待ちください…'}
    </button>
  )

  // 代わりに指名できるリーダー（進行役のみ。自分の分は自分のボタンから）
  const proxyTargets = !isHost || !ready ? [] : inRound1 ? pending.filter(l => l !== me) : leader && leader !== me ? [leader] : []

  return (
    <div className="td-draft">
      {lastEvent && r1Revealing && <Round1Reveal draft={draft} ev={lastEvent} now={now} names={names} onHost={onHost} />}
      {latest && seqRevealing && <PickReveal draft={draft} picks={latestTurn} now={now} names={names} />}
      {pairingAnim && <PairShuffle draft={draft} now={now} names={names} />}

      {pickMode && ready && (
        <PickScreen
          draft={draft}
          names={names}
          leader={pickMode.leader}
          roundLabel={inRound1
            ? (attemptInRound > 0 ? `第${round}巡 の再指名（外れ${round}位）` : `第${round}巡 の指名（全員同時）`)
            : `第${round}巡 の指名（ペア）`}
          proxy={pickMode.kind === 'proxy'}
          available={available}
          pairs={inRound1 ? null : pairs}
          note={inRound1 ? 'ほかのリーダーと被ったら、くじ引きで交渉権を決めます' : 'ランダムに組まれたペアから1組を選んでください'}
          onClose={() => setPickMode(null)}
          onPick={submit}
        />
      )}

      {isLeader && draft.phase === 'drafting' && (
        <div className="td-leader-badge" style={{ ['--team' as string]: teamColor(draft, me!) }}>
          👑 あなたはリーダーです（{names.get(me!)} チーム・指名順 {draft.order.indexOf(me!) + 1}番）
        </div>
      )}

      <div className="td-turn-banner" style={leader ? { ['--team' as string]: teamColor(draft, leader) } : undefined}>
        {draft.phase === 'done' ? (
          <div className="td-turn-main">全員の指名が終わりました</div>
        ) : inRound1 ? (
          <>
            <div className="td-turn-round">
              第{round}巡 / 全{totalRounds(draft)}巡　{attemptInRound > 0 ? `外れ${round}位の再指名（${attemptInRound + 1}回目）` : '全リーダーが同時に指名'}
            </div>
            {myTurn ? (
              bidLeaders.has(me!) ? (
                <>
                  <div className="td-turn-main">
                    指名を送りました{myBid && myBid.attempt === attempt ? `（${names.get(myBid.player)}）` : ''}
                  </div>
                  <p className="td-hint">全員の指名がそろうと、一斉に公開します。公開までは指名を変えられます。</p>
                  <button className="td-btn td-btn-ghost" disabled={!ready} onClick={() => setPickMode({ kind: 'mine', leader: me! })}>
                    指名を変える
                  </button>
                </>
              ) : (
                <>
                  <div className="td-turn-main td-glow-text">あなたも指名してください！</div>
                  {goButton('ドラフト指名へ進む ▶')}
                </>
              )
            ) : (
              <div className="td-turn-main">{revealing ? '一斉公開中！' : '全員の指名がそろうと、一斉に公開します'}</div>
            )}
            <div className="td-bid-status">
              {pending.map(l => (
                <span key={l} className={`td-bid-chip ${bidLeaders.has(l) ? 'td-bid-done' : ''}`} style={{ ['--team' as string]: teamColor(draft, l) }}>
                  {bidLeaders.has(l) ? '✓' : <Spinner size={12} color={teamColor(draft, l)} />}
                  {names.get(l)}
                </span>
              ))}
            </div>
          </>
        ) : leader && needPairs ? (
          <>
            <div className="td-turn-round">第{round}巡から　前衛・後衛のペアで指名します</div>
            <div className="td-turn-main">残りの{available.length}人を、ランダムにペアにします</div>
            {/* 3巡目の一斉公開中は、公開の「めくる」ボタンと同じ場所に重なるので出さない */}
            {isHost && onHost && !revealing ? (
              <HostStepButton label="🔀 ランダムでペアを組む" onClick={() => onHost({ action: 'make_pairs' })} />
            ) : revealing ? null : (
              <div className="td-turn-waiting">
                <Spinner size={24} color="#fde047" />
                <span>進行役がペアを組むのを待っています…</span>
              </div>
            )}
          </>
        ) : leader ? (
          <>
            <div className="td-turn-round">
              第{round}巡 / 全{totalRounds(draft)}巡（外れが多いチームから・ペアを1組ずつ指名）　残り{pairs.length}組
            </div>
            <div className="td-prio">
              {priorityOrder(draft).map((l, i) => (
                <span key={l} className={`td-prio-item ${l === leader ? 'td-prio-now' : ''}`} style={{ ['--team' as string]: teamColor(draft, l) }}>
                  {i > 0 && <span className="td-prio-arrow">→</span>}
                  {names.get(l)}{(losses.get(l) ?? 0) > 0 && <small>（外れ{losses.get(l)}）</small>}
                </span>
              ))}
            </div>
            {myTurn ? (
              <>
                <div className="td-turn-main td-glow-text">あなたの番です！</div>
                {goButton('ドラフト指名へ進む ▶')}
              </>
            ) : (
              <div className="td-turn-waiting">
                <Spinner size={30} color={teamColor(draft, leader)} />
                <span><b>{names.get(leader)}</b> さんが選択中…</span>
              </div>
            )}
          </>
        ) : null}
      </div>

      {proxyTargets.length > 0 && (
        <div className="td-proxy">
          <span className="td-hint">端末を持っていないリーダーの分は、進行役が代わりに指名できます。</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {proxyTargets.map(l => (
              <button key={l} className="td-btn td-btn-ghost" onClick={() => setPickMode({ kind: 'proxy', leader: l })}>
                {names.get(l)} さんの代わりに指名{inRound1 && bidLeaders.has(l) ? '（済）' : ''}
              </button>
            ))}
          </div>
        </div>
      )}

      <TeamBoard draft={draft} picks={visiblePicks} names={names} activeLeader={revealing ? null : leader} />

      {draft.phase === 'drafting' && !pairingAnim && (draft.pairs?.length ?? 0) > 0 ? (
        <div className="td-pool">
          <div className="td-pool-head">まだ指名されていないペア（{pairs.length + latestTurnPairCount}組）</div>
          <div className="td-pair-list">
            {(draft.pairs ?? [])
              .filter(pair => !pair.some(id => visiblePicks.some(v => v.player === id)))
              .map(pair => <PairCard key={pair.join('-')} draft={draft} pair={pair} names={names} />)}
          </div>
        </div>
      ) : draft.phase === 'drafting' && (
        <div className="td-pool">
          <div className="td-pool-head">まだ指名されていない選手（{draft.participants.length - T - visiblePicks.length}人）</div>
          <div className="td-pool-list">
            {draft.participants
              .filter(p => !draft.leaders.includes(p.id) && !visiblePicks.some(v => v.player === p.id))
              .map(p => <span key={p.id} className="td-chip">{p.name}</span>)}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * 同時指名（1〜3巡目）の一斉公開（全員の画面に同時に出る）。進行役が押すたびに1チームずつめくり、
 * めくり終わったら重複のくじを1件ずつ回す。最後にまとめを出して閉じる。
 */
function Round1Reveal({ draft, ev, now, names, onHost }: {
  draft: DraftState
  ev: R1Event
  now: number
  names: Map<string, string>
  onHost?: (body: Record<string, unknown>) => Promise<string | null>
}) {
  const steps = ev.steps ?? []
  const n = ev.bids.length
  const round = ev.round ?? 1
  const nSim = simRounds(draft)
  const events = draft.r1_events ?? []
  const attemptInRound = events.filter(e => (e.round ?? 1) === round && e.attempt <= ev.attempt).length
  const total = r1StepCount(ev)
  const complete = steps.length >= total
  const ready = now >= r1StepReadyAt(ev)
  const at = (k: number) => (k < steps.length ? steps[k] : Infinity)
  const cardsAllShown = steps.length >= n && now >= at(n - 1) + 600
  const dupPlayers = new Set(ev.contests.map(c => c.player))
  const settledAt = (c: number) => at(n + c) + R1_CONTEST_SPIN_FROM + R1_CONTEST_SPIN_MS
  // くじが済んだ重複で外れたリーダー
  const lostLeaders = new Set(
    ev.contests.filter((_, c) => now >= settledAt(c)).flatMap(c => c.leaders.filter(l => l !== c.winner)),
  )
  // 見せるくじ: 回したものの最新。めくり終わってまだ回していなければ、次のくじを「抽選前」で見せる
  const contestIdx = steps.length > n ? steps.length - n - 1 : cardsAllShown && ev.contests.length > 0 ? 0 : -1
  const summary = now >= r1SummaryAt(ev)
  const losers = ev.contests.flatMap(c => c.leaders.filter(l => l !== c.winner))
  const end = r1EventEndsAt(ev)
  const fade = Number.isFinite(end) && now > end - 450 ? Math.max(0, (end - now) / 450) : 1

  // いま発表しているカード（めくってから R1_CARD_MS のあいだ全画面で大きく出す）
  const lastShown = Math.min(steps.length, n) - 1
  const spotlight = lastShown >= 0 && now < at(lastShown) + R1_CARD_MS - 150 ? lastShown : -1

  // めくり終わったあとは次が無いので、ボタンも文言も出さない
  const nextLabel = complete
    ? ''
    : steps.length < n
      ? `🃏 ${names.get(ev.bids[steps.length].leader)} チームの指名をめくる（${steps.length + 1} / ${n}）`
      : `🎲 重複の抽選をする：${names.get(ev.contests[steps.length - n].player)}`

  return (
    <div className="td-reveal-overlay td-r1-overlay" style={{ opacity: fade, ['--team' as string]: '#facc15' }}>
      <div className="td-reveal-inner td-r1-inner">
        <div className="td-reveal-header td-slide-down">第{round}巡　選択希望選手</div>
        <div className="td-reveal-kicker" style={{ marginTop: 6 }}>
          {attemptInRound > 1 ? `${attemptInRound}回目の指名（外れ${round}位）` : '全員の指名がそろいました'}
        </div>
        {steps.length === 0 && <div className="td-r1-wait">進行役の合図で、1チームずつ公開します</div>}
        <div className="td-r1-grid">
          {ev.bids.map((b, i) => {
            const shown = now >= at(i)
            const color = teamColor(draft, b.leader)
            const dup = dupPlayers.has(b.player) && cardsAllShown
            const lost = lostLeaders.has(b.leader)
            // 枠を光らせるのは、いちばん新しく発表したチームだけ。まだのチームは控えめな枠
            const current = shown && i === lastShown && !cardsAllShown
            return (
              <div
                key={b.leader}
                className={`td-r1-card ${shown ? '' : 'td-r1-closed'} ${current ? 'td-r1-current' : ''} ${lost ? 'td-r1-lost' : ''}`}
                style={{ ['--team' as string]: color }}
              >
                <div className="td-r1-team">{names.get(b.leader)} チーム</div>
                {shown ? (
                  <div className="td-r1-player td-flip-in">
                    <Avatar draft={draft} pid={b.player} size={46} ring={color} />
                    <span>{names.get(b.player)}</span>
                  </div>
                ) : (
                  <div className="td-r1-player td-r1-hidden">？</div>
                )}
                {dup && !lost && <span className="td-r1-dup">重複</span>}
                {lost && <span className="td-r1-dup td-r1-miss">外れ</span>}
              </div>
            )
          })}
        </div>

        {spotlight >= 0 && (
          <PlayerSpotlight
            key={`${ev.attempt}-${spotlight}`}
            draft={draft}
            leader={ev.bids[spotlight].leader}
            players={[ev.bids[spotlight].player]}
            heading={`第${round}巡　選択希望選手`}
            names={names}
            elapsed={now - at(spotlight)}
            duration={R1_CARD_MS - 150}
          />
        )}

        {contestIdx >= 0 && !summary && (
          <ContestLottery
            key={contestIdx}
            draft={draft}
            contest={ev.contests[contestIdx]}
            elapsed={now - at(n + contestIdx)}
            names={names}
          />
        )}

        {summary && (
          <div className="td-r1-summary td-pop-in">
            {losers.length > 0 ? (
              <>
                <div className="td-finish-main">外れたリーダーは再指名します（外れ{round}位）</div>
                <div className="td-finish-sub">{losers.map(l => names.get(l)).join('、')}</div>
              </>
            ) : (
              <>
                <Confetti burstKey={`r1-done-${ev.attempt}`} colors={['#fde047', '#ffffff', '#f59e0b']} origin={0.5} />
                <div className="td-finish-main">全チームの{round}巡目が決まりました！</div>
                <div className="td-finish-sub">
                  {round < nSim
                    ? `${round + 1}巡目も全リーダーが同時に指名します`
                    : `${round + 1}巡目からは、残りの選手をランダムにペアにして、外れが多いチームから1組ずつ指名します`}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {onHost && !complete && (
        <HostStepButton
          label={nextLabel}
          disabled={!ready}
          onClick={() => onHost({ action: 'next_reveal', step: steps.length })}
        />
      )}
    </div>
  )
}

/**
 * 指名の発表（全画面）。チーム色の光が放射し、顔写真と名前が叩きつけられるように出る。
 * 一斉公開のカードをめくったときと、4巡目以降のペアの発表で使う。
 */
function PlayerSpotlight({ draft, leader, players, heading, names, elapsed, duration }: {
  draft: DraftState
  leader: string
  players: string[]
  heading: string
  names: Map<string, string>
  elapsed: number
  duration: number
}) {
  const color = teamColor(draft, leader)
  const hit = elapsed >= 650
  const fadeOut = elapsed > duration - 350 ? Math.max(0, (duration - elapsed) / 350) : 1
  const size = players.length > 1 ? 150 : 210
  return (
    <div className="td-spot" style={{ opacity: fadeOut, ['--team' as string]: color }}>
      <div className="td-spot-rays" />
      {hit && <Confetti burstKey={`spot-${leader}-${players.join('-')}`} colors={[color, '#ffffff', '#fde047']} origin={0.45} />}
      <div className="td-spot-inner">
        <div className="td-spot-heading">{heading}</div>
        <div className="td-spot-team td-slide-in">
          <span className="td-team-dot" style={{ background: color }} />
          {names.get(leader)} チーム
        </div>
        <div className="td-spot-faces">
          {players.map((pid, k) => {
            const pos = positionOf(draft, pid)
            return (
              <div key={pid} className={`td-spot-face ${hit ? 'td-spot-hit' : 'td-spot-wait'}`} style={{ animationDelay: `${k * 120}ms` }}>
                <Avatar draft={draft} pid={pid} size={size} ring={color} />
                {players.length > 1 && pos && <div className="td-reveal-pos">{POSITION_LABEL[pos]}</div>}
                <div className="td-spot-name">{hit ? names.get(pid) : '・・・'}</div>
              </div>
            )
          })}
        </div>
        {hit && <div className="td-spot-banner">獲得！</div>}
      </div>
    </div>
  )
}

/** 重複した選手の抽選。競合したチームの間を光が回り、交渉権を得たチームで止まる */
function ContestLottery({ draft, contest, elapsed, names }: {
  draft: DraftState; contest: R1Event['contests'][number]; elapsed: number; names: Map<string, string>
}) {
  const n = contest.leaders.length
  const winIdx = contest.leaders.indexOf(contest.winner)
  const SPIN_FROM = R1_CONTEST_SPIN_FROM
  const SPIN_MS = R1_CONTEST_SPIN_MS
  const steps = 4 * n + winIdx
  const p = easeOutCubic(clamp01((elapsed - SPIN_FROM) / SPIN_MS))
  const settled = elapsed >= SPIN_FROM + SPIN_MS
  const lit = elapsed < SPIN_FROM ? -1 : Math.min(steps, Math.floor(p * steps)) % n
  const color = teamColor(draft, contest.winner)
  return (
    <div className="td-r1-contest td-pop-in">
      {settled && <Confetti burstKey={`contest-${contest.player}-${contest.winner}`} colors={[color, '#ffffff', '#fde047']} origin={0.5} />}
      <div className="td-r1-contest-title">重複！ <b>{names.get(contest.player)}</b> に {n}チームが競合</div>
      <div className="td-reveal-kicker" style={{ marginTop: 4 }}>
        {settled ? '交渉権確定' : elapsed >= 0 ? '抽選中…' : '進行役の合図で抽選します'}
      </div>
      <div className="td-r1-lots">
        {contest.leaders.map((l, i) => (
          <div
            key={l}
            className={`td-r1-lot ${lit === i ? 'td-r1-lot-on' : ''} ${settled && i === winIdx ? 'td-r1-lot-win' : ''} ${settled && i !== winIdx ? 'td-r1-lot-lose' : ''}`}
            style={{ ['--team' as string]: teamColor(draft, l) }}
          >
            {names.get(l)}
          </div>
        ))}
      </div>
      {settled && (
        <div className="td-r1-winner td-slam" style={{ ['--team' as string]: color }}>
          {names.get(contest.winner)} チームが交渉権獲得！
        </div>
      )}
    </div>
  )
}

/** ペア1組（前衛・後衛の印つき）。指名画面と一覧で使う */
function PairCard({ draft, pair, names, selected, onClick }: {
  draft: DraftState; pair: string[]; names: Map<string, string>; selected?: boolean; onClick?: () => void
}) {
  const body = pair.map(id => (
    <span key={id} className="td-pair-member">
      <PositionTag position={positionOf(draft, id)} />{names.get(id)}
    </span>
  ))
  return onClick ? (
    <button className={`td-pair-card td-pair-btn ${selected ? 'td-pick-selected' : ''}`} onClick={onClick}>{body}</button>
  ) : (
    <div className="td-pair-card">{body}</div>
  )
}

/**
 * 指名画面（全画面）。番のリーダーの端末、または進行役の代理指名で開く。
 * pairs があれば（4巡目以降）ペアを1組選ぶ。無ければ（同時指名の巡）1人を選ぶ。
 */
function PickScreen({ draft, names, leader, roundLabel, proxy, available, pairs, note, onClose, onPick }: {
  draft: DraftState
  names: Map<string, string>
  leader: string
  roundLabel: string
  proxy: boolean
  note?: string
  available: string[]
  pairs: string[][] | null
  onClose: () => void
  onPick: (player: string) => Promise<string | null>
}) {
  // 選んだ選手のID（ペアのときはペアの1人目）
  const [selected, setSelected] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const color = teamColor(draft, leader)
  const members = draft.picks.filter(p => p.leader === leader).map(p => names.get(p.player))
  const selectedPair = pairs?.find(p => p[0] === selected) ?? null

  const submit = async () => {
    if (!selected) return
    setSending(true)
    setError('')
    const err = await onPick(selected)
    setSending(false)
    if (err) setError(err)
  }

  return (
    <div className="td-pick-screen" style={{ ['--team' as string]: color }}>
      <div className="td-pick-screen-inner">
        <div className="td-pick-screen-head">
          <button className="td-btn td-btn-ghost" onClick={onClose} disabled={sending}>◀ 戻る</button>
          <div>
            <div className="td-pick-screen-round">{roundLabel}</div>
            <div className="td-pick-screen-team">
              {proxy ? `${names.get(leader)} さんの代わりに指名` : `${names.get(leader)} チーム`}
            </div>
          </div>
        </div>
        <div className="td-pick-screen-members">
          いまのメンバー: 👑 {names.get(leader)}{members.length > 0 && `、${members.join('、')}`}
        </div>
        {note && <div className="td-hint">{note}</div>}
        {pairs ? (
          <>
            <div className="td-pick-head">指名するペアをタップしてください（{pairs.length}組）</div>
            <div className="td-pair-list">
              {pairs.map(pair => (
                <PairCard
                  key={pair.join('-')}
                  draft={draft}
                  pair={pair}
                  names={names}
                  selected={selected === pair[0]}
                  onClick={() => { setSelected(pair[0]); setError('') }}
                />
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="td-pick-head">指名する選手をタップしてください（{available.length}人）</div>
            <div className="td-pick-grid">
              {available.map(id => (
                <button
                  key={id}
                  className={`td-pick-btn ${selected === id ? 'td-pick-selected' : ''}`}
                  onClick={() => { setSelected(id); setError('') }}
                >
                  {names.get(id)}<PositionTag position={positionOf(draft, id)} />
                </button>
              ))}
            </div>
          </>
        )}
        {selected && (
          <div className="td-pick-confirm">
            <span>
              {selectedPair
                ? <><b>{selectedPair.map(id => names.get(id)).join(' ・ ')}</b> {selectedPair.length > 1 ? 'のペア' : 'さん'}を指名しますか？</>
                : <><b>{names.get(selected)}</b> さんを指名しますか？</>}
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="td-btn td-btn-ghost" onClick={() => setSelected(null)} disabled={sending}>やめる</button>
              <button className="td-btn td-btn-primary" onClick={submit} disabled={sending}>
                {sending ? '送信中…' : '指名する'}
              </button>
            </div>
          </div>
        )}
        {error && <div className="td-error">{error}</div>}
      </div>
    </div>
  )
}

/**
 * ペア分けの演出（全員の画面に同時に出る）。カードのシャッフルのように、
 * 全員の札が中央の山に集まって左右に切り混ぜられ、そのあと2枚ずつペアの枠へ配られてめくれる。
 * 動きは時刻だけから決めるので、どの端末でも同じになる。
 */
function PairShuffle({ draft, now, names }: { draft: DraftState; now: number; names: Map<string, string> }) {
  const pairs = draft.pairs ?? []
  const e = now - (draft.pairing_at ?? now)
  const cards = pairs.flatMap((pair, j) => pair.map((pid, k) => ({ pid, j, k })))
  const N = cards.length

  // 並べ方: 上に山、下にペアの枠を並べる
  const CW = 108, CH = 62, GAP = 10
  const W = Math.min(typeof window !== 'undefined' ? window.innerWidth * 0.94 : 860, 860)
  const slotW = CW * 2 + 18
  const cols = Math.max(1, Math.floor((W + GAP) / (slotW + GAP)))
  const deckX = W / 2 - CW / 2
  const deckY = 10
  const slotTop = deckY + CH + 56
  const slotPos = (j: number) => {
    const row = Math.floor(j / cols)
    const inRow = Math.min(cols, pairs.length - row * cols)
    const left = (W - (inRow * slotW + (inRow - 1) * GAP)) / 2
    return { x: left + (j % cols) * (slotW + GAP), y: slotTop + row * (CH + 34) }
  }
  const H = slotTop + Math.ceil(pairs.length / cols) * (CH + 34)

  const DEAL_FROM = PAIR_SHUFFLE_MS
  const dealAt = (j: number, k: number) => DEAL_FROM + j * PAIR_SETTLE_STEP_MS + k * 160
  const FLY_MS = 420
  const doneCount = pairs.filter((_, j) => e >= dealAt(j, 1) + FLY_MS).length
  const all = pairs.length > 0 && doneCount === pairs.length
  const shuffling = e < DEAL_FROM

  // 札の位置: 集まる → 左右に切り混ぜる → ペアの枠へ飛ぶ
  const place = (c: { pid: string; j: number; k: number }, idx: number) => {
    const t0 = dealAt(c.j, c.k)
    if (e >= t0) {
      const p = easeOutCubic(clamp01((e - t0) / FLY_MS))
      const s = slotPos(c.j)
      const tx = s.x + 6 + c.k * (CW + 6)
      const ty = s.y + 0
      return { x: deckX + (tx - deckX) * p, y: deckY + (ty - deckY) * p, rot: (1 - p) * (idx % 2 ? 14 : -14), z: 100 + idx, face: p > 0.55 }
    }
    // 集まる（最初の0.4秒）
    const gather = easeOutCubic(clamp01(e / 400))
    const startX = deckX + ((idx % 7) - 3) * 70
    const startY = deckY + 40 + Math.floor(idx / 7) * 20
    // 切り混ぜ: 札を左右2つの山に分けては重ねる、を高速で繰り返す
    const phase = e / 260 + (idx * 2.399) % 6.28
    const side = idx % 2 === 0 ? -1 : 1
    const spread = shuffling ? Math.abs(Math.sin(phase)) * 120 : 0
    const lift = Math.sin(phase * 2) * 6
    const sx = deckX + side * spread
    const sy = deckY + lift - (idx % 5)
    const x = startX + (sx - startX) * gather
    const y = startY + (sy - startY) * gather
    // 重なり順も入れ替えて、混ざっているように見せる
    const z = Math.floor((Math.sin(phase + idx) + 1) * 40)
    return { x, y, rot: shuffling ? Math.sin(phase * 1.3) * 10 * side : 0, z, face: false }
  }

  return (
    <div className="td-reveal-overlay td-pairs-overlay" style={{ ['--team' as string]: '#a855f7' }}>
      {all && <Confetti burstKey={`pairs-${draft.pairing_at}`} colors={['#38bdf8', '#f472b6', '#fde047']} origin={0.4} />}
      <div className="td-reveal-inner td-pair-inner">
        <div className="td-reveal-header td-slide-down">🃏 ランダムペア</div>
        <div className="td-reveal-kicker">
          {shuffling ? 'シャッフル中…' : all ? 'ペアが決まりました！' : `ペアを配っています…（${doneCount} / ${pairs.length}）`}
        </div>
        <div className="td-deal" style={{ width: W, height: H }}>
          {pairs.map((pair, j) => {
            const s = slotPos(j)
            const filled = e >= dealAt(j, pair.length - 1) + FLY_MS
            return (
              <div
                key={`slot-${j}`}
                className={`td-deal-slot ${filled ? 'td-deal-slot-done' : ''}`}
                style={{ left: s.x, top: s.y - 4, width: slotW, height: CH + 8 }}
              />
            )
          })}
          {cards.map((c, idx) => {
            const pos = place(c, idx)
            return (
              <div
                key={c.pid}
                className={`td-deal-card ${pos.face ? 'td-deal-face' : 'td-deal-back'}`}
                style={{ width: CW, height: CH, zIndex: pos.z, transform: `translate(${pos.x}px, ${pos.y}px) rotate(${pos.rot}deg)` }}
              >
                {pos.face ? (
                  <>
                    <Avatar draft={draft} pid={c.pid} size={30} />
                    <span className="td-deal-name">
                      <PositionTag position={positionOf(draft, c.pid)} />
                      {names.get(c.pid)}
                    </span>
                  </>
                ) : (
                  <span className="td-deal-back-mark">🎾</span>
                )}
              </div>
            )
          })}
        </div>
        {N === 0 && <div className="td-hint">ペアにする人がいません</div>}
      </div>
    </div>
  )
}

/** 4巡目以降の指名の発表（全員の画面に同時に出る）。ペアなら2人を並べて出す */
function PickReveal({ draft, picks, now, names }: {
  draft: DraftState; picks: DraftPick[]; now: number; names: Map<string, string>
}) {
  const pick = picks[0]
  const inRound = pick.turn !== undefined ? (pick.turn % draft.team_count) + 1 : null
  return (
    <div className="td-reveal-overlay" style={{ ['--team' as string]: teamColor(draft, pick.leader) }}>
      <PlayerSpotlight
        draft={draft}
        leader={pick.leader}
        players={picks.map(p => p.player)}
        heading={`第${pick.round}巡${inRound !== null ? `　第${inRound}指名` : ''}${picks.length > 1 ? '　指名ペア' : ''}`}
        names={names}
        elapsed={now - pick.at}
        duration={PICK_REVEAL_MS}
      />
    </div>
  )
}

/** チームごとの指名状況。空いている枠は点線で出す */
export function TeamBoard({ draft, picks, names, activeLeader }: {
  draft: DraftState; picks: DraftPick[]; names: Map<string, string>; activeLeader: string | null
}) {
  const slotsOf = slotCounts(draft)
  const lossesOf = lossCounts(draft)
  return (
    <div className="td-team-grid">
      {draft.order.map((lid, j) => {
        const color = teamColor(draft, lid)
        const members = picks.filter(p => p.leader === lid)
        const slots = slotsOf.get(lid) ?? 0
        return (
          <div
            key={lid}
            className={`td-team-card ${activeLeader === lid ? 'td-team-active' : ''}`}
            style={{ ['--team' as string]: color }}
          >
            <div className="td-team-head">
              <span className="td-team-order">{j + 1}</span>
              <span className="td-team-leader">👑 {names.get(lid)}</span>
              {(lossesOf.get(lid) ?? 0) > 0 && <span className="td-team-loss">外れ{lossesOf.get(lid)}</span>}
            </div>
            <ul className="td-team-members">
              {Array.from({ length: Math.max(slots, members.length) }).map((_, k) => {
                const m = members[k]
                return m ? (
                  <li key={m.player} className="td-member td-flip-in">
                    <span className="td-member-round">{m.round}巡</span>{names.get(m.player)}
                    <PositionTag position={positionOf(draft, m.player)} />
                  </li>
                ) : (
                  <li key={`empty-${k}`} className="td-member td-member-empty">
                    <span className="td-member-round">{k < simRounds(draft) ? `${k + 1}巡` : ''}</span>
                    {activeLeader === lid && k === members.length ? <Spinner size={14} color={color} /> : '—'}
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })}
    </div>
  )
}
