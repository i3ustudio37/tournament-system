import { LEGACY_TIEBREAK_RULE, NEW_SWISS_TIEBREAK_RULE, parseSwissRule, templateOf, usesOpponents, type TiebreakRule } from '@/lib/engine';
import { swissByeWords, tiebreakNote } from '@/lib/stages/ranking-text';
import { swissRankSummary } from '@participant/model/rankColumns';
import { LEGACY_SWISS_RANK_CRITERIA } from '@participant/model/view';
import styles from './SwissRankingFields.module.css';

export function SwissRankingFields({ value, error }: {
  value?: TiebreakRule;
  error?: string;
}) {
  const effective = value ?? LEGACY_TIEBREAK_RULE;
  const rule = parseSwissRule(effective);
  const { order } = swissRankSummary(rule?.criteria ?? LEGACY_SWISS_RANK_CRITERIA);
  const label = effective === NEW_SWISS_TIEBREAK_RULE ? '世錦賽比序'
    : !rule ? '分差制（舊規則）'
    : rule.version !== 2 && templateOf(effective) === 'two-level' ? '雙層對手勝場'
    : null;

  return (
    <fieldset className={styles.swissFieldset}>
      <legend>瑞士制排名（勝場相同時依序比較）</legend>
      {label && <strong>{label}</strong>}
      <p>{order.join(' → ')}</p>
      {rule && usesOpponents(rule) && <small>{swissByeWords(rule)}。</small>}
      <small>{tiebreakNote(effective)}</small>
      {error && <p className={styles.fieldError} role="alert">{error}</p>}
    </fieldset>
  );
}
