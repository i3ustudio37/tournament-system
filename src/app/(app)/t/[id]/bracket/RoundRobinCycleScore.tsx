import type { CrossOutcome } from './model';
import styles from './round-robin-cycles.module.css';

export function RoundRobinCycleScore({ live, score, outcome }: {
  live?: boolean;
  score?: string | null;
  outcome?: CrossOutcome | null;
}) {
  if (live) return <span className={styles.line} data-cycle-live>進行中</span>;
  const scores = score?.split(' : ');
  return <span className={styles.line}>{scores?.length === 2
    ? <>{outcome === 'win' ? <b data-cycle-win>{scores[0]}</b> : scores[0]}
      :{outcome === 'loss' ? <b>{scores[1]}</b> : scores[1]}</>
    : '—'}</span>;
}

export function cycleLabel(cycle: number) {
  return `第 ${cycle} 循環`;
}
