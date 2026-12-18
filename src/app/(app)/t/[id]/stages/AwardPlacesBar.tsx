'use client';

import { useActionState, useState } from 'react';
import { Button, Input } from '@/ds';
import {
  awardPlacesExceedTeams,
  parseAwardPlacesInput,
} from '@/lib/divisions/award-places';
import { saveDivisionAwardPlaces, type AwardPlacesState } from './award-actions';
import styles from './StagePlanEditor.module.css';

const INITIAL: AwardPlacesState = { error: null, saved: null };

/**
 * Compact single-row award places card (§6, boards 525–528, 530).
 * Keeps the exact saveDivisionAwardPlaces action and validation without extra description copy.
 */
export function AwardPlacesBar({
  tournamentId,
  divisionId,
  initialValue,
  teamCount,
  previewOnly = false,
}: {
  tournamentId: string;
  divisionId: string;
  initialValue: number | null;
  teamCount: number;
  previewOnly?: boolean;
}) {
  const [state, action, pending] = useActionState(saveDivisionAwardPlaces, INITIAL);
  const [text, setText] = useState(initialValue === null ? '' : String(initialValue));
  const [previewSaved, setPreviewSaved] = useState<string | null>(null);

  const parsed = parseAwardPlacesInput(text);
  const typed = parsed.ok ? parsed.value : null;
  const exceeds = awardPlacesExceedTeams(typed, teamCount);
  const inputId = `award-places-${divisionId}`;

  return (
    <form
      action={previewOnly ? undefined : action}
      onSubmit={previewOnly ? (event) => {
        event.preventDefault();
        if (!parsed.ok) return;
        setPreviewSaved(parsed.value === null ? '已清除頒獎名額。' : `已儲存：取 ${parsed.value} 名頒獎。`);
      } : undefined}
      className={styles.awdForm}
      aria-label="頒獎名額"
    >
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="divisionId" value={divisionId} />
      <div className={styles.awd}>
        <label htmlFor={inputId} className={styles.awdLabel}>頒獎名額（選填）</label>
        <div className={`${styles.unitInputWrap} ${styles.narrowInputWrap}`}>
          <Input
            id={inputId}
            name="awardPlaces"
            type="number"
            inputMode="numeric"
            min={1}
            max={512}
            step={1}
            size="md"
            value={text}
            invalid={!parsed.ok}
            onChange={(event) => {
              setText(event.target.value);
              if (previewSaved !== null) setPreviewSaved(null);
            }}
          />
          <span className={styles.unitSuffix}>名</span>
        </div>
        <Button type="submit" variant="secondary" size="sm" disabled={pending || !parsed.ok}>
          {pending ? '儲存中…' : '儲存'}
        </Button>
      </div>
      {!parsed.ok && (
        <p className={styles.awdFeedbackError} role="alert">{parsed.error}</p>
      )}
      {parsed.ok && exceeds && (
        <p className={styles.awdFeedbackWarn}>超過本組隊數（目前 {teamCount} 隊），仍可儲存。</p>
      )}
      {state.error !== null && (
        <p className={styles.awdFeedbackError} role="alert">{state.error}</p>
      )}
      {previewOnly && previewSaved !== null && (
        <p className={styles.awdFeedbackSaved} role="status">{previewSaved}</p>
      )}
      {!previewOnly && state.error === null && state.saved !== null && (
        <p className={styles.awdFeedbackSaved} role="status">
          {state.saved.value === null ? '已清除頒獎名額。' : `已儲存：取 ${state.saved.value} 名頒獎。`}
        </p>
      )}
    </form>
  );
}
