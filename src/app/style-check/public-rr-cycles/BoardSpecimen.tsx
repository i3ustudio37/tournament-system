'use client';

import { StageChart } from '@/app/(board)/board/[id]/charts/StageChart';
import type { BoardStageChart } from '@/lib/board/ops-model';

export function BoardSpecimen({ chart }: { chart?: BoardStageChart }) {
  return <StageChart chart={chart} nextRound={null} onMatch={() => {}} onDrawNext={() => {}} />;
}
