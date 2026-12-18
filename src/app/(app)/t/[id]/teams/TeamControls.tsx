'use client';

/**
 * Edit and delete for one team, shown in the team's expanded roster row.
 *
 * Both live behind a dialog. Editing could have been an always-visible inline
 * form, but the roster is a scanning surface — a director reads down the
 * numbers looking for the name they were told is wrong — and forty rows of
 * input boxes is a worse version of the spreadsheet they just uploaded.
 */

import { useActionState, useState } from 'react';
import { Button, IconButton } from '@/ds';

import { publishedSettingsPolicy } from '@/lib/published-settings';

import { ConfirmDialog } from '@/components/ConfirmDialog';

import { editTeam, removeTeam } from './actions';
import type { TeamWriteState } from './actions';

import { TeamDialog, type EditableTeam } from './TeamDialog';
import styles from './teams.module.css';

export type { EditableTeam } from './TeamDialog';

const INITIAL: TeamWriteState = { error: null, savedAt: null, imported: 0 };

export function TeamControls({
  tournamentId,
  divisionId,
  divisionName,
  team,
  hasStages,
  isPublished = false,
  editActionFn = editTeam,
  removeActionFn = removeTeam,
}: {
  tournamentId: string;
  divisionId: string;
  divisionName?: string;
  team: EditableTeam;
  hasStages: boolean;
  isPublished?: boolean;
  editActionFn?: typeof editTeam;
  removeActionFn?: typeof removeTeam;
}) {
  const policy = publishedSettingsPolicy('teams', isPublished);
  const [deleteState, deleteAction, deletePending] = useActionState(removeActionFn, INITIAL);

  // Same derived-open rule as `TeamDialog`: open while asked for and the
  // delete has not yet succeeded, so a failure stays on screen.
  const [deletingSince, setDeletingSince] = useState<number | null | undefined>(undefined);
  const deleteOpen = deletingSince !== undefined && (deleteState.savedAt === deletingSince || deleteState.error !== null);
  const setConfirmingDelete = (open: boolean) =>
    setDeletingSince(open ? deleteState.savedAt : undefined);

  return (
    <div className={styles.teamControls}>
      <TeamDialog
        tournamentId={tournamentId}
        divisionId={divisionId}
        divisionName={divisionName}
        team={team}
        isPublished={isPublished}
        actionFn={editActionFn}
        trigger={(open) => (
          <Button type="button" variant="secondary" size="sm" iconLeft="pencil"
            aria-label={`編輯「${team.name}」`} onClick={open}>
            編輯
          </Button>
        )}
      />
      <IconButton
        icon="trash-2"
        variant="ghost"
        size="sm"
        disabled={policy.deleteDisabled}
        aria-label={`刪除「${team.name}」`}
        onClick={() => setConfirmingDelete(true)}
      />

      <form action={deleteAction}>
        <input type="hidden" name="tournamentId" value={tournamentId} />
        <input type="hidden" name="divisionId" value={divisionId} />
        <input type="hidden" name="teamId" value={team.id} />

        <ConfirmDialog variant="sheet" nativeCheckbox
          open={deleteOpen}
          level={1}
          resetKey={team.id}
          title="刪除隊伍"
          body={`確定要刪除「${team.name}」嗎？`}
          impacts={[
            '刪除後無法復原。其他隊伍的編號不會重新排列，之後新增的隊伍會從目前最大的編號往後接。',
            ...(hasStages ? ['本組別已建立賽制階段。刪除這一隊之後，它在已產生賽程中的對戰位置會變成空白，需要重新產生賽程。'] : []),
          ]}
          confirmType="submit"
          confirmLabel="刪除隊伍"
          confirmIcon="trash-2"
          danger
          busy={deletePending || policy.deleteDisabled}
          error={deleteState.error}
          onClose={() => setConfirmingDelete(false)}
        />
      </form>
    </div>
  );
}
