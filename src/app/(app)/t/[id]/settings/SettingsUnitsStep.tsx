'use client';

import { useState } from 'react';
import { Callout, Badge, Card, Icon } from '@/ds';
import { TournamentUnitsFields } from '../TournamentUnitsFields';
import { UNIT_CATEGORIES, type TournamentUnits } from '@/lib/tournaments/units';
import { isUnitsComplete } from '@/lib/settings-steps';
import { unitFieldName, validateTournamentUnitsForm } from '@/lib/tournaments/validate';
import { updateTournamentUnits, type FormState } from '../actions';
import type { AutosavePhase } from './SettingsBasicStep';
import { useSettingsAutosave } from './useSettingsAutosave';
import styles from './SettingsWorkspace.module.css';

const INITIAL_ACTION: FormState = { error: null, savedAt: null };

function unitEntries(units: TournamentUnits): [string, string][] {
  return UNIT_CATEGORIES.flatMap((category) =>
    (units[category] ?? []).map((value): [string, string] => [unitFieldName(category), value]),
  );
}

function sameUnits(a: TournamentUnits, b: TournamentUnits): boolean {
  const first = validateTournamentUnitsForm(unitEntries(a));
  const second = validateTournamentUnitsForm(unitEntries(b));
  return JSON.stringify(unitEntries(first.ok ? first.value : a))
    === JSON.stringify(unitEntries(second.ok ? second.value : b));
}

export function SettingsUnitsStep({
  tournamentId,
  units,
  onStatusChange,
  onLiveUnitsChange,
}: {
  tournamentId: string;
  units: TournamentUnits;
  onStatusChange?: (phase: AutosavePhase) => void;
  onLiveUnitsChange?: (units: TournamentUnits) => void;
}) {
  const [liveUnits, setLiveUnits] = useState(units);
  const state = useSettingsAutosave('form', units, 0, async (value, token) => {
    const formData = new FormData();
    formData.set('id', tournamentId);
    for (const [key, name] of unitEntries(value)) formData.append(key, name);
    const validated = validateTournamentUnitsForm(formData);
    if (!validated.ok) return { ok: false, error: validated.error };

    try {
      const result = await updateTournamentUnits(INITIAL_ACTION, formData);
      if (result.error) return { ok: false, error: result.error };
      setLiveUnits(validated.value);
      onLiveUnitsChange?.(validated.value);
      return { ok: true, token, value: validated.value };
    } catch {
      return { ok: false, error: '無法儲存，請稍後再試。' };
    }
  }, sameUnits);
  const [initialFields] = useState(() => state.value);

  const capture = (form: HTMLFormElement) => {
    const data = new FormData(form);
    const values: TournamentUnits = {};
    for (const category of UNIT_CATEGORIES) {
      values[category] = data.getAll(unitFieldName(category)).map(String);
    }
    state.editor.edit(values);
    onStatusChange?.(state.editor.getSnapshot().phase);
  };

  const flushSave = () => {
    if (!state.canWrite()) return;
    const saving = state.flush();
    onStatusChange?.(state.editor.getSnapshot().phase);
    void saving.then(() => onStatusChange?.(state.editor.getSnapshot().phase));
  };

  const done = isUnitsComplete(liveUnits);

  return (
    <div className={styles.content}>
      <div className={styles.pageHeader}>
        <h2>賽事單位</h2>
        <Badge tone={done ? 'success' : 'neutral'} variant="soft" size="md">
          {done && <Icon name="check" size={14} />}
          <span>{done ? '完成' : '選填'}</span>
        </Badge>
        <span className={styles.spacer} />
      </div>

      <Card className={styles.card} padding="0">
        <form
          className={`${styles.cardBody} ${styles.formGrid}`}
          onSubmit={(event) => {
            event.preventDefault();
            capture(event.currentTarget);
            flushSave();
          }}
          onChange={(event) => capture(event.currentTarget)}
          onBlur={(event) => {
            const target = event.target;
            if (target instanceof HTMLInputElement) {
              flushSave();
            }
          }}
          onClick={(event) => {
            const button = event.target instanceof Element ? event.target.closest('button') : null;
            if (!button?.getAttribute('aria-label')?.startsWith('移除')) return;
            const form = event.currentTarget;
            queueMicrotask(() => {
              if (!state.canWrite()) return;
              capture(form);
              flushSave();
            });
          }}
        >
          <TournamentUnitsFields units={initialFields} compact />
          {state.error && <Callout tone="danger" role="alert" title="賽事單位未儲存" body={state.error} />}
        </form>
      </Card>
    </div>
  );
}
