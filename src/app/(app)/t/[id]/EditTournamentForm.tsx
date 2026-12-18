'use client';

/**
 * Edit the tournament's name, venue and units (賽事單位, #13).
 *
 * A Client Component only because it needs `useActionState` for the pending,
 * error and saved states. The values it shows come from the server render;
 * nothing here fetches.
 *
 * The form is keyed on the last successful save, so it remounts with whatever
 * the server most recently returned rather than fighting React over values it
 * does not own. Name and venue are uncontrolled; the unit lists keep their own
 * rows (see `TournamentUnitsFields`).
 */

import { useActionState } from 'react';
import { Button, Field, Icon, Input } from '@/ds';
import { Callout } from '@/components/Callout';

import type { TournamentUnits } from '@/lib/tournaments/units';
import { NAME_MAX_LENGTH, VENUE_MAX_LENGTH } from '@/lib/tournaments/validate';

import { updateTournament } from './actions';
import type { FormState } from './actions';
import { TournamentUnitsFields } from './TournamentUnitsFields';
import feedback from '../../feedback.module.css';
import styles from './ResourceLayout.module.css';

const INITIAL_STATE: FormState = { error: null, savedAt: null };

export function EditTournamentForm({
  id,
  name,
  venue,
  units,
}: {
  id: string;
  name: string;
  venue: string | null;
  units: TournamentUnits;
}) {
  const [state, formAction, pending] = useActionState(updateTournament, INITIAL_STATE);
  const failed = state.error !== null;

  return (
    <form
      key={state.savedAt ?? 0}
      action={formAction}
      className={styles.basicForm}
    >
      <input type="hidden" name="id" value={id} />

      <div className={styles.basicFields}>
        <Field label="賽事名稱" htmlFor="name" required hint={`必填 · 最多 ${NAME_MAX_LENGTH} 字`}>
          <Input
            id="name"
            name="name"
            defaultValue={name}
            maxLength={NAME_MAX_LENGTH}
            required
            invalid={failed}
            aria-invalid={failed}
          />
        </Field>

        <Field label="地點" htmlFor="venue" hint={`選填 · 最多 ${VENUE_MAX_LENGTH} 字 · 留空表示尚未決定`}>
          <Input
            id="venue"
            name="venue"
            defaultValue={venue ?? ''}
            maxLength={VENUE_MAX_LENGTH}
            placeholder="星灣綜合體育場"
          />
        </Field>
      </div>

      <TournamentUnitsFields units={units} />

      {state.error && <Callout tone="danger" title="基本資料未儲存" body={state.error} />}

      <div className={styles.formActions}>
        <Button type="submit" variant="primary" iconLeft="save" loading={pending}>
          {pending ? '儲存中' : '儲存修改'}
        </Button>

        {/*
          Announced as well as shown. The submit button keeps focus after the
          action resolves, so without this a screen-reader user is told nothing
          about whether the save happened.
        */}
        <span
          role="status"
          aria-live="polite"
          style={{
            font: 'var(--fw-regular) var(--fs-sm)/var(--lh-normal) var(--font-sans)',
            color: 'var(--text-muted)',
          }}
        >
          {state.savedAt !== null && <span className={`${styles.formSaved} ${feedback.saved}`}><Icon name="check" size={16} /> 已儲存</span>}
        </span>
      </div>
    </form>
  );
}
