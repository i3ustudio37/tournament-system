import { StatusBadge } from '@/components/StatusBadge';
import { MatchCard } from '@/components/MatchCard';
import type { SwissRound } from './model';
import styles from './bracket.module.css';

export function SwissRounds({ rounds, viewer = false }: { rounds: readonly SwissRound[]; viewer?: boolean }) {
  return (
    <div className={`${styles.swissRounds} ${viewer ? styles.viewerRounds : ''}`}>
      {rounds.map((round) => (
        <section key={round.roundNo} className={`bracket-block ${styles.swissRound}`}>
          <div className={styles.roundHeader}>
            <h4 className={styles.roundLabel}>第 {round.roundNo} 輪</h4>
            {round.pending && <StatusBadge status="undrawn" />}
          </div>
          {round.pending ? <p className={styles.pendingRound}>等待前一輪結果後配對。這一輪尚未抽籤。</p> : (
            <div className={styles.matchGrid}>
              {round.pairings.map((pairing) => (
                <div key={pairing.id}>
                  {pairing.matchNo === null ? <article className={styles.pendingRound}><StatusBadge status={pairing.status ?? 'bye'} /><p>{pairing.teamA} · {pairing.result}</p></article> : <MatchCard no={pairing.matchNo} status={pairing.status ?? (pairing.walkover ? 'bye' : 'sched')}
                    time={pairing.time} court={pairing.court} note={pairing.label} actualClock={pairing.actualClock} timing={pairing.timing} overdueWindow={pairing.overdueWindow}
                    teams={[
                      { name: pairing.teamA, score: pairing.scoreA, winner: pairing.wonA, pending: pairing.status === 'wait' },
                      { name: pairing.teamB, score: pairing.scoreB, winner: pairing.wonB, pending: pairing.status === 'wait' },
                    ]} />}
                  {pairing.walkover && <p className={styles.bodyCopy}>{pairing.result}</p>}
                </div>
              ))}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
