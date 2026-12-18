'use client';

import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { ScheduleInspection } from '@/app/(app)/t/[id]/schedule-step/ScheduleInspection';
import { ScheduleGenerateButton } from '@/app/(app)/t/[id]/schedule-step/ScheduleOrder';
import { ScheduleStepView } from '@/app/(app)/t/[id]/schedule-step/ScheduleStepView';
import { StageChart } from '@/app/(app)/t/[id]/schedule-step/bracket/StageChart';
import { schedulePanelModel } from '@/lib/stages/generate-panel-model';
import type { ScheduleInspection as InspectionData, ScheduleViewSelection } from '@/lib/stages/schedule-view-model';
import type { sampleData } from '../schedule-view/fixtures';

export function Fx2Navigation({ prefix, children }: { prefix: string; children: ReactNode }) {
  const router = useRouter();
  return <div style={{ display: 'contents' }} onSubmitCapture={event => {
    event.preventDefault();
    event.stopPropagation();
  }} onClickCapture={event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!(event.target instanceof Element)) return;
    const href = event.target.closest('a')?.getAttribute('href');
    if (!href?.startsWith('/t/fx2')) return;
    event.preventDefault();
    event.stopPropagation();
    const destination = new URL(href, window.location.origin);
    const current = new URLSearchParams(window.location.search);
    if (destination.searchParams.get('step') !== 'generate' &&
        !/\/d\/[^/]+\/(teams|stages|standings)$/.test(destination.pathname)) return;
    const name = current.get('name');
    if (name) destination.searchParams.set('name', name);
    const chart = current.get('chart');
    if (chart && destination.searchParams.get('view') === 'bracket') destination.searchParams.set('chart', chart);
    router.push(prefix + destination.pathname + destination.search);
  }}>{children}</div>;
}

export function Fx2Schedule({ overview, ops, days, selection, inspection, tournamentId }: Pick<ReturnType<typeof sampleData>, 'overview' | 'ops'> & {
  tournamentId: string;
  days: ReturnType<typeof sampleData>['snapshot']['schedule']['days'];
  selection: ScheduleViewSelection;
  inspection?: InspectionData;
}) {
  const model = schedulePanelModel(overview, tournamentId, selection.divisionId, { isPublished: false });
  if (selection.view === 'summary') return <ScheduleStepView
    tournamentId={tournamentId} overview={overview} model={model} reorderDisabled
    onHelp={() => undefined} onMove={() => undefined}
    renderButton={(entry, small) => <ScheduleGenerateButton entry={entry} small={small} onClick={() => undefined} />}
    renderRowButton={entry => <ScheduleGenerateButton entry={entry} small onClick={() => undefined} />} />;

  const stageId = selection.stage?.id;
  const chart = ops?.charts?.find(entry => entry.key === stageId);
  const count = model.selected?.matchCount ?? overview.matchCount;
  return <ScheduleInspection tournamentId={tournamentId} name={model.selected?.name ?? '全部組別'}
    count={count} query={{ ...selection, view: selection.view }} days={days} data={inspection} generated empty="尚未產生"
    chart={chart && stageId ? <StageChart chart={chart} key={stageId}
      bronzeId={ops?.bronzeIds?.[stageId]} rankGroups={ops?.rankGroups?.[stageId]}
      standings={ops?.standings[stageId]} nextRound={null} /> : undefined}
    footer={model.next ? { status: `已產生 · ${count} 場`, href: model.next.href, label: model.next.label } : undefined} />;
}
