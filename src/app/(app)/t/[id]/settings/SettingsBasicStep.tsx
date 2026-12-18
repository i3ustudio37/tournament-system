'use client';

import { Callout, Badge, Card, Field, Icon, Input } from '@/ds';
import { useSettingsAutosave } from './useSettingsAutosave';
import {
  NAME_MAX_LENGTH,
  VENUE_MAX_LENGTH,
  validateTournamentInput,
} from '@/lib/tournaments/validate';
import { updateTournamentBasic, type FormState } from '../actions';
import styles from './SettingsWorkspace.module.css';

export type AutosavePhase = 'idle' | 'draft' | 'saving' | 'saved' | 'error';

export function extractClearedMatchesNotice(notice: string | null | undefined): string | null {
  if (!notice) return null;
  const match = /已清除\s+(\d+)\s+場/.exec(notice);
  if (!match) return null;
  return `已清除 ${match[1]} 場尚未開始的賽程`;
}

const INITIAL_ACTION: FormState = { error: null, savedAt: null };

interface BasicValues {
  name: string;
  venue: string;
}

function sameBasic(a: BasicValues, b: BasicValues): boolean {
  return a.name === b.name && a.venue === b.venue;
}

export function SettingsBasicStep({
  tournamentId,
  initialName,
  initialVenue,
  onStatusChange,
  onLiveNameChange,
}: {
  tournamentId: string;
  initialName: string;
  initialVenue: string | null;
  onStatusChange?: (phase: AutosavePhase) => void;
  onLiveNameChange?: (name: string) => void;
}) {
  const serverValues: BasicValues = { name: initialName, venue: initialVenue ?? '' };

  const state = useSettingsAutosave<BasicValues, number>(
    'form',
    serverValues,
    0,
    async (value, currentToken) => {
      const validated = validateTournamentInput({ name: value.name, venue: value.venue });
      if (!validated.ok) {
        return { ok: false, error: validated.error };
      }

      const data = new FormData();
      data.set('id', tournamentId);
      data.set('name', value.name);
      data.set('venue', value.venue);
      const result = await updateTournamentBasic(INITIAL_ACTION, data);
      if (result.error) {
        return { ok: false, error: result.error };
      }

      const nextToken = result.savedAt ?? currentToken + 1;
      onLiveNameChange?.(validated.value.name);
      return {
        ok: true,
        token: nextToken,
        value: { name: validated.value.name, venue: validated.value.venue ?? '' },
      };
    },
    sameBasic,
  );

  const reportPhase = (phase: AutosavePhase) => onStatusChange?.(phase);
  const done = state.value.name.trim().length > 0;
  const nameInvalid = state.phase === 'error' && state.value.name.trim().length === 0;

  return (
    <div className={styles.content}>
      <div className={styles.pageHeader}>
        <h2>基本資料</h2>
        <span className={styles.spacer} />
        <Badge tone={done ? 'success' : 'neutral'} variant="soft" size="md">
          {done && <Icon name="check" size={14} />}
          <span>{done ? '完成' : '未完成'}</span>
        </Badge>
      </div>

      <Card className={styles.card} padding="0">
        <form
          className={`${styles.cardBody} ${styles.formGrid}`}
          onSubmit={(event) => {
            event.preventDefault();
            reportPhase('saving');
            void state.flush().then(() => {
              reportPhase(state.editor.getSnapshot().phase);
            });
          }}
        >
          <div className={styles.twoColFields}>
            <Field
              label="賽事名稱"
              htmlFor="settings-basic-name"
              required
            >
              <Input
                id="settings-basic-name"
                name="name"
                value={state.value.name}
                maxLength={NAME_MAX_LENGTH}
                invalid={nameInvalid}
                aria-invalid={nameInvalid}
                onChange={(event) => {
                  const nextName = event.target.value;
                  state.editor.edit({ ...state.value, name: nextName });
                  reportPhase('draft');
                  onLiveNameChange?.(nextName);
                }}
                onBlur={() => {
                  if (!state.editor.getSnapshot().dirty) return;
                  reportPhase('saving');
                  void state.flush().then(() => {
                    reportPhase(state.editor.getSnapshot().phase);
                  });
                }}
              />
            </Field>

            <Field
              label="地點"
              htmlFor="settings-basic-venue"
            >
              <Input
                id="settings-basic-venue"
                name="venue"
                value={state.value.venue}
                maxLength={VENUE_MAX_LENGTH}
                placeholder="星灣綜合體育場"
                onChange={(event) => {
                  state.editor.edit({ ...state.value, venue: event.target.value });
                  reportPhase('draft');
                }}
                onBlur={() => {
                  if (!state.editor.getSnapshot().dirty) return;
                  reportPhase('saving');
                  void state.flush().then(() => {
                    reportPhase(state.editor.getSnapshot().phase);
                  });
                }}
              />
            </Field>
          </div>

          {state.phase === 'error' && state.error && (
            <Callout tone="danger" role="alert" title="基本資料未儲存" body={state.error} />
          )}
        </form>
      </Card>
    </div>
  );
}
