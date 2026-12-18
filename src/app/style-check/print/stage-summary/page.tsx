import { StageSummaryTab } from '@/app/(app)/t/[id]/stages/StageSummaryTab';
import { stageSummaryFixture } from './fixture';

export const metadata = { title: '階段摘要' };

export default function StageSummaryPrintSpecimen() {
  const stages = stageSummaryFixture.stages.map((stage) => stage.existingStageId === 'division-1-qualifying'
    ? { ...stage, config: { ...stage.config, forfeitWinScore: 7 } }
    : stage);
  return <StageSummaryTab {...stageSummaryFixture} stages={stages} />;
}
