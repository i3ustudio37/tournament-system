'use client';

import Link from 'next/link';
import { useSyncExternalStore, useState, type ReactNode } from 'react';
import { AppIdentity } from '@/components/AppIdentity';
import { StatusBadge } from '@/components/StatusBadge';
import { Icon } from '@/ds';
import { DivisionRail } from '@/app/(app)/t/[id]/DivisionRail';
import { FlowNavigation } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import { ScheduleInspection } from '@/app/(app)/t/[id]/schedule-step/ScheduleInspection';
import { ScheduleStepView } from '@/app/(app)/t/[id]/schedule-step/ScheduleStepView';
import { ScheduleGenerateButton, SharingSequence } from '@/app/(app)/t/[id]/schedule-step/ScheduleOrder';
import { ScheduleRegenerateDialog } from '@/app/(app)/t/[id]/schedule-step/ScheduleDialogs';
import { StageChart } from '@/app/(app)/t/[id]/schedule-step/bracket/StageChart';
import { buildOrganizerFlow, organizerRailCollapsed, usesScheduleRailMemory } from '@/lib/organizer-flow';
import { schedulePanelModel, scheduleRegenerateConfirm, type ScheduleCommand } from '@/lib/stages/generate-panel-model';
import type { ScheduleInspection as InspectionData, ScheduleViewSelection } from '@/lib/stages/schedule-view-model';
import type { EventSchedule } from '@/lib/divisions/types';
import shell from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import panel from '@/app/(app)/t/[id]/GeneratePanel.module.css';
import styles from '../schedule-step/Specimen.module.css';
import printStyles from './ScheduleViewSpecimen.module.css';
import { states, type sampleData } from './fixtures';

const SAMPLE = '/style-check/organizer-v2/schedule-view';
const subscribe = (callback: () => void) => {
  window.addEventListener('resize', callback);
  return () => window.removeEventListener('resize', callback);
};

export function ScheduleViewSpecimen({ state, width, selection, rail, overview, schedule, ops, inspection, print }: Omit<ReturnType<typeof sampleData>, 'snapshot'> & {
  state: string;
  width?: '1440' | '1024';
  schedule: EventSchedule;
  selection: ScheduleViewSelection;
  inspection?: InspectionData;
  print?: ReactNode;
}) {
  const actualWidth = useSyncExternalStore(subscribe, () => window.innerWidth, () => 1440);
  const [railOverride, setRailOverride] = useState<boolean | null>(null);
  const [sequential, setSequential] = useState(false);
  const [regenerate, setRegenerate] = useState<ScheduleCommand | null>(null);
  const { view, divisionId, stage } = selection;
  const collapsed = railOverride ?? (state === 'collapsed' || organizerRailCollapsed({}, usesScheduleRailMemory('generate', view),
    Math.min(width ? Number(width) : Infinity, actualWidth) < 1280));
  const model = schedulePanelModel(overview, rail.tournamentId, divisionId, { isPublished: false });
  const source = stage ? ops?.charts?.find(chart => chart.key === stage.id) : undefined;
  const chart = source && stage ? <StageChart chart={source} key={stage.id}
    bronzeId={ops?.bronzeIds?.[stage.id]} rankGroups={ops?.rankGroups?.[stage.id]}
    standings={ops?.standings[stage.id]} nextRound={null}
    initialUi={state === 'bracket-rr-popover' && source.kind === 'round_robin' ? {
      mode: 'diagram', previewMatchId: source.groups[0]?.cells.flat().find(Boolean)?.matchId,
    } : undefined} /> : undefined;
  const mapHref = (href: string) => {
    const params = new URLSearchParams(href.split('?')[1]);
    params.delete('step');
    params.set('state', params.get('view') === 'bracket' ? (params.get('d') === '3' ? 'bracket-rr'
      : params.get('stage') === '2' ? 'bracket' : 'bracket-groups') : params.get('view') ?? 'all');
    if (width) params.set('width', width);
    return `${SAMPLE}?${params}`;
  };

  return <div className={styles.canvas} data-width={width}>
    <nav className={`${styles.controls} ${printStyles.controls}`} aria-label="樣本畫板">
      {states.map(([value, label]) => <Link key={value} href={`${SAMPLE}?state=${value}${width ? `&width=${width}` : ''}`}
        aria-current={state === value ? 'page' : undefined}>{label}</Link>)}
      {(['1440', '1024'] as const).map(value => <Link key={value} href={`${SAMPLE}?state=${state}&width=${value}`}
        aria-current={width === value ? 'page' : undefined}>{value}</Link>)}
    </nav>
    <div className={shell.shell}>
      <div className={shell.chrome}>
        <div className={shell.header}><header className={shell.orgHeader}>
          <Link className={shell.productLink} href={SAMPLE}><AppIdentity compact productName="" /><b className={shell.productNameText}>賽事資訊</b></Link>
          <div className={shell.identity}><h1 className={shell.name}>2026 星芽盃</h1>
            <div className={shell.meta}>
              <span className={shell.metaItem}><Icon name="calendar" size={14} />12/12（六）、12/13（日）</span>
              <span className={shell.metaItem}><Icon name="users" size={14} />76 隊</span>
              <StatusBadge semanticColor status={rail.matchCount === overview.matchCount ? 'lifecycle.gen' : 'lifecycle.draft'} />
            </div>
          </div>
          <div className={shell.account}>
            <Link href={SAMPLE} className={shell.accountLink} aria-label="回賽事列表"><Icon name="arrow-left" size={16} /><span className={shell.accountActionLabel}>回賽事列表</span></Link>
            <button type="button" className={shell.signOut} aria-label="登出"><Icon name="log-out" size={16} /><span className={shell.accountActionLabel}>登出</span></button>
          </div>
        </header></div>
        <FlowNavigation steps={buildOrganizerFlow(rail, divisionId)} active="generate"
          onBlocked={() => undefined} onToggleOverview={() => undefined} />
      </div>
      <div className={`${shell.workspace} ${shell.workspaceSplit} ${shell.workspaceSplitRow}`}>
        <DivisionRail scope="generate" snapshot={rail} currentDivisionId={divisionId} collapsed={collapsed}
          mapGenerateHref={mapHref} generateView={view} onToggleCollapse={() => setRailOverride(!collapsed)} />
        <main className={shell.workspaceMain}>
          {view === 'summary' ? <ScheduleStepView tournamentId={rail.tournamentId} overview={overview} model={model}
            showAllTabs={!state.endsWith('-original')} mapHref={mapHref}
            policy={<><header className={panel.cardHeading}><h3>共用場地排法</h3></header>
              <div className={panel.policyBody}>
                <fieldset className={panel.policyFields} aria-label="排法">
                  <label><input name="sample-policy" type="radio" checked={!sequential} onChange={() => setSequential(false)} />
                    <span>輪流</span><SharingSequence mode="alternate" selected={!sequential} /></label>
                  <label><input name="sample-policy" type="radio" checked={sequential} onChange={() => setSequential(true)} />
                    <span>一組先打完</span><SharingSequence mode="sequential" selected={sequential} /></label>
                </fieldset>
                <fieldset className={`${panel.policyFields} ${panel.policyFill}`} disabled={sequential}>
                  <label><input type="checkbox" defaultChecked /><span>空場往前補</span></label>
                </fieldset>
              </div></>}
            reorderDisabled={false} onHelp={() => undefined} onMove={() => undefined}
            renderButton={(entry, small) => <ScheduleGenerateButton entry={entry} small={small} onClick={() => undefined} />}
            renderRowButton={entry => <ScheduleGenerateButton entry={entry} small onClick={() => undefined} />} />
          : <ScheduleInspection tournamentId={rail.tournamentId} name={model.selected?.name ?? '全部組別'}
            count={model.selected?.matchCount ?? overview.matchCount} query={{ ...selection, view }} days={schedule.days}
            data={inspection} chart={state === 'bracket-arrows' ? <div className={printStyles.scrollSample}>{chart}</div> : chart}
            print={print} generated empty="尚未產生" mapHref={mapHref}
            regenerateDivision={model.selected && model.regenerate && view !== 'bracket' &&
              <ScheduleGenerateButton entry={model.regenerate} onClick={entry => setRegenerate(entry.command)} />}
            footer={{ status: `已產生 · ${model.selected?.matchCount ?? overview.matchCount} 場`,
              href: model.next ? mapHref(model.next.href) : SAMPLE, label: model.next?.label ?? '發布' }} />}
          <ScheduleRegenerateDialog spec={regenerate && scheduleRegenerateConfirm(overview, regenerate, {
            adjustedMatchCount: 0, lockedMatchCount: 0,
          })} close={() => setRegenerate(null)} confirm={() => setRegenerate(null)} />
        </main>
      </div>
    </div>
  </div>;
}
