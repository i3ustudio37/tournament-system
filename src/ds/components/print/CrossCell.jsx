import styles from './CrossCell.module.css';

export function CrossCell({ diagonal = false, matches = [], className, ...rest }) {
  return (
    <td {...rest} className={[styles.cell, diagonal && styles.diagonal, className].filter(Boolean).join(' ')}>
      {!diagonal && matches.map(({ matchNo, scoreA, scoreB, winner }, index) => (
        <div className={styles.match} key={index}>
          <span className={styles.matchNo}>{matchNo != null && `#${matchNo}`}</span>
          {scoreA != null && scoreB != null && (
            <span className={styles.score}>
              <span data-winner={winner === 'A' || undefined}>{scoreA}</span>
              {' : '}
              <span data-winner={winner === 'B' || undefined}>{scoreB}</span>
            </span>
          )}
        </div>
      ))}
    </td>
  );
}
