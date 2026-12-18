'use client';

/**
 * 頒獎名額（選填）: X in 「取 X 名頒獎，其餘名次僅供參考」 (M17), on the last
 * stage's card next to 最終名次. A form of its own with its own 儲存 button:
 * it never goes through the stage plan's apply flow and works after publishing
 * and during play. Empty = clear. The competition rules' 獎勵規則 is shown for
 * reference only; it is never copied into X, and X above the team count is
 * only a soft hint (plan §6 Q2).
 */

import { useActionState, useState } from 'react';

import { Button, Field, Input } from '@/ds';
import {
  awardPlacesExceedTeams,
  awardRuleReference,
  parseAwardPlacesInput,
} from '@/lib/divisions/award-places';
import type { AwardRule } from '@/lib/rules/awards';

import { saveDivisionAwardPlaces, type AwardPlacesState } from './award-actions';
import styles from './AwardPlacesField.module.css';

const INITIAL: AwardPlacesState = { error: null, saved: null };

export function AwardPlacesField({
  tournamentId,
  divisionId,
  initialValue,
  teamCount,
  awardRule,
}: {
  tournamentId: string;
  divisionId: string;
  /** The saved X, `null` when not set. */
  initialValue: number | null;
  /** The division's current team count (soft hint and the rules reference). */
  teamCount: number;
  /** The tournament rules' 獎勵規則, `null` when the rules have none. */
  awardRule: AwardRule | null;
}) {
  const [state, action, pending] = useActionState(saveDivisionAwardPlaces, INITIAL);
  const [text, setText] = useState(initialValue === null ? '' : String(initialValue));

  const parsed = parseAwardPlacesInput(text);
  const typed = parsed.ok ? parsed.value : null;
  const reference = awardRuleReference(awardRule, teamCount, typed);
  const exceeds = awardPlacesExceedTeams(typed, teamCount);
  const hint = '留空＝不顯示「取 X 名頒獎」。可隨時修改，不影響比分與名次。';

  return (
    <form action={action} className={styles.root} aria-label="頒獎名額">
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="divisionId" value={divisionId} />
      <Field
        label="頒獎名額（選填）"
        htmlFor={`award-places-${divisionId}`}
        hint={parsed.ok ? hint : undefined}
        error={parsed.ok ? undefined : parsed.error}
      >
        <div className={styles.row}>
          <Input
            id={`award-places-${divisionId}`}
            name="awardPlaces"
            type="number"
            inputMode="numeric"
            min={1}
            max={512}
            step={1}
            size="sm"
            value={text}
            invalid={!parsed.ok}
            onChange={(event) => setText(event.target.value)}
          />
          <Button type="submit" variant="secondary" size="sm" disabled={pending || !parsed.ok}>
            {pending ? '儲存中…' : '儲存'}
          </Button>
        </div>
      </Field>
      {exceeds && <p className={styles.soft}>超過本組隊數（目前 {teamCount} 隊），仍可儲存。</p>}
      {reference !== null && (
        <p className={styles.note}>
          {reference.text}
          {reference.differs && <strong className={styles.differs}>（與規程不同）</strong>}
        </p>
      )}
      {state.error !== null && <p className={styles.error} role="alert">{state.error}</p>}
      {state.error === null && state.saved !== null && (
        <p className={styles.saved} role="status">
          {state.saved.value === null ? '已清除頒獎名額。' : `已儲存：取 ${state.saved.value} 名頒獎。`}
        </p>
      )}
    </form>
  );
}
