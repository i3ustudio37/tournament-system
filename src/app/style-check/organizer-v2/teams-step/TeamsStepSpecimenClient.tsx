'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Icon } from '@/ds';
import { AppIdentity } from '@/components/AppIdentity';
import { StatusBadge } from '@/components/StatusBadge';
import { DivisionRail } from '@/app/(app)/t/[id]/DivisionRail';
import { FlowNavigation } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import shellStyles from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import { TeamsStepWorkspace } from '@/app/(app)/t/[id]/teams/TeamsStepWorkspace';
import type {
  ImportPreviewState,
  PastePreviewState,
  PasteWriteState,
  TeamWriteState,
} from '@/app/(app)/t/[id]/teams/actions';
import type { EditableTeam } from '@/app/(app)/t/[id]/teams/TeamDialog';
import {
  buildOrganizerFlow,
  nextStepForDivisionStep,
  type OrganizerFlowDivision,
  type OrganizerFlowSnapshot,
} from '@/lib/organizer-flow';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import type { RosterConfirmationActionState } from '@/lib/teams/roster-confirmation';
import styles from './TeamsStepSpecimen.module.css';

export type TeamsStepSpecimenCase = '450' | '450c' | '451' | '457' | 'unreadable' | 'extreme';

const TOURNAMENT_ID = '00000000-0000-4000-8000-000000000450';
const DIV_OPEN = '00000000-0000-4000-8000-000000000001';
const DIV_ALL_AGE = '00000000-0000-4000-8000-000000000002';
const DIV_U13 = '00000000-0000-4000-8000-000000000003';

const CASE_ITEMS: readonly { key: TeamsStepSpecimenCase; label: string }[] = [
  { key: '450', label: '450 名單未確認' },
  { key: '450c', label: '450c 已確認' },
  { key: '451', label: '451 空組別' },
  { key: '457', label: '457 最後一組提示' },
  { key: 'unreadable', label: 'unreadable 退回' },
];

function buildSampleTeams(prefix: string, count: number): EditableTeam[] {
  return Array.from({ length: count }, (_, idx) => {
    const num = idx + 1;
    const padded = String(num).padStart(2, '0');
    return {
      id: `team-${prefix}-${num}`,
      teamNo: num,
      name: `${prefix}${padded}隊`,
      org: num === 1 ? '雲光市滾球運動協會' : null,
      seed: num <= 2 ? num : null,
      ...EMPTY_TEAM_STAFF,
      ...(num === 1 ? { leader: '風虹君', member1: '風松君', member2: '海葉君' } : {}),
    };
  });
}

const SAMPLE_TEAMS_ALL_AGE = buildSampleTeams('全齡', 28);
const SAMPLE_TEAMS_U13 = buildSampleTeams('U13 ', 12);

function initialSpecimenCase(activeCase: TeamsStepSpecimenCase): {
  selectedDivisionId: string;
  divisions: OrganizerFlowDivision[];
  readable: boolean;
  teams: EditableTeam[];
  totalTournamentTeamCount: number;
} {
  if (activeCase === 'extreme') {
    const teams = buildSampleTeams('城市聯盟', 64);
    teams[0] = { ...teams[0], name: '星松社區聯隊暨年度區域公開錦標賽代表隊' };
    teams[1] = { ...teams[1], name: '國際滾球友誼交流聯隊'.repeat(8).slice(0, 80) };
    return {
      selectedDivisionId: DIV_ALL_AGE,
      readable: true,
      teams,
      totalTournamentTeamCount: teams.length,
      divisions: [
        { id: DIV_ALL_AGE, divisionOrder: 1, name: '星青青芽體育社公開交流組'.repeat(6), teamCount: teams.length, stageCount: 0, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: false },
        { id: DIV_U13, divisionOrder: 2, name: '青少年交流組', teamCount: 0, stageCount: 0, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: false },
      ],
    };
  }

  if (activeCase === '451') {
    return {
      selectedDivisionId: DIV_U13,
      readable: true,
      teams: [],
      totalTournamentTeamCount: 60,
      divisions: [
        { id: DIV_OPEN, divisionOrder: 1, name: '公開組', teamCount: 32, stageCount: 0, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: true },
        { id: DIV_U13, divisionOrder: 2, name: 'U13', teamCount: 0, stageCount: 0, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: false },
        { id: DIV_ALL_AGE, divisionOrder: 3, name: '全齡組', teamCount: 28, stageCount: 0, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: false },
      ],
    };
  }

  if (activeCase === '457') {
    return {
      selectedDivisionId: DIV_U13,
      readable: true,
      teams: SAMPLE_TEAMS_U13,
      totalTournamentTeamCount: 72,
      divisions: [
        { id: DIV_OPEN, divisionOrder: 1, name: '公開組', teamCount: 32, stageCount: 0, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: true },
        { id: DIV_ALL_AGE, divisionOrder: 2, name: '全齡組', teamCount: 28, stageCount: 0, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: false },
        { id: DIV_U13, divisionOrder: 3, name: 'U13', teamCount: 12, stageCount: 0, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: true },
      ],
    };
  }

  if (activeCase === 'unreadable') {
    return {
      selectedDivisionId: DIV_ALL_AGE,
      readable: false,
      teams: SAMPLE_TEAMS_ALL_AGE,
      totalTournamentTeamCount: 60,
      divisions: [
        { id: DIV_OPEN, divisionOrder: 1, name: '公開組', teamCount: 32, stageCount: 0, matchCount: 0, completedMatchCount: 0, resourcesReady: true },
        { id: DIV_ALL_AGE, divisionOrder: 2, name: '全齡組', teamCount: 28, stageCount: 0, matchCount: 0, completedMatchCount: 0, resourcesReady: true },
        { id: DIV_U13, divisionOrder: 3, name: 'U13', teamCount: 0, stageCount: 0, matchCount: 0, completedMatchCount: 0, resourcesReady: true },
      ],
    };
  }

  const allAgeConfirmed = activeCase === '450c';
  return {
    selectedDivisionId: DIV_ALL_AGE,
    readable: true,
    teams: SAMPLE_TEAMS_ALL_AGE,
    totalTournamentTeamCount: 60,
    divisions: [
      { id: DIV_OPEN, divisionOrder: 1, name: '公開組', teamCount: 32, stageCount: 0, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: true },
      { id: DIV_ALL_AGE, divisionOrder: 2, name: '全齡組', teamCount: 28, stageCount: 0, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: allAgeConfirmed },
      { id: DIV_U13, divisionOrder: 3, name: 'U13', teamCount: 0, stageCount: 0, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: false },
    ],
  };
}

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

async function noopWrite(): Promise<TeamWriteState> {
  return { error: null, savedAt: Date.now(), imported: 0 };
}

async function noopPastePreview(): Promise<PastePreviewState> {
  return { error: '樣本模式不連線資料庫。', preview: null, blocked: null, at: Date.now() };
}

async function noopPasteWrite(): Promise<PasteWriteState> {
  return { error: '樣本模式不連線資料庫。', savedAt: null, imported: 0, preview: null, blocked: null };
}

async function noopImportPreview(): Promise<ImportPreviewState> {
  return { error: '樣本模式不連線資料庫。', preview: null, blocked: null, at: Date.now() };
}

export function TeamsStepSpecimenClient({ activeCase }: { activeCase: TeamsStepSpecimenCase }) {
  const [themeOverride, setThemeOverride] = useState<'light' | 'dark' | null>(null);
  const systemTheme = useSyncExternalStore(subscribeRootTheme, readRootTheme, () => null);
  const effectiveTheme = themeOverride ?? systemTheme;
  const [railCollapsed, setRailCollapsed] = useState(false);

  const spec = initialSpecimenCase(activeCase);
  const [confirmedOverride, setConfirmedOverride] = useState<Record<string, boolean>>({});
  const [prevCase, setPrevCase] = useState(activeCase);
  if (prevCase !== activeCase) {
    setPrevCase(activeCase);
    setConfirmedOverride({});
  }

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

  const divisions = spec.divisions.map((div) => {
    if (!spec.readable) return div;
    const overridden = confirmedOverride[div.id];
    return overridden === undefined ? div : { ...div, rosterConfirmed: overridden };
  });

  const flowSnapshot: OrganizerFlowSnapshot = {
    tournamentId: TOURNAMENT_ID,
    isPublic: false,
    hasTournamentName: true,
    rosterConfirmationReadable: spec.readable,
    eventDayCount: 2,
    courtCount: 8,
    matchCount: 0,
    completedMatchCount: 0,
    divisions,
  };

  const selectedDivision = divisions.find((d) => d.id === spec.selectedDivisionId) ?? divisions[0];
  const steps = buildOrganizerFlow(flowSnapshot, selectedDivision.id);
  const nextTarget = nextStepForDivisionStep(
    'teams',
    TOURNAMENT_ID,
    divisions,
    selectedDivision.id,
    { rosterConfirmationReadable: spec.readable },
  );

  async function handleSpecimenConfirm(
    _prev: RosterConfirmationActionState,
    formData: FormData,
  ): Promise<RosterConfirmationActionState> {
    const nextConfirmed = formData.get('confirmed') === 'true';
    setConfirmedOverride((current) => ({ ...current, [selectedDivision.id]: nextConfirmed }));
    return { error: null, savedAt: Date.now(), confirmed: nextConfirmed };
  }

  return (
    <div className={styles.page}>
      <div className={styles.banner}>
        <span className={styles.bannerTitle}>S07 隊伍步驟畫板樣本</span>
        <span>合成假資料 · 無資料庫連線</span>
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
              href={`/style-check/organizer-v2/teams-step?case=${item.key}`}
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
              <h1 className={shellStyles.name}>{activeCase === 'extreme' ? '2026 星松社區聯隊暨年度區域公開錦標賽' : '2026 星芽盃'}</h1>
              <div className={shellStyles.meta}>
                <span className={shellStyles.metaItem}>
                  <Icon name="calendar" size={14} />
                  12/12（六）、12/13（日）
                </span>
                <span className={shellStyles.metaItem}>
                  <Icon name="users" size={14} />
                  {spec.totalTournamentTeamCount} 隊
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
            active="teams"
            onBlocked={() => {}}
            onToggleOverview={() => {}}
          />
        </div>

        <div className={`${shellStyles.workspace} ${shellStyles.workspaceSplit} ${shellStyles.workspaceSplitRow}`}>
          <DivisionRail
            scope="teams"
            snapshot={flowSnapshot}
            currentDivisionId={selectedDivision.id}
            collapsed={railCollapsed}
            onToggleCollapse={() => setRailCollapsed((value) => !value)}
          />
          <main className={shellStyles.workspaceMain}>
            <TeamsStepWorkspace
              key={activeCase}
              tournamentId={TOURNAMENT_ID}
              division={{
                id: selectedDivision.id,
                name: selectedDivision.name,
                stageCount: selectedDivision.stageCount,
              }}
              teams={spec.teams}
              totalTournamentTeamCount={spec.totalTournamentTeamCount}
              divisionsWithStages={[]}
              overCap={null}
              atLimit={false}
              isPublished={false}
              rosterConfirmed={selectedDivision.rosterConfirmed === true}
              rosterConfirmationReadable={spec.readable}
              nextTarget={nextTarget}
              confirmActionFn={handleSpecimenConfirm}
              addActionFn={noopWrite}
              editActionFn={noopWrite}
              removeActionFn={noopWrite}
              pastePreviewFn={noopPastePreview}
              pasteConfirmFn={noopPasteWrite}
              excelPreviewFn={noopImportPreview}
              excelConfirmFn={noopWrite}
              specimenMode
            />
          </main>
        </div>
      </div>
    </div>
  );
}
