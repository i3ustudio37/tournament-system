import styles from './MatchBox.module.css';

export function MatchBox({ matchNo, teams, className, ...rest }) {
  return (
    <div {...rest} className={[styles.match, className].filter(Boolean).join(' ')}>
      <div className={styles.matchNo}>{matchNo != null && `#${matchNo}`}</div>
      <div className={styles.box}>
        {teams.map((team, index) => (
          <div key={index} className={styles.row} data-winner={team?.winner || undefined}>
            <span className={styles.seed}>{team?.seed}</span>
            <span className={styles.name}>{team?.name}</span>
            <span className={styles.score}>{team?.score}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
