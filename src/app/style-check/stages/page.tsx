import { StagesView } from '@/app/(app)/t/[id]/stages/StagesView';
import { StagePlanEditor } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { SwissRoundPanel } from '@/app/(app)/t/[id]/stages/SwissRoundPanel';
import { matches, stages, teams } from './fixture';

export default function StagesSpecimen() {
  return <StagesView tournament={{ id: 'synthetic', name: '合成賽事' }} division={{ id: 'synthetic', name: '公開組' }}
    divisions={[{ id: 'synthetic', name: '公開組' }, { id: 'other', name: '練習組' }]}
    stages={stages} teams={teams} matches={matches}
    swissPanels={[{ stage: stages[0], totalRounds: 3, nextRound: 2, blockedReason: '等待前一輪所有場次完成。' }]}
    planner={<StagePlanEditor tournamentId="synthetic" divisionId="synthetic" divisionName="公開組" rosterCount={4}
      expectedRevision={0} initialStages={stages.map((s) => ({ clientKey: s.id, existingStageId: s.id, name: s.name, config: s.config }))}
      locked previewOnly />}
    renderSwissPanel={(panel) => <SwissRoundPanel tournamentId="synthetic" divisionId="synthetic"
      stageId={panel.stage.id} stageName={panel.stage.name} totalRounds={panel.totalRounds}
      nextRound={panel.nextRound} blockedReason={panel.blockedReason} />}
  />;
}
