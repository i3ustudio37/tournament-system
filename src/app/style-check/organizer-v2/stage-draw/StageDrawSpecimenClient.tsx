'use client';

import { useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Icon } from '@/ds';
import { AppIdentity } from '@/components/AppIdentity';
import { StatusBadge } from '@/components/StatusBadge';
import { DivisionRail } from '@/app/(app)/t/[id]/DivisionRail';
import { FlowNavigation } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import shellStyles from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import { AwardPlacesBar } from '@/app/(app)/t/[id]/stages/AwardPlacesBar';
import { StagePlanEditor, type StageDrawPanelData } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { StagesView } from '@/app/(app)/t/[id]/stages/StagesView';
import type { StageSetupDrawData } from '@/app/(app)/t/[id]/stages/StageRedrawDialog';
import type { StageAdjustData } from '@/app/(app)/t/[id]/stages/StageAdjustDialog';
import type { DrawSnapshot, StageConfig } from '@/lib/engine';
import { buildOrganizerFlow, type OrganizerFlowSnapshot } from '@/lib/organizer-flow';
import { defaultStageConfig } from '@/lib/stages/config';
import type { StagePlanItem } from '@/lib/stages/stage-plan';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import styles from '../stage-editor/StageEditorSpecimen.module.css';

export type StageDrawSpecimenCase =
  | 'drawn'
  | 'drawn-single'
  | 'undrawn'
  | 'undrawn-confirmed'
  | 'stale'
  | 'all-no-draw'
  | 'swiss';

const TOURNAMENT_ID = '00000000-0000-4000-8000-000000000480';
const DIV_OPEN = '00000000-0000-4000-8000-000000000001';
const DIV_ALL_AGE = '00000000-0000-4000-8000-000000000002';
const DIV_U13 = '00000000-0000-4000-8000-000000000003';
const STAGE_1_ID = '20000000-0000-4000-8000-000000000001';
const STAGE_2_ID = '20000000-0000-4000-8000-000000000002';

const CASE_ITEMS: readonly { key: StageDrawSpecimenCase; label: string }[] = [
  { key: 'drawn', label: '525 已抽籤（8 組）' },
  { key: 'drawn-single', label: '527 已抽籤（單組 12 隊）' },
  { key: 'undrawn', label: '480 尚未抽籤＋名單未確認' },
  { key: 'undrawn-confirmed', label: '尚未抽籤（名單已確認）' },
  { key: 'stale', label: '名單異動需重抽' },
  { key: 'all-no-draw', label: '不用抽籤（單組不抽）' },
  { key: 'swiss', label: '瑞士制抽籤區' },
];

function makeTeams(count: number, prefix: string) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `team-${idx + 1}`,
    name: `${prefix}${String(idx + 1).padStart(2, '0')}`,
    org: idx % 3 === 0 ? '台北隊' : null,
    seed: idx + 1,
  }));
}

function buildDrawSpecimen(activeCase: StageDrawSpecimenCase): {
  divisionName: string;
  rosterCount: number;
  rosterConfirmed: boolean;
  teams: { id: string; name: string; org: string | null; seed: number | null }[];
  planStages: StagePlanItem[];
  drawPanel: StageDrawPanelData;
  redrawData?: StageSetupDrawData;
  adjustmentData?: StageAdjustData;
  awardValue: number | null;
} {
  if (activeCase === 'drawn-single') {
    const teams = makeTeams(12, 'U13-');
    const cfg: StageConfig = {
      ...defaultStageConfig('round_robin'),
      groupCount: 1,
      groupMethod: 'random',
      sameUnit: 'separate',
      time: { mode: 'timed', minutes: 40, extraEnds: 1, bufferMinutes: 10 },
      allowDraws: true,
      advanceCount: null,
    };
    const stage1: StageRecord = {
      id: STAGE_1_ID,
      divisionId: DIV_U13,
      stageOrder: 1,
      name: '循環賽',
      format: 'round_robin',
      status: 'active',
      config: cfg,
    };
    const draw: DrawSnapshot = {
      version: 1,
      kind: 'groups',
      method: 'random',
      sameUnit: 'separate',
      groupCount: 1,
      inputTeamIds: teams.map((t) => t.id),
      groups: [teams.map((t) => t.id)],
    };
    return {
      divisionName: 'U13',
      rosterCount: 12,
      rosterConfirmed: true,
      teams,
      planStages: [{ clientKey: STAGE_1_ID, existingStageId: STAGE_1_ID, name: '循環賽', config: cfg }],
      drawPanel: {
        stages: [stage1],
        teams,
        rows: [{ stage: stage1, entries: [], matches: [], draw, drawState: 'current' }],
      },
      redrawData: {
        stageId: STAGE_1_ID,
        stageOrder: 1,
        format: 'round_robin',
        entrantCount: 12,
        drawVersion: 1,
        snapshot: draw,
        teams: teams.map((t) => ({ id: t.id, name: t.name })),
        affectedStages: [],
        affectedMatchCount: 0,
        blockedMatchCount: 0,
        audits: [],
        beforeSchedule: { drawState: 'current' },
      },
      adjustmentData: {
        stageId: STAGE_1_ID,
        stageOrder: 1,
        drawVersion: 1,
        format: 'round_robin',
        snapshot: draw,
        teams,
        beforeSchedule: true,
      },
      awardValue: 3,
    };
  }

  if (activeCase === 'undrawn' || activeCase === 'undrawn-confirmed') {
    const teams = makeTeams(28, '全齡');
    const s1Cfg: StageConfig = {
      ...defaultStageConfig('group_double_elim'),
      groupCount: 7,
      advanceCount: 14,
      placementScope: 2,
      tieMode: 'playoff',
    };
    const s2Cfg: StageConfig = {
      ...defaultStageConfig('single_elim'),
      placementScope: 8,
      pairingRule: 'draw-v1',
      byeRule: 'draw',
      advanceCount: null,
    };
    const stage1: StageRecord = { id: STAGE_1_ID, divisionId: DIV_ALL_AGE, stageOrder: 1, name: '預賽', format: 'group_double_elim', status: 'active', config: s1Cfg };
    const stage2: StageRecord = { id: STAGE_2_ID, divisionId: DIV_ALL_AGE, stageOrder: 2, name: '決賽', format: 'single_elim', status: 'active', config: s2Cfg };
    return {
      divisionName: '全齡組',
      rosterCount: 28,
      rosterConfirmed: activeCase === 'undrawn-confirmed',
      teams,
      planStages: [
        { clientKey: STAGE_1_ID, existingStageId: STAGE_1_ID, name: '預賽', config: s1Cfg },
        { clientKey: STAGE_2_ID, existingStageId: STAGE_2_ID, name: '決賽', config: s2Cfg },
      ],
      drawPanel: {
        stages: [stage1, stage2],
        teams,
        rows: [
          { stage: stage1, entries: [], matches: [], drawState: 'none' },
          { stage: stage2, entries: [], matches: [] },
        ],
      },
      redrawData: {
        stageId: STAGE_1_ID,
        stageOrder: 1,
        format: 'group_double_elim',
        entrantCount: 28,
        drawVersion: null,
        snapshot: null,
        teams: teams.map((t) => ({ id: t.id, name: t.name })),
        affectedStages: [],
        affectedMatchCount: 0,
        blockedMatchCount: 0,
        audits: [],
        beforeSchedule: { drawState: 'none' },
      },
      awardValue: 8,
    };
  }

  if (activeCase === 'stale') {
    const teams = makeTeams(32, '公開');
    const s1Cfg: StageConfig = { ...defaultStageConfig('group_double_elim'), groupCount: 8, advanceCount: 16, placementScope: 2 };
    const s2Cfg: StageConfig = { ...defaultStageConfig('single_elim'), placementScope: 8, pairingRule: 'crossover-v1', advanceCount: null };
    const stage1: StageRecord = { id: STAGE_1_ID, divisionId: DIV_OPEN, stageOrder: 1, name: '預賽', format: 'group_double_elim', status: 'active', config: s1Cfg };
    const stage2: StageRecord = { id: STAGE_2_ID, divisionId: DIV_OPEN, stageOrder: 2, name: '決賽', format: 'single_elim', status: 'active', config: s2Cfg };
    return {
      divisionName: '公開組',
      rosterCount: 32,
      rosterConfirmed: true,
      teams,
      planStages: [
        { clientKey: STAGE_1_ID, existingStageId: STAGE_1_ID, name: '預賽', config: s1Cfg },
        { clientKey: STAGE_2_ID, existingStageId: STAGE_2_ID, name: '決賽', config: s2Cfg },
      ],
      drawPanel: {
        stages: [stage1, stage2],
        teams,
        rows: [
          { stage: stage1, entries: [], matches: [], drawState: 'stale' },
          { stage: stage2, entries: [], matches: [] },
        ],
      },
      redrawData: {
        stageId: STAGE_1_ID,
        stageOrder: 1,
        format: 'group_double_elim',
        entrantCount: 32,
        drawVersion: 1,
        snapshot: null,
        teams: teams.map((t) => ({ id: t.id, name: t.name })),
        affectedStages: [],
        affectedMatchCount: 0,
        blockedMatchCount: 0,
        audits: [],
        beforeSchedule: { drawState: 'stale' },
      },
      awardValue: 8,
    };
  }

  if (activeCase === 'all-no-draw') {
    const teams = makeTeams(8, '體驗');
    const cfg: StageConfig = {
      ...defaultStageConfig('round_robin'),
      groupCount: 1,
      advanceCount: null,
    };
    delete cfg.groupMethod;
    delete cfg.sameUnit;
    const stage1: StageRecord = { id: STAGE_1_ID, divisionId: DIV_OPEN, stageOrder: 1, name: '單循環體驗', format: 'round_robin', status: 'active', config: cfg };
    return {
      divisionName: '公開組',
      rosterCount: 8,
      rosterConfirmed: true,
      teams,
      planStages: [{ clientKey: STAGE_1_ID, existingStageId: STAGE_1_ID, name: '單循環體驗', config: cfg }],
      drawPanel: {
        stages: [stage1],
        teams,
        rows: [{ stage: stage1, entries: [], matches: [] }],
      },
      awardValue: 3,
    };
  }

  if (activeCase === 'swiss') {
    const teams = makeTeams(16, '公開');
    const cfg: StageConfig = { ...defaultStageConfig('swiss'), roundCount: 3, advanceCount: null };
    const stage1: StageRecord = { id: STAGE_1_ID, divisionId: DIV_OPEN, stageOrder: 1, name: '瑞士制公開賽', format: 'swiss', status: 'active', config: cfg };
    const swissMatches: MatchRecord[] = [
      {
        id: 'm1', stageId: STAGE_1_ID, matchKey: 'swiss:r1:m1', roundNo: 1, groupNo: null,
        teamAId: 'team-1', teamBId: 'team-2', scoreA: 13, scoreB: 9, matchNo: 1, courtNo: 1,
        scheduledAt: null, exactTime: false, conditional: false, status: 'done',
      },
      {
        id: 'm2', stageId: STAGE_1_ID, matchKey: 'swiss:r2:m1', roundNo: 2, groupNo: null,
        teamAId: 'team-1', teamBId: 'team-3', scoreA: null, scoreB: null, matchNo: 2, courtNo: 2,
        scheduledAt: null, exactTime: false, conditional: false, status: 'pending',
      },
    ];
    return {
      divisionName: '公開組',
      rosterCount: 16,
      rosterConfirmed: true,
      teams,
      planStages: [{ clientKey: STAGE_1_ID, existingStageId: STAGE_1_ID, name: '瑞士制公開賽', config: cfg }],
      drawPanel: {
        stages: [stage1],
        teams,
        rows: [{
          stage: stage1,
          entries: [],
          matches: swissMatches,
          swissPanel: (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>第 2 輪完成後可抽出第 3 輪配對</span>
            </div>
          ),
        }],
      },
      awardValue: 4,
    };
  }

  // Default: 'drawn' (525 8 groups + Stage 2 crossover)
  const teams = makeTeams(32, '公開');
  const s1Cfg: StageConfig = { ...defaultStageConfig('group_double_elim'), groupCount: 8, advanceCount: 16, placementScope: 2, tieMode: 'playoff' };
  const s2Cfg: StageConfig = { ...defaultStageConfig('single_elim'), placementScope: 8, pairingRule: 'crossover-v1', advanceCount: null };
  const stage1: StageRecord = { id: STAGE_1_ID, divisionId: DIV_OPEN, stageOrder: 1, name: '預賽', format: 'group_double_elim', status: 'active', config: s1Cfg };
  const stage2: StageRecord = { id: STAGE_2_ID, divisionId: DIV_OPEN, stageOrder: 2, name: '決賽', format: 'single_elim', status: 'active', config: s2Cfg };
  const groups = Array.from({ length: 8 }, (_, gIdx) =>
    teams.slice(gIdx * 4, gIdx * 4 + 4).map((t) => t.id),
  );
  const draw: DrawSnapshot = {
    version: 1,
    kind: 'group_double_elim',
    method: 'random',
    sameUnit: 'separate',
    groupCount: 8,
    inputTeamIds: teams.map((t) => t.id),
    groups,
    bracketOrders: groups,
  };
  return {
    divisionName: '公開組',
    rosterCount: 32,
    rosterConfirmed: true,
    teams,
    planStages: [
      { clientKey: STAGE_1_ID, existingStageId: STAGE_1_ID, name: '預賽', config: s1Cfg },
      { clientKey: STAGE_2_ID, existingStageId: STAGE_2_ID, name: '決賽', config: s2Cfg },
    ],
    drawPanel: {
      stages: [stage1, stage2],
      teams,
      rows: [
        { stage: stage1, entries: [], matches: [], draw, drawState: 'current' },
        { stage: stage2, entries: [], matches: [] },
      ],
    },
    redrawData: {
      stageId: STAGE_1_ID,
      stageOrder: 1,
      format: 'group_double_elim',
      entrantCount: 32,
      drawVersion: 1,
      snapshot: draw,
      teams: teams.map((t) => ({ id: t.id, name: t.name })),
      affectedStages: [],
      affectedMatchCount: 0,
      blockedMatchCount: 0,
      audits: [],
      beforeSchedule: { drawState: 'current' },
    },
    adjustmentData: {
      stageId: STAGE_1_ID,
      stageOrder: 1,
      drawVersion: 1,
      format: 'group_double_elim',
      snapshot: draw,
      teams,
      beforeSchedule: true,
    },
    awardValue: 8,
  };
}

export function StageDrawSpecimenClient({ activeCase }: { activeCase: StageDrawSpecimenCase }) {
  const [railCollapsed, setRailCollapsed] = useState(false);
  const hydrated = useSyncExternalStore(() => () => {}, () => true, () => false);
  const spec = buildDrawSpecimen(activeCase);

  const divisions: OrganizerFlowSnapshot['divisions'] = [
    { id: DIV_OPEN, divisionOrder: 1, name: '公開組', teamCount: 32, stageCount: 2, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: spec.rosterConfirmed },
    { id: DIV_ALL_AGE, divisionOrder: 2, name: '全齡組', teamCount: 28, stageCount: 2, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: false },
    { id: DIV_U13, divisionOrder: 3, name: 'U13', teamCount: 12, stageCount: 1, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: true },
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
  const steps = buildOrganizerFlow(flowSnapshot, DIV_OPEN);

  return (
    <div className={styles.page}>
      <div className={styles.banner}>
        <span className={styles.bannerTitle}>S09 C 抽籤區樣本（452 · 480 · 525–528）</span>
        <div className={styles.caseLinks}>
          {CASE_ITEMS.map((item) => (
            <Link
              key={item.key}
              href={`/style-check/organizer-v2/stage-draw?case=${item.key}`}
              className={`${styles.caseLink} ${activeCase === item.key ? styles.caseLinkActive : ''}`}
            >
              {item.label}
            </Link>
          ))}
        </div>
      </div>

      <div className={`${shellStyles.shell} ${styles.shell}`} data-hydrated={hydrated ? 'true' : undefined}>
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
                  72 隊
                </span>
                <StatusBadge semanticColor status="lifecycle.draft" />
              </div>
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
            currentDivisionId={DIV_OPEN}
            collapsed={railCollapsed}
            onToggleCollapse={() => setRailCollapsed((v) => !v)}
          />
          <main className={shellStyles.workspaceMain}>
            <StagesView
              tournament={{ id: TOURNAMENT_ID, name: '2026 星芽盃' }}
              division={{ id: DIV_OPEN, name: spec.divisionName }}
              divisions={flowSnapshot.divisions}
              stages={[]}
              teams={spec.teams.map((t) => ({ id: t.id, name: t.name }))}
              matches={[]}
              swissPanels={[]}
              renderSwissPanel={() => null}
              planner={(
                <StagePlanEditor
                  key={activeCase}
                  tournamentId={TOURNAMENT_ID}
                  divisionId={DIV_OPEN}
                  divisionName={spec.divisionName}
                  rosterCount={spec.rosterCount}
                  rosterConfirmed={spec.rosterConfirmed}
                  expectedRevision={1}
                  initialStages={spec.planStages}
                  drawPanel={spec.drawPanel}
                  redrawData={spec.redrawData}
                  adjustmentData={spec.adjustmentData}
                  awardSlot={{
                    stageId: '__specimen__',
                    node: (
                      <AwardPlacesBar
                        key={`${activeCase}-${spec.awardValue ?? 'none'}`}
                        tournamentId={TOURNAMENT_ID}
                        divisionId={DIV_OPEN}
                        initialValue={spec.awardValue}
                        teamCount={spec.rosterCount}
                        previewOnly
                      />
                    ),
                  }}
                  locked={false}
                  previewOnly
                />
              )}
            />
          </main>
        </div>
      </div>
    </div>
  );
}
