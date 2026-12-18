'use client';

import { useState } from 'react';
import { StageInlineEditor } from '@/app/(app)/t/[id]/stages/StageInlineEditor';
import { defaultStageConfig } from '@/lib/stages/config';
import type { StagePlanItem } from '@/lib/stages/stage-plan';

export function TiebreakOrderSpecimen({ board }: { board: string | undefined }) {
  const [stage, setStage] = useState<StagePlanItem>(() => {
    const swiss = board === 'DlgSW' || board === 'DlgSWHelp';
    const config = defaultStageConfig(swiss ? 'swiss' : 'round_robin');
    if (board === 'RowCustom' || board === 'DlgCustom') {
      config.tiebreakRule = 'rr-v1:rpt.rpd.pd;end=lot;from=rel-ratio';
    }
    return {
      clientKey: 'tiebreak-order',
      existingStageId: 'tiebreak-order',
      name: swiss ? '瑞士制' : '循環賽',
      config,
    };
  });
  const locked = board === 'LockRow';
  return (
    <main style={{ width: '100%', maxWidth: 1000, padding: 'var(--space-4)', marginInline: 'auto' }}>
      <StageInlineEditor
        stage={stage}
        stageIndex={0}
        stages={[stage]}
        storedStage={stage}
        rosterCount={12}
        entrantCount={12}
        rankingConfig={stage.config}
        locked={locked}
        hasScores={locked}
        deleteDisabled
        syncedFields={[]}
        stageError={null}
        defaultAdvancedOpen
        onChangeStage={setStage}
        onMoveStage={() => {}}
        onRequestDelete={() => {}}
        onCollapse={() => {}}
      />
    </main>
  );
}
