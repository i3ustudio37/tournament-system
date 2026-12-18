import { SummaryView } from '@/app/(app)/t/[id]/summary/SummaryView';
import { summaryFixture } from './fixture';

export const metadata = { title: '賽制摘要' };

export default function SummaryPrintSpecimen() {
  const stages = summaryFixture.stages.map((stage) => stage.id === 'division-1-qualifying'
    ? { ...stage, config: { ...stage.config, forfeitWinScore: 7 } }
    : stage);
  return <SummaryView renderSnapshot={{ ...summaryFixture, stages }} />;
}
