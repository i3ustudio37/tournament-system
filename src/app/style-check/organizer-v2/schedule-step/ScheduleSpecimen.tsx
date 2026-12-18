'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Icon } from '@/ds';
import { AppIdentity } from '@/components/AppIdentity';
import { StatusBadge } from '@/components/StatusBadge';
import { DivisionRail } from '@/app/(app)/t/[id]/DivisionRail';
import { FlowNavigation } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import { ScheduleFitDialog, ScheduleRegenerateDialog } from '@/app/(app)/t/[id]/schedule-step/ScheduleDialogs';
import { ScheduleGenerateButton, SharingSequence } from '@/app/(app)/t/[id]/schedule-step/ScheduleOrder';
import { ScheduleStepView } from '@/app/(app)/t/[id]/schedule-step/ScheduleStepView';
import { buildOrganizerFlow } from '@/lib/organizer-flow';
import {
  schedulePanelModel, scheduleRegenerateConfirm, type ScheduleButton, type ScheduleCommand,
} from '@/lib/stages/generate-panel-model';
import { overflowDetails } from '@/lib/stages/schedule-overview';
import shell from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import panel from '@/app/(app)/t/[id]/GeneratePanel.module.css';
import { specimen, states } from './fixtures';
import styles from './Specimen.module.css';

const SAMPLE = '/style-check/organizer-v2/schedule-step';
const advice = [
  ['加一面場地', '→ 賽事設定 · 場地', 'add_courts'],
  ['加一天', '→ 賽事設定 · 比賽日', 'add_day'],
  ['修改共用場地排法', '↓ 這一頁下方', 'court-sharing'],
  ['放寬 U13 可用時段', '→ 組別 · U13', 'extend_end'],
  ['U13 改成較短的賽制', '→ 賽制 · U13', 'shorten_play'],
].map(([title, label, kind]) => ({ title, label, kind, href: '#schedule-policy', why: null }));

function SamplePolicy() {
  const [sequential, setSequential] = useState(false);
  return <>
    <header className={panel.cardHeading}><h3>共用場地排法</h3></header>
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
    </div>
  </>;
}

export function ScheduleSpecimen({ state, width }: { state: string; width?: '1440' | '1024' }) {
  const { overview, selectedId, snapshot } = specimen(state);
  const [collapsed, setCollapsed] = useState(false);
  const [helpId, setHelpId] = useState(state === 'over-open' ? '3' : null);
  const [command, setCommand] = useState<ScheduleCommand | null>(state === 'one-confirm-2' ? { divisionId: '1' }
    : state.startsWith('all-confirm') ? { mode: 'all' } : null);
  const model = schedulePanelModel(overview, snapshot.tournamentId, selectedId, { isPublished: false });
  const help = overview.divisions.find(row => row.id === helpId) ?? null;
  const counts = state === 'all-confirm-2' ? { adjustedMatchCount: 1, lockedMatchCount: 2 }
    : state === 'one-confirm-2' ? { adjustedMatchCount: 2, lockedMatchCount: 8 }
      : state === 'all-confirm-1' ? { adjustedMatchCount: 0, lockedMatchCount: 3 }
        : { adjustedMatchCount: 0, lockedMatchCount: 0 };
  const confirmation = command && scheduleRegenerateConfirm(overview, command, counts);
  const generationButton = (entry: ScheduleButton, small = false) => <ScheduleGenerateButton entry={entry}
    small={small} onClick={button => { if (button.regenerate) setCommand(button.command); }} />;

  return <div className={styles.canvas} data-width={width}>
    <nav className={styles.controls} aria-label="樣本畫板">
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
              <StatusBadge semanticColor status={snapshot.matchCount === overview.matchCount ? 'lifecycle.gen' : 'lifecycle.draft'} />
            </div>
          </div>
          <div className={shell.account}>
            <Link href={SAMPLE} className={shell.accountLink} aria-label="回賽事列表"><Icon name="arrow-left" size={16} /><span className={shell.accountActionLabel}>回賽事列表</span></Link>
            <button type="button" className={shell.signOut} aria-label="登出"><Icon name="log-out" size={16} /><span className={shell.accountActionLabel}>登出</span></button>
          </div>
        </header></div>
        <FlowNavigation steps={buildOrganizerFlow(snapshot, selectedId)} active="generate"
          onBlocked={() => undefined} onToggleOverview={() => undefined} />
      </div>
      <div className={`${shell.workspace} ${shell.workspaceSplit} ${shell.workspaceSplitRow}`}>
        <DivisionRail scope="generate" snapshot={snapshot} currentDivisionId={selectedId} collapsed={collapsed}
          onToggleCollapse={() => setCollapsed(value => !value)} />
        <main className={shell.workspaceMain}>
          <ScheduleStepView tournamentId={snapshot.tournamentId} overview={overview} model={model} policy={<SamplePolicy />}
            reorderDisabled={false} onHelp={division => setHelpId(division.id)} onMove={() => undefined}
            renderButton={generationButton} renderRowButton={entry => generationButton(entry, true)} />
        </main>
      </div>
    </div>
    <ScheduleRegenerateDialog spec={confirmation} close={() => setCommand(null)} confirm={() => setCommand(null)} />
    <ScheduleFitDialog division={help} details={help?.overflow ? overflowDetails(help.overflow) : []}
      reasons={help ? ['單一循環 66 場，8 面場地已排滿'] : []} advice={help ? advice : []}
      pending={false} error={null} close={() => setHelpId(null)} />
  </div>;
}
