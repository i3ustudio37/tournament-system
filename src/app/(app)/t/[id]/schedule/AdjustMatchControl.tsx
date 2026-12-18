'use client';

/**
 * Move one match to another court and time.
 *
 * A warning keeps the proposed placement in view until it is acknowledged.
 */

import { highlightSavedRow } from '../../../row-success';
import { useActionState, useRef, useState, type MouseEventHandler } from 'react';
import { Button, Callout, Checkbox, Field, Input, Select } from '@/ds';
import confirmStyles from '@/components/ConfirmDialog.module.css';
import { ProductDialog as Dialog } from '@/components/ProductDialog';

import { ClockInput } from '@/components/ClockInput';
import styles from './schedule.module.css';
import { adjustMatch, type AdjustState } from './actions';

const INITIAL: AdjustState = {
  error: null,
  conflicts: [],
  savedAt: null,
  pendingPlacement: null,
};

export function AdjustMatchButton({ matchLabel, onClick, coverClassName }: {
  matchLabel: string;
  onClick: MouseEventHandler<HTMLButtonElement>;
  coverClassName?: string;
}) {
  return <Button type="button" iconLeft={coverClassName ? undefined : 'clock'}
    variant={coverClassName ? 'ghost' : 'secondary'} size="sm" className={coverClassName ?? 'no-print'}
    aria-label={`調整「${matchLabel}」的場地與時間`} aria-haspopup="dialog" onClick={onClick}>
    {coverClassName ? null : '場地時間'}
  </Button>;
}

export function AdjustMatchControl({
  tournamentId,
  matchId,
  matchLabel,
  courts,
  courtNo,
  /** `HH:MM`, for the time input. */
  startTime,
  scheduledAt,
  /** False when the stage's clock is only a planning estimate. */
  exactTime,
  action: submit = adjustMatch,
  onClose,
}: {
  tournamentId: string;
  matchId: string;
  matchLabel: string;
  courts: readonly { courtNo: number; name: string | null }[];
  courtNo: number;
  startTime: string;
  scheduledAt?: string | null;
  exactTime: boolean;
  action?: typeof adjustMatch;
  /** Mount the dialog directly when the caller owns the trigger. */
  onClose?: () => void;
}) {
  /*
   * What `savedAt` was when the dialog was opened, or `undefined` for closed.
   * The open state tracks whether a save has landed since opening, so a failure stays
   * visible and the control does not latch shut after the first success.
   */
  const trigger = useRef<HTMLButtonElement>(null);
  const [openedAt, setOpenedAt] = useState<number | null | undefined>(undefined);
  const [state, action, pending] = useActionState<AdjustState, FormData>(async (previous, form) => {
    const result = await submit(previous, form);
    if (result.savedAt !== null && result.error === null) {
      if (onClose) onClose();
      else highlightSavedRow(trigger.current);
    }
    return result;
  }, INITIAL);

  /*
   * Controlled, deliberately. React re-applies a `<select>`'s `defaultValue` on
   * every commit, so an uncontrolled court would snap back to where the match
   * already is the moment the server answers with a conflict — and 仍要儲存
   * would then save the placement the director was trying to change. The time
   * input is held for symmetry, so both fields survive the round trip.
   */
  const [original, setOriginal] = useState({ courtNo, scheduledAt });
  const [court, setCourt] = useState(String(courtNo));
  const [start, setStart] = useState(startTime);
  const [checkedWarning, setCheckedWarning] = useState<string>();

  const open = onClose ? state.savedAt === null : openedAt !== undefined && (state.savedAt === null || state.savedAt === openedAt);
  const close = () => { setCheckedWarning(undefined); setOpenedAt(undefined); onClose?.(); };
  const needsConfirmation =
    state.status === 'needs_confirmation' && state.warningKey !== undefined && state.pendingPlacement !== null;
  const displayedCourt = state.pendingPlacement?.courtNo ?? court;
  const displayedStart = state.pendingPlacement?.startTime ?? start;
  const pendingPlacement = state.pendingPlacement;
  const pendingCourtLabel =
    pendingPlacement === null
      ? null
      : (() => {
          const selected = courts.find((entry) => String(entry.courtNo) === pendingPlacement.courtNo);
          const selectedName = selected?.name?.trim() ?? '';

          return selectedName.length === 0
            ? `場地 ${pendingPlacement.courtNo}`
            : `場地 ${pendingPlacement.courtNo} · ${selectedName}`;
        })();

  return (
    <>
      {!onClose && <AdjustMatchButton matchLabel={matchLabel}
        onClick={(event) => { trigger.current = event.currentTarget; setOriginal({ courtNo, scheduledAt }); setOpenedAt(state.savedAt); }}
      />}

      {/* The form wraps the dialog so the footer buttons are real submits. */}
      <form action={action} key={`adjust-${state.savedAt ?? 0}`} onSubmit={(event) => {
        if (needsConfirmation && checkedWarning !== state.warningKey) event.preventDefault();
        setCheckedWarning(undefined);
      }}>
        <input type="hidden" name="tournamentId" value={tournamentId} />
        <input type="hidden" name="matchId" value={matchId} />
        <input type="hidden" name="expectedCourtNo" value={original.courtNo} />
        <input type="hidden" name="expectedScheduledAt" value={original.scheduledAt ?? ''} />
        {needsConfirmation && <input type="hidden" name="warningKey" value={state.warningKey} />}

        <Dialog
          open={open}
          pending={pending}
          onClose={pending ? undefined : close}
          surfaceInset="well"
          title="調整場地與時間"
          footer={
            <>
              <Button variant="ghost" onClick={close} disabled={pending}>
                取消
              </Button>
              {needsConfirmation ? (
                <Button type="submit" name="confirm" value="1" variant="primary" loading={pending} disabled={checkedWarning !== state.warningKey}>
                  仍要儲存
                </Button>
              ) : (
                <Button type="submit" variant="primary" loading={pending}>
                  儲存
                </Button>
              )}
            </>
          }
        >
          <div className={styles.adjustBody}>
            <div className={styles.adjustLabel}><p>{matchLabel}</p><p>調整時間或場地不會改變場次號。</p></div>
            <div className={styles.adjustFields}>
              <Field label="場地" htmlFor={`court-${matchId}`} required>
                {needsConfirmation ? (
                  <Input
                    id={`court-${matchId}`}
                    name="courtNo"
                    type="text"
                    value={pendingCourtLabel ?? `場地 ${displayedCourt}`}
                    readOnly
                    disabled
                    aria-readonly="true"
                  />
                ) : (
                  <Select
                    id={`court-${matchId}`}
                    name="courtNo"
                    value={displayedCourt}
                    disabled={pending}
                    onChange={(event) => setCourt(event.target.value)}
                    options={courts.map((court) => ({
                      value: String(court.courtNo),
                      label:
                        court.name === null || court.name.trim().length === 0
                          ? `場地 ${court.courtNo}`
                          : `場地 ${court.courtNo} · ${court.name}`,
                    }))}
                  />
                )}
              </Field>

              <Field
                label="開始時間"
                htmlFor={`start-${matchId}`}
                required
                hint={exactTime ? undefined : '這個階段的時間是預估值，表上會顯示「約」。'}
              >
                <ClockInput
                  id={`start-${matchId}`}
                  name="startTime"
                  maxLength={5}
                  value={displayedStart}
                  onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
                    setStart(event.target.value)
                  }
                  onValueChange={setStart}
                  disabled={needsConfirmation || pending}
                  required
                />
              </Field>
            </div>

            {needsConfirmation && <>
              <Callout tone="warning" title="這樣排會有衝突，尚未儲存"
                body={<ul className={styles.conflictList}>{state.conflicts.map((conflict, index) => <li key={`${index}-${conflict}`}>{conflict}</li>)}</ul>} />
              <label className={confirmStyles.sheetCheck}>
                <Checkbox native checked={checkedWarning === state.warningKey} disabled={pending}
                  onChange={(event) => setCheckedWarning(event.currentTarget.checked ? state.warningKey : undefined)} />
                <span>我已確認以上情況，仍要儲存</span>
              </label>
            </>}
            {state.error && <Callout tone="danger" role="alert" title={state.error}
              body={state.warnings?.length ? <ul>{state.warnings.map(({ message }, index) => <li key={`${index}-${message}`}>{message}</li>)}</ul> : undefined} />}
          </div>
        </Dialog>
      </form>
    </>
  );
}
