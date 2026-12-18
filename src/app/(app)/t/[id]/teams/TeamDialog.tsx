'use client';

/**
 * Add or edit one team — the same dialog for both (#4, design `TeamDialog`).
 *
 * The dialog owns its form and its action, so a caller only supplies the button
 * that opens it. Add was a panel that unfolded under the toolbar; with seven
 * more fields it became a form taller than the roster it was adding to.
 *
 * Every staff and member input is always rendered and never disabled. That is
 * load-bearing: `editTeam` writes all seven columns from whatever the form
 * sends, and a field missing from the payload is written as `null`. A disabled
 * input is not submitted, so disabling one would silently clear that name.
 *
 * `key` on the form is the last successful save, which remounts it so the
 * inputs pick up the values the server returned rather than the stale ones the
 * dialog opened with.
 */

import { useActionState, useState, type ReactNode } from 'react';
import { Button, Field, Input } from '@/ds';

import { Callout } from '@/components/Callout';
import { ProductDialog } from '@/components/ProductDialog';
import { publishedSettingsPolicy } from '@/lib/published-settings';
import { TEAM_STAFF_LABELS_DISPLAY, type TeamStaff, type TeamStaffField } from '@/lib/teams/staff';
import { MAX_NAME_LENGTH, MAX_ORG_LENGTH } from '@/lib/teams/types';
import { MAX_PERSON_NAME_LENGTH } from '@/lib/text/public-text';

import { addTeam, editTeam } from './actions';
import type { TeamWriteState } from './actions';
import styles from './teams.module.css';

const INITIAL: TeamWriteState = { error: null, savedAt: null, imported: 0 };

/** Shown at the top of the dialog, for add and edit alike. */
export const TEAM_DIALOG_PUBLIC_NOTICE = '以下資料都會顯示在公開頁，任何人不用登入都看得到。';

const STAFF_ROLES = ['leader', 'manager', 'coach'] as const;
const MEMBERS = ['member1', 'member2', 'member3', 'member4'] as const;

/**
 * Whether the dialog is up, and which error it shows, given the action state
 * now and as it was when the dialog was opened (`undefined` while closed).
 *
 * `useActionState` keeps its last result forever, so an error is only shown
 * when it came back after this opening: cancel and reopen starts clean.
 */
export function teamDialogView(
  state: TeamWriteState,
  openedWith: TeamWriteState | undefined,
): { open: boolean; error: string | null } {
  return {
    open: openedWith !== undefined && (state.savedAt === openedWith.savedAt || state.error !== null),
    error: state === openedWith ? null : state.error,
  };
}

export interface EditableTeam extends TeamStaff {
  id: string;
  name: string;
  org: string | null;
  seed: number | null;
  teamNo: number;
}

export function TeamDialog({
  tournamentId,
  divisionId,
  divisionName,
  team = null,
  isPublished = false,
  actionFn,
  trigger,
}: {
  tournamentId: string;
  divisionId: string;
  divisionName?: string;
  /** The team being edited; `null` adds a new one. */
  team?: EditableTeam | null;
  isPublished?: boolean;
  actionFn?: typeof addTeam;
  /** The button that opens the dialog. */
  trigger: (open: () => void) => ReactNode;
}) {
  const editing = team !== null;
  const policy = publishedSettingsPolicy('teams', isPublished);
  const [state, formAction, pending] = useActionState(actionFn ?? (editing ? editTeam : addTeam), INITIAL);

  /*
   * The action state as it was when the dialog was opened, or `undefined` for closed.
   *
   * Open is derived rather than synchronised: the dialog is up while the
   * director has asked for it and the write has not yet succeeded. Closing on
   * submit would hide a failure they need to see; closing from an effect would
   * be a second render caused by the first.
   *
   * Comparing against the value captured at open time, rather than testing
   * `savedAt === null`, is what makes it reopenable. `useActionState` keeps its
   * last result forever, so once one save succeeds `savedAt` is never null
   * again and a `=== null` test latches the dialog permanently shut.
   */
  const [openedWith, setOpenedWith] = useState<TeamWriteState | undefined>(undefined);
  const { open, error } = teamDialogView(state, openedWith);
  const close = () => setOpenedWith(undefined);
  const idPrefix = editing ? `team-${team.id}` : `new-team-${divisionId}`;

  const nameField = (field: TeamStaffField) => (
    <Field key={field} className={styles.neutralControl} label={TEAM_STAFF_LABELS_DISPLAY[field]} htmlFor={`${idPrefix}-${field}`}>
      <Input size="lg" id={`${idPrefix}-${field}`} name={field} autoComplete="off"
        defaultValue={team?.[field] ?? ''} />
    </Field>
  );

  return <>
    {trigger(() => setOpenedWith(state))}
    {/*
      The form wraps the dialog rather than sitting inside it, so the confirm
      button in the footer is a real submit button for this form. The dialog
      renders nothing at all while closed.
    */}
    <form action={formAction} key={`${idPrefix}-${state.savedAt ?? 0}`}>
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="divisionId" value={divisionId} />
      {editing && <input type="hidden" name="teamId" value={team.id} />}
      {policy.seedDisabled && <input type="hidden" name="seed" value={team?.seed ?? ''} />}

      <ProductDialog compactControls
        open={open}
        pending={pending}
        onClose={close}
        error={error}
        width={720}
        title={editing ? (
          <span className={styles.dialogTitle}>
            <span>編輯「{team.name}」</span>
            <small>{divisionName ? `${divisionName} · ` : ''}第 {team.teamNo} 隊</small>
          </span>
        ) : `新增隊伍${divisionName ? ` · ${divisionName}` : ''}`}
        footer={<>
          <Button type="button" size="lg" variant="ghost" onClick={close} disabled={pending}>取消</Button>
          <Button size="lg" type="submit" variant="primary" loading={pending}
            iconLeft={editing ? undefined : 'plus'} disabled={!editing && policy.addDisabled}>
            {editing ? '儲存' : '新增隊伍'}
          </Button>
        </>}
      >
        <div className={styles.dialogContent}>
          <Callout tone="info" title={TEAM_DIALOG_PUBLIC_NOTICE} />

          <div className={styles.dialogPair}>
            <Field className={styles.neutralControl} label="單位" htmlFor={`${idPrefix}-org`} hint={`選填，最多 ${MAX_ORG_LENGTH} 個字元。`}>
              <Input size="lg" id={`${idPrefix}-org`} name="org" maxLength={MAX_ORG_LENGTH}
                defaultValue={team?.org ?? ''} placeholder={editing ? undefined : '雲光市滾球運動協會'} />
            </Field>
            <Field className={styles.neutralControl} label="隊伍名稱" htmlFor={`${idPrefix}-name`} hint={`最多 ${MAX_NAME_LENGTH} 個字元。`} required>
              <Input size="lg" id={`${idPrefix}-name`} name="name" maxLength={MAX_NAME_LENGTH} required
                defaultValue={team?.name ?? ''} placeholder={editing ? undefined : '台北磐石'}
                invalid={error !== null} />
            </Field>
          </div>

          <fieldset className={styles.dialogGroup}>
            <legend>職員（選填）</legend>
            <div className={styles.dialogStaff}>{STAFF_ROLES.map(nameField)}</div>
          </fieldset>

          <fieldset className={styles.dialogGroup}>
            <legend>隊員（選填，最多 4 位）</legend>
            <div className={styles.dialogMembers}>{MEMBERS.map(nameField)}</div>
          </fieldset>
          <p className={styles.dialogHint}>
            每個姓名最多 {MAX_PERSON_NAME_LENGTH} 個字。隊員中間留空時，存檔後會自動往前補齊。
          </p>

          <Field className={`${styles.neutralControl} ${styles.dialogSeed}`} label="種子序（選填）" htmlFor={`${idPrefix}-seed`}
            hint={editing ? '未排種請留空。同一組別內不得重複。' : '未排種請留空。'}>
            <Input size="lg" id={`${idPrefix}-seed`} name="seed" type="number" min={1} step={1}
              defaultValue={team?.seed ?? ''} placeholder="例如 1" disabled={policy.seedDisabled} />
          </Field>

          {editing && <Callout tone="info" title={`隊伍編號 ${team.teamNo} 無法修改`} body="編號會印在賽程表上。" />}
          {editing && policy.seedDisabled && <Callout tone="info" title="設定已鎖定"
            body="無法修改種子序，因為賽事已發布。隊伍名稱、單位與隊職員姓名仍可修改。" />}
        </div>
      </ProductDialog>
    </form>
  </>;
}
