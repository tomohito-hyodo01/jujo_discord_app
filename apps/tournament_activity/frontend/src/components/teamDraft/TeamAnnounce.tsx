import { useMemo } from 'react'
import { ANNOUNCE_STEP_MS, type DraftState, announceStartsAt, nameMap, teamColor, teamsOf } from '../../utils/teamDraft'
import { Confetti } from './effects'

const INTRO_MS = 1800

/**
 * チーム発表。タイトルのあと、指名順に1チームずつカードが開き、最後に紙吹雪を降らせる。
 */
export default function TeamAnnounce({ draft, now }: { draft: DraftState; now: number }) {
  const names = useMemo(() => nameMap(draft), [draft])
  const teams = teamsOf(draft)
  const e = now - announceStartsAt(draft)
  const shown = e < INTRO_MS ? 0 : Math.min(teams.length, Math.floor((e - INTRO_MS) / ANNOUNCE_STEP_MS) + 1)
  const allShown = shown >= teams.length
  const rainUntil = INTRO_MS + teams.length * ANNOUNCE_STEP_MS + 9000

  return (
    <div className="td-stage">
      <Confetti burstKey={shown > 0 ? `team-${shown}` : null} rain={allShown && e < rainUntil} origin={0.3} />
      <div className="td-announce-title td-slam">
        <span className="td-badge">TEAMS</span>
        <h2>チーム発表</h2>
        <p>{draft.title}</p>
      </div>

      <div className="td-announce-grid">
        {teams.map((t, j) => {
          if (j >= shown) return <div key={t.leader} className="td-announce-card td-announce-hidden">？</div>
          const color = teamColor(draft, t.leader)
          return (
            <div key={t.leader} className="td-announce-card td-card-open" style={{ ['--team' as string]: color }}>
              <div className="td-announce-head">
                <div className="td-announce-team">TEAM {j + 1}</div>
                <div className="td-announce-leader">👑 {names.get(t.leader)}</div>
              </div>
              <ul className="td-announce-members">
                {t.members.map((m, k) => (
                  <li key={m} style={{ animationDelay: `${300 + k * 160}ms` }} className="td-member-pop">
                    {names.get(m)}
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </div>
    </div>
  )
}
