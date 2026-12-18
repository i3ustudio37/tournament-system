'use client';

import Link from 'next/link';
import { useState, useSyncExternalStore } from 'react';
import { AppIdentity } from '@/components/AppIdentity';
import { StatusBadge } from '@/components/StatusBadge';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Icon } from '@/ds';
import { DivisionRail } from '@/app/(app)/t/[id]/DivisionRail';
import { FlowNavigation } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import { ScheduleInspection } from '@/app/(app)/t/[id]/schedule-step/ScheduleInspection';
import { ScheduleRegenerateDialog } from '@/app/(app)/t/[id]/schedule-step/ScheduleDialogs';
import { BlockedLockedMatches } from '@/app/(app)/t/[id]/schedule-step/ScheduleEditControls';
import { ScheduleGenerateButton } from '@/app/(app)/t/[id]/schedule-step/ScheduleOrder';
import { buildOrganizerFlow } from '@/lib/organizer-flow';
import { schedulePanelModel } from '@/lib/stages/generate-panel-model';
import shell from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import styles from '../schedule-step/Specimen.module.css';
import { states, type scheduleEditSample } from './fixtures';

const PATH = '/style-check/organizer-v2/schedule-edit';

function subscribe(resize: () => void) {
  window.addEventListener('resize', resize);
  return () => window.removeEventListener('resize', resize);
}

export function ScheduleEditSpecimen({ state, width, sample }: {
  state: string; width?: '1440' | '1024'; sample: ReturnType<typeof scheduleEditSample>;
}) {
  const { rail, schedule, query, data, model, preview, confirmation, blocked, overview, conflicts } = sample;
  const [confirm, setConfirm] = useState(confirmation);
  const [override, setOverride] = useState<boolean | null>(null);
  const actualWidth = useSyncExternalStore(subscribe, () => innerWidth, () => 1440);
  const collapsed = override ?? ((width ? Number(width) : actualWidth) < 1280);
  const { view, divisionId } = query;
  const selected = overview.divisions.find(division => division.id === divisionId);
  const generate = schedulePanelModel(overview, rail.tournamentId, divisionId, { isPublished: false });
  const mapHref = (href: string) => {
    const params = new URLSearchParams(href.split('?')[1]);
    const next = params.get('view');
    const nextState = next === 'list' && view !== 'list' ? '508' : next === 'table' && view === 'list' ? 'edit' : state;
    const day = params.get('day');
    return `${PATH}?state=${nextState}${width ? `&width=${width}` : ''}${day ? `&day=${day}` : ''}`;
  };

  return <div className={styles.canvas} data-width={width}>
    <nav className={styles.controls} aria-label="樣本畫板">
      {states.map(([value, label]) => <Link key={value} href={`${PATH}?state=${value}${width ? `&width=${width}` : ''}`}
        aria-current={state === value ? 'page' : undefined}>{label}</Link>)}
      {(['1440', '1024'] as const).map(value => <Link key={value} href={`${PATH}?state=${state}&width=${value}`}
        aria-current={width === value ? 'page' : undefined}>{value}</Link>)}
    </nav>
    <div className={shell.shell}>
      <div className={shell.chrome}>
        <div className={shell.header}><header className={shell.orgHeader}>
          <Link className={shell.productLink} href={PATH}><AppIdentity compact productName="" /><b className={shell.productNameText}>賽事資訊</b></Link>
          <div className={shell.identity}><h1 className={shell.name}>2026 星芽盃</h1>
            <div className={shell.meta}>
              <span className={shell.metaItem}><Icon name="calendar" size={14} />12/12（六）、12/13（日）</span>
              <span className={shell.metaItem}><Icon name="users" size={14} />76 隊</span>
              <StatusBadge semanticColor status="lifecycle.gen" />
            </div>
          </div>
          <div className={shell.account}>
            <Link href={PATH} className={shell.accountLink} aria-label="回賽事列表"><Icon name="arrow-left" size={16} /><span className={shell.accountActionLabel}>回賽事列表</span></Link>
            <ThemeToggle />
            <button type="button" className={shell.signOut} aria-label="登出"><Icon name="log-out" size={16} /><span className={shell.accountActionLabel}>登出</span></button>
          </div>
        </header></div>
        <FlowNavigation steps={buildOrganizerFlow(rail, divisionId)} active="generate"
          onBlocked={() => undefined} onToggleOverview={() => undefined} />
      </div>
      <div className={`${shell.workspace} ${shell.workspaceSplit} ${shell.workspaceSplitRow}`}>
        <DivisionRail scope="generate" snapshot={rail} currentDivisionId={divisionId} collapsed={collapsed}
          scheduleConflicts={conflicts}
          mapGenerateHref={mapHref} generateView={view} onToggleCollapse={() => setOverride(!collapsed)} />
        <main className={shell.workspaceMain}>
          <ScheduleInspection tournamentId={rail.tournamentId} name={selected?.name ?? '全部組別'}
            count={selected?.matchCount ?? overview.matchCount} query={{ ...query, view: view === 'list' ? 'list' : 'table' }}
            days={schedule.days} data={data} editModel={model} editRevision={1} editPreview={preview}
            print={<span hidden />} generated empty="尚未產生" mapHref={mapHref}
            feedback={blocked.length > 0 && <BlockedLockedMatches matches={blocked} />}
            regenerate={generate.regenerate && <ScheduleGenerateButton small entry={generate.regenerate} onClick={() => setConfirm(confirmation)} />}
            footer={{ status: `已產生 · ${selected?.matchCount ?? overview.matchCount} 場`, href: PATH, label: '發布' }} />
          <ScheduleRegenerateDialog spec={confirm} close={() => setConfirm(null)} confirm={() => setConfirm(null)} />
        </main>
      </div>
    </div>
  </div>;
}
