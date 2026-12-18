'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Icon } from '@/ds';
import { AppIdentity } from '@/components/AppIdentity';
import { StatusBadge } from '@/components/StatusBadge';
import { DivisionRail } from '@/app/(app)/t/[id]/DivisionRail';
import { FlowNavigation } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import shellStyles from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import { StagePlanEditor } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { StagesView } from '@/app/(app)/t/[id]/stages/StagesView';
import {
  buildOrganizerFlow,
  type OrganizerFlowDivision,
  type OrganizerFlowSnapshot,
} from '@/lib/organizer-flow';
import styles from './StageTemplatesSpecimen.module.css';

export type StageTemplatesSpecimenCase = '12' | '32' | '14' | 'unknown' | 'custom';

const TOURNAMENT_ID = '00000000-0000-4000-8000-000000000474';
const DIV_OPEN = '00000000-0000-4000-8000-000000000001';
const DIV_ALL_AGE = '00000000-0000-4000-8000-000000000002';
const DIV_U13 = '00000000-0000-4000-8000-000000000003';

const CASE_ITEMS: readonly {
  key: StageTemplatesSpecimenCase;
  href: string;
  label: string;
}[] = [
  { key: '12', href: '/style-check/organizer-v2/stage-templates?n=12', label: 'n=12（4 組 3 隊）' },
  { key: '32', href: '/style-check/organizer-v2/stage-templates?n=32', label: 'n=32（8 組 4 隊）' },
  { key: '14', href: '/style-check/organizer-v2/stage-templates?n=14', label: 'n=14（每組 3–4 隊）' },
  { key: 'unknown', href: '/style-check/organizer-v2/stage-templates?n=', label: 'n=（隊數未知）' },
];

function subscribeRootTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  mq?.addEventListener?.('change', onChange);
  return () => {
    observer.disconnect();
    mq?.removeEventListener?.('change', onChange);
  };
}

function readRootTheme(): 'light' | 'dark' {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function StageTemplatesSpecimenClient({
  activeCase,
  rosterCount,
}: {
  activeCase: StageTemplatesSpecimenCase;
  rosterCount: number | null;
}) {
  const [themeOverride, setThemeOverride] = useState<'light' | 'dark' | null>(null);
  const systemTheme = useSyncExternalStore(subscribeRootTheme, readRootTheme, () => null);
  const effectiveTheme = themeOverride ?? systemTheme;
  const [railCollapsed, setRailCollapsed] = useState(false);

  useEffect(() => {
    if (themeOverride === null) return;
    const root = document.documentElement;
    const prev = root.dataset.theme;
    root.dataset.theme = themeOverride;
    return () => {
      if (prev === undefined) delete root.dataset.theme;
      else root.dataset.theme = prev;
    };
  }, [themeOverride]);

  const selectedCount = rosterCount ?? 0;
  const divisions: OrganizerFlowDivision[] = [
    {
      id: DIV_OPEN,
      divisionOrder: 1,
      name: '公開組',
      teamCount: 32,
      stageCount: 2,
      matchCount: 0,
      completedMatchCount: 0,
      resourcesReady: true,
      rosterConfirmed: true,
    },
    {
      id: DIV_ALL_AGE,
      divisionOrder: 2,
      name: '全齡組',
      teamCount: 28,
      stageCount: 2,
      matchCount: 0,
      completedMatchCount: 0,
      resourcesReady: true,
      rosterConfirmed: true,
    },
    {
      id: DIV_U13,
      divisionOrder: 3,
      name: 'U13',
      teamCount: selectedCount,
      stageCount: 0,
      matchCount: 0,
      completedMatchCount: 0,
      resourcesReady: true,
      rosterConfirmed: selectedCount > 0,
    },
  ];

  const flowSnapshot: OrganizerFlowSnapshot = {
    tournamentId: TOURNAMENT_ID,
    isPublic: false,
    hasTournamentName: true,
    eventDayCount: 2,
    courtCount: 8,
    matchCount: 0,
    completedMatchCount: 0,
    divisions,
  };

  const steps = buildOrganizerFlow(flowSnapshot, DIV_U13);
  const totalTeams = 32 + 28 + selectedCount;
  const teamsForView = Array.from({ length: selectedCount }, (_, index) => ({
    id: `team-${index + 1}`,
    name: `U13 ${String(index + 1).padStart(2, '0')}隊`,
  }));

  return (
    <div className={styles.page}>
      <div className={styles.banner}>
        <span className={styles.bannerTitle}>S08 賽制範本畫板樣本（474 上半）</span>
        <span>
          合成假資料 · {rosterCount === null ? '隊數未知' : `${rosterCount} 隊`} · 無資料庫連線
        </span>
        <div className={styles.caseLinks}>
          <button
            type="button"
            className={`${styles.caseLink}${themeOverride !== null ? ` ${styles.caseLinkActive}` : ''}`}
            onClick={() => setThemeOverride((effectiveTheme ?? 'light') === 'dark' ? 'light' : 'dark')}
          >
            {effectiveTheme === null ? '切換深色／淺色' : effectiveTheme === 'dark' ? '切換淺色' : '切換深色'}
          </button>
          {CASE_ITEMS.map((item) => (
            <Link
              key={item.key}
              href={item.href}
              className={`${styles.caseLink}${activeCase === item.key ? ` ${styles.caseLinkActive}` : ''}`}
            >
              {item.label}
            </Link>
          ))}
        </div>
      </div>

      <div className={`${shellStyles.shell} ${styles.shell}`}>
        <div className={shellStyles.chrome}>
          <header className={shellStyles.orgHeader}>
            <Link href="/style-check/organizer-v2" className={shellStyles.productLink}>
              <AppIdentity compact productName="" />
              <span className={shellStyles.productNameText} style={{ marginLeft: 8, fontWeight: 600, fontSize: 14 }}>
                賽事資訊
              </span>
            </Link>
            <div className={shellStyles.identity}>
              <h1 className={shellStyles.name}>2026 星芽盃</h1>
              <div className={shellStyles.meta}>
                <span className={shellStyles.metaItem}>
                  <Icon name="calendar" size={14} />
                  12/12（六）、12/13（日）
                </span>
                <span className={shellStyles.metaItem}>
                  <Icon name="users" size={14} />
                  {totalTeams} 隊
                </span>
                <StatusBadge semanticColor status="lifecycle.draft" />
              </div>
            </div>
            <div className={shellStyles.account}>
              <span className={shellStyles.accountLink}>
                <Icon name="arrow-left" size={16} />
                <span className={shellStyles.accountActionLabel}>回賽事列表</span>
              </span>
              <span className={shellStyles.signOut}>
                <Icon name="log-out" size={16} />
                <span className={shellStyles.accountActionLabel}>登出</span>
              </span>
            </div>
          </header>

          <FlowNavigation
            steps={steps}
            active="stages"
            onBlocked={() => {}}
            onToggleOverview={() => {}}
          />
        </div>

        <div className={`${shellStyles.workspace} ${shellStyles.workspaceSplit} ${shellStyles.workspaceSplitRow}`}>
          <DivisionRail
            scope="stages"
            snapshot={flowSnapshot}
            currentDivisionId={DIV_U13}
            collapsed={railCollapsed}
            onToggleCollapse={() => setRailCollapsed((value) => !value)}
          />
          <main className={shellStyles.workspaceMain}>
            <StagesView
              tournament={{ id: TOURNAMENT_ID, name: '2026 星芽盃' }}
              division={{ id: DIV_U13, name: 'U13' }}
              divisions={[
                { id: DIV_OPEN, name: '公開組' },
                { id: DIV_ALL_AGE, name: '全齡組' },
                { id: DIV_U13, name: 'U13' },
              ]}
              stages={[]}
              teams={teamsForView}
              matches={[]}
              swissPanels={[]}
              renderSwissPanel={() => null}
              planner={
                <StagePlanEditor
                  key={`${activeCase}-${rosterCount ?? 'unknown'}`}
                  tournamentId={TOURNAMENT_ID}
                  divisionId={DIV_U13}
                  divisionName="U13"
                  rosterCount={selectedCount}
                  rosterCountUnknown={rosterCount === null}
                  expectedRevision={1}
                  initialStages={[]}
                  locked={false}
                  previewOnly
                />
              }
            />
          </main>
        </div>
      </div>
    </div>
  );
}
