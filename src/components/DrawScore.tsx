import styles from './DrawScore.module.css';

/** 非和局維持原本字串；和局兩端比分及中間「和」皆為淺灰底白字。 */
export function DrawScore({ score, draw }: { score: string; draw: boolean }) {
  if (!draw) return score;
  const [a, b] = score.split(/\s*:\s*/);
  return <span className={styles.score} data-draw-score><span>{a}</span><span>和</span><span>{b}</span></span>;
}
