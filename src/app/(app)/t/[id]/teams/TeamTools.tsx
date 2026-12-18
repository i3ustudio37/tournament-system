'use client';

import type { ReactNode } from 'react';
import { Button } from '@/ds';
import type { addTeam } from './actions';
import { TeamDialog } from './TeamDialog';

/**
 * Add one team by hand.
 *
 * The reason this exists next to a working Excel import: a director who spots
 * one missing team an hour before the draw should not have to re-export, edit
 * and re-upload the whole roster to add it.
 */
export function AddTeamButton({
  disabled,
  tournamentId,
  divisionId,
  divisionName,
  isPublished,
  actionFn,
  size = 'sm',
  renderTrigger,
}: {
  disabled: boolean;
  tournamentId: string;
  divisionId: string;
  divisionName?: string;
  isPublished: boolean;
  actionFn?: typeof addTeam;
  size?: 'sm' | 'md';
  renderTrigger?: (open: () => void, isDisabled: boolean) => ReactNode;
}) {
  return (
    <TeamDialog
      tournamentId={tournamentId}
      divisionId={divisionId}
      divisionName={divisionName}
      isPublished={isPublished}
      actionFn={actionFn}
      trigger={(open) =>
        renderTrigger ? (
          renderTrigger(open, disabled)
        ) : (
          <Button type="button" size={size} iconLeft="plus" disabled={disabled} onClick={open}>
            新增隊伍
          </Button>
        )
      }
    />
  );
}
