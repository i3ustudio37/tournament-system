'use client';

import { useActionState, useId, useState } from 'react';
import { Button } from '@/ds';
import { Callout } from '@/components/Callout';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { redrawAdvancement, type AdvanceState } from './actions';
import styles from './standings.module.css';

const INITIAL: AdvanceState = { error: null, savedAt: null, advanced: 0 };

export function RedrawAdvancementControl({ tournamentId, divisionId, stageId, stageName, teamCount, blockedReason }: {
  tournamentId: string;
  divisionId: string;
  /** Receiving stage, never the source stage. */
  stageId: string;
  stageName: string;
  teamCount: number;
  blockedReason: string | null;
}) {
  const [state, action, pending] = useActionState(redrawAdvancement, INITIAL);
  const [opened, setOpened] = useState<{ savedAt: number | null } | null>(null);
  const noteId = useId();
  const open = opened !== null && opened.savedAt === state.savedAt;
  return (
    <div className={`${styles.redrawControl} no-print`}>
      <Button type="button" variant="secondary" iconLeft="shuffle" disabled={blockedReason !== null || pending}
        aria-describedby={noteId} onClick={() => setOpened({ savedAt: state.savedAt })}>
        重抽晉級籤
      </Button>
      <p id={noteId} className={styles.note}>{blockedReason ?? `條件：已發布；${stageName}沒有開始、完成或有比分的場次。`}</p>
      {state.savedAt !== null && state.error === null && <Callout tone="success" title="已重抽晉級籤" />}
      {!open && state.error && <Callout tone="danger" title="重抽未完成" body={state.error} />}
      <form action={action}>
        <input type="hidden" name="tournamentId" value={tournamentId} />
        <input type="hidden" name="divisionId" value={divisionId} />
        <input type="hidden" name="stageId" value={stageId} />
        <ConfirmDialog variant="sheet" nativeCheckbox open={open} level={3} title="重抽晉級籤" confirmType="submit"
          confirmLabel="重抽晉級籤" confirmIcon="shuffle" reasonName="reason" maxLength={200}
          checkLabel={`我了解${stageName}的晉級籤位會重新抽`}
          impacts={[`重新抽${stageName}的晉級籤位（${teamCount} 隊）`, '已排好的時間不變', '保留抽籤版本、時間、操作人與原因']}
          resetKey={stageId} busy={pending} error={state.error} onClose={() => setOpened(null)} />
      </form>
    </div>
  );
}
