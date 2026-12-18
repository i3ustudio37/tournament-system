'use client';

/**
 * 主辦方調整 (#168 S1): the two dialogs behind the advancement panel.
 *
 * - {@link AdvancementOverrideDialog}: remove a team from the list for
 *   「取消資格」or「棄賽」, choose its replacement, give the reason. Also used to
 *   choose another replacement for a record that needs one.
 * - {@link RevertOverrideDialog}: take an adjustment back (reason required).
 *
 * Each is mounted only while open, so a fresh form, a fresh pending state and no
 * stale error come with every opening. The reason is shown as a React text node
 * everywhere; it is never rendered as HTML.
 */

import { useActionState, useEffect, useId, useState } from 'react';
import { Radio, Select } from '@/ds';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import {
  ADVANCEMENT_OVERRIDE_KIND_LABELS,
  ADVANCEMENT_OVERRIDE_KINDS,
  ADVANCEMENT_OVERRIDE_REASON_MAX_LENGTH,
  type AdvancementOverrideKind,
} from '@/lib/stages/advancement-override-records';
import type { AdvanceState } from './actions';
import { recordAdvancementOverride, revertAdvancementOverride } from './override-actions';
import styles from './standings.module.css';

const INITIAL: AdvanceState = { error: null, savedAt: null, advanced: 0 };

export interface OverrideScope {
  tournamentId: string;
  divisionId: string;
  /** The SOURCE stage, as the advancement form names it. */
  stageId: string;
}

export interface ReplacementOption {
  teamId: string;
  /** 「隊名（A 組第 4 名）」 */
  label: string;
}

export interface ReplacementChoices {
  options: ReplacementOption[];
  /** The next team in line, or `null` when nobody is left. */
  suggestedTeamId: string | null;
}

export interface OverrideTarget {
  teamId: string;
  /** 「隊名（A 組第 2 名）」: the team and the seat it holds. */
  teamLabel: string;
  choices: ReplacementChoices;
  /** Set when the team already has a record: choosing another replacement. */
  currentKind?: AdvancementOverrideKind;
}

export interface RevertTarget {
  teamId: string;
  teamName: string;
  replacementName: string;
}

function ScopeFields({ formId, action, scope, picks, teamId }: {
  formId: string;
  action: (formData: FormData) => void;
  scope: OverrideScope;
  picks: readonly string[];
  teamId: string;
}) {
  return (
    <form id={formId} action={action}>
      <input type="hidden" name="tournamentId" value={scope.tournamentId} />
      <input type="hidden" name="divisionId" value={scope.divisionId} />
      <input type="hidden" name="stageId" value={scope.stageId} />
      <input type="hidden" name="teamId" value={teamId} />
      {picks.map((teamId) => <input key={teamId} type="hidden" name="pick" value={teamId} />)}
    </form>
  );
}

/** Close once the action has succeeded; the page refresh brings the new list. */
function useCloseOnSuccess(state: AdvanceState, onClose: () => void) {
  useEffect(() => {
    if (state.savedAt !== null && state.error === null) onClose();
  }, [state, onClose]);
}

function RecordDialog({ scope, picks, target, onClose }: {
  scope: OverrideScope;
  picks: readonly string[];
  target: OverrideTarget;
  onClose: () => void;
}) {
  const [state, action, pending] = useActionState(recordAdvancementOverride, INITIAL);
  const formId = useId();
  const fieldId = useId();
  const [kind, setKind] = useState<AdvancementOverrideKind>(target.currentKind ?? 'disqualified');
  const [replacementId, setReplacementId] = useState(
    target.choices.suggestedTeamId ?? target.choices.options[0]?.teamId ?? '',
  );
  useCloseOnSuccess(state, onClose);

  const chosen = target.choices.options.find((option) => option.teamId === replacementId);
  const rechoosing = target.currentKind !== undefined;

  return (
    <>
      <ScopeFields formId={formId} action={action} scope={scope} picks={picks} teamId={target.teamId} />
      <ConfirmDialog variant="sheet" nativeCheckbox
        open
        level={3}
        title={rechoosing ? '改選替補' : '調整晉級名單'}
        confirmType="submit"
        form={formId}
        confirmLabel="確認調整並重新送出"
        confirmIcon="check"
        danger
        maxLength={ADVANCEMENT_OVERRIDE_REASON_MAX_LENGTH}
        checkLabel="我了解這會以調整後的名單重新送出晉級"
        impacts={[
          `${target.teamLabel} 將被移除，由 ${chosen?.label ?? '（尚未選擇）'} 坐進這個位置`,
          '已打的比分不變，其他隊伍的名次不重排',
          '調整等於用新名單重新送出晉級。接收階段有比賽開打後，無法再調整或撤銷',
        ]}
        busy={pending}
        error={state.error}
        resetKey={target.teamId}
        onClose={onClose}
      >
        <div className={styles.overrideFields}>
          <fieldset className={styles.overrideKinds}>
            <legend>類別</legend>
            {ADVANCEMENT_OVERRIDE_KINDS.map((value) => (
              <label key={value}>
                <Radio native tone="ink"
                  name="kind"
                  form={formId}
                  value={value}
                  checked={kind === value}
                  disabled={pending}
                  onChange={() => setKind(value)}
                />{' '}
                {ADVANCEMENT_OVERRIDE_KIND_LABELS[value]}
              </label>
            ))}
          </fieldset>
          <div className={styles.overrideSelect}>
            <label htmlFor={`${fieldId}-replacement`}>替補隊伍</label>
            <Select
              id={`${fieldId}-replacement`}
              name="replacementTeamId"
              form={formId}
              value={replacementId}
              disabled={pending}
              onChange={(event) => setReplacementId(event.currentTarget.value)}
              options={target.choices.options.map((option) => ({
                value: option.teamId,
                label: option.teamId === target.choices.suggestedTeamId
                  ? `${option.label}・建議`
                  : option.label,
              }))}
            />
            <span className={styles.note}>
              替補只能是本階段未晉級、尚未被調整的隊伍；分組晉級時須與被移除的隊伍同組。
            </span>
          </div>
        </div>
      </ConfirmDialog>
    </>
  );
}

/** Mounted only while a team is being adjusted; `null` closes it. */
export function AdvancementOverrideDialog({ scope, picks, target, onClose }: {
  scope: OverrideScope;
  picks: readonly string[];
  target: OverrideTarget | null;
  onClose: () => void;
}) {
  return target === null
    ? null
    : <RecordDialog key={target.teamId} scope={scope} picks={picks} target={target} onClose={onClose} />;
}

function RevertContent({ scope, picks, target, onClose }: {
  scope: OverrideScope;
  picks: readonly string[];
  target: RevertTarget;
  onClose: () => void;
}) {
  const [state, action, pending] = useActionState(revertAdvancementOverride, INITIAL);
  const formId = useId();
  useCloseOnSuccess(state, onClose);

  return (
    <>
      <ScopeFields formId={formId} action={action} scope={scope} picks={picks} teamId={target.teamId} />
      <ConfirmDialog variant="sheet" nativeCheckbox
        open
        level={3}
        title="撤銷調整"
        confirmType="submit"
        form={formId}
        confirmLabel="撤銷調整並重新送出"
        confirmIcon="rotate-ccw"
        maxLength={ADVANCEMENT_OVERRIDE_REASON_MAX_LENGTH}
        checkLabel="我了解這會以撤銷後的名單重新送出晉級"
        impacts={[
          `${target.teamName} 會依成績回到晉級名單，${target.replacementName} 讓出這個位置`,
          '已打的比分不變，其他隊伍的名次不重排',
          '接收階段有比賽開打後，無法再撤銷',
        ]}
        busy={pending}
        error={state.error}
        resetKey={target.teamId}
        onClose={onClose}
      />
    </>
  );
}

export function RevertOverrideDialog({ scope, picks, target, onClose }: {
  scope: OverrideScope;
  picks: readonly string[];
  target: RevertTarget | null;
  onClose: () => void;
}) {
  return target === null
    ? null
    : <RevertContent key={target.teamId} scope={scope} picks={picks} target={target} onClose={onClose} />;
}
