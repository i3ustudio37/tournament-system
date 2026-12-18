'use client';

import { useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Icon } from '@/ds';
import { AppIdentity } from '@/components/AppIdentity';
import { StatusBadge } from '@/components/StatusBadge';
import { DivisionRail } from '@/app/(app)/t/[id]/DivisionRail';
import { FlowNavigation } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import shellStyles from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import { StagePlanEditor, type CrossApplyPendingState } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { StagesView } from '@/app/(app)/t/[id]/stages/StagesView';
import type { AutosaveStatus, CrossApplyDivisionOption } from '@/app/(app)/t/[id]/stages/stage-editor-model';
import type {
  applyStagePlanFromDivision,
  CrossApplyPreview,
  previewStagePlanFromDivision,
} from '@/app/(app)/t/[id]/stages/plan-actions';
import type { PlanBaseline } from '@/lib/stages/plan-baseline';
import type { StageConfig } from '@/lib/engine';
import { buildOrganizerFlow, type OrganizerFlowSnapshot } from '@/lib/organizer-flow';
import { defaultStageConfig } from '@/lib/stages/config';
import type { StagePlanItem } from '@/lib/stages/stage-plan';
import styles from '../stage-editor/StageEditorSpecimen.module.css';

export type StageCrossApplySpecimenCase =
  | 'menu-divisions'
  | 'menu-many-divisions'
  | 'confirm-sheet'
  | 'conflict'
  | 'invalid'
  | 'locked'
  | 'error'
  | 'empty-target';

const TOURNAMENT_ID = '00000000-0000-4000-8000-000000000494';
const DIV_OPEN = '00000000-0000-4000-8000-000000000001';
const DIV_ALL_AGE = '00000000-0000-4000-8000-000000000002';
const DIV_U13 = '00000000-0000-4000-8000-000000000003';
const DIV_EMPTY = '00000000-0000-4000-8000-000000000004';
const STAGE_U13_ID = '30000000-0000-4000-8000-000000000001';
const STAGE_OPEN_1_ID = '30000000-0000-4000-8000-000000000011';
const STAGE_OPEN_2_ID = '30000000-0000-4000-8000-000000000012';

const CASE_ITEMS: readonly { key: StageCrossApplySpecimenCase; label: string }[] = [
  { key: 'menu-divisions', label: '選單組別清單' },
  { key: 'menu-many-divisions', label: '選單 11 組可捲動' },
  { key: 'confirm-sheet', label: '494 套用確認（440 寬）' },
  { key: 'conflict', label: '狀態·衝突' },
  { key: 'invalid', label: '狀態·無法套用' },
  { key: 'locked', label: '狀態·已鎖定' },
  { key: 'error', label: '狀態·無法連線' },
  { key: 'empty-target', label: '空白目標組別' },
];

const OTHER_DIVISIONS: readonly CrossApplyDivisionOption[] = [
  { id: DIV_OPEN, name: '公開組', stageSummary: '預賽 → 決賽', hasStages: true },
  { id: DIV_ALL_AGE, name: '全齡組', stageSummary: '分組預賽 → 單敗決賽', hasStages: true },
  { id: DIV_EMPTY, name: '推廣組', stageSummary: '尚無階段', hasStages: false },
];

const MANY_DIVISIONS: readonly CrossApplyDivisionOption[] = [
  { id: DIV_OPEN, name: '公開甲組', stageSummary: '預賽 → 決賽', hasStages: true },
  { id: DIV_ALL_AGE, name: '公開乙組', stageSummary: '分組預賽 → 單敗決賽', hasStages: true },
  { id: '30000000-0000-4000-8000-000000000103', name: '全齡組', stageSummary: '分組循環 → 決賽', hasStages: true },
  { id: '30000000-0000-4000-8000-000000000104', name: '長青組', stageSummary: '單一循環', hasStages: true },
  { id: '30000000-0000-4000-8000-000000000105', name: '女子組', stageSummary: '分組雙敗 → 決賽', hasStages: true },
  { id: '30000000-0000-4000-8000-000000000106', name: '混雙組', stageSummary: '瑞士制 → 決賽', hasStages: true },
  { id: '30000000-0000-4000-8000-000000000107', name: 'U18 青少年組', stageSummary: '預賽 → 複賽 → 決賽', hasStages: true },
  { id: '30000000-0000-4000-8000-000000000108', name: 'U15 少年組', stageSummary: '單敗淘汰', hasStages: true },
  { id: '30000000-0000-4000-8000-000000000109', name: '社團體驗組', stageSummary: '分組循環', hasStages: true },
  { id: '30000000-0000-4000-8000-000000000110', name: '大專甲組', stageSummary: '預賽 → 決賽', hasStages: true },
  { id: DIV_EMPTY, name: '推廣組', stageSummary: '尚無階段', hasStages: false },
];

function samplePreview(): CrossApplyPreview {
  const s1: StageConfig = { ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: 8 };
  const s2: StageConfig = { ...defaultStageConfig('single_elim'), placementScope: 4, advanceCount: null };
  return {
    impact: { revision: 4, clearedMatchCount: 0, clearedDrawStageIds: [] },
    replacedStages: [{ name: '單一循環', format: 'round_robin' }],
    newStages: [
      { name: '預賽', format: 'round_robin', groupCount: 4, advanceCount: 8 },
      { name: '決賽', format: 'single_elim', groupCount: null, advanceCount: null },
    ],
    draft: {
      divisionId: DIV_U13,
      expectedRevision: 4,
      stages: [
        { clientKey: 'preview-1', existingStageId: null, name: '預賽', config: s1 },
        { clientKey: 'preview-2', existingStageId: null, name: '決賽', config: s2 },
      ],
    },
  };
}

export function StageCrossApplySpecimenClient({ activeCase }: { activeCase: StageCrossApplySpecimenCase }) {
  const [railCollapsed, setRailCollapsed] = useState(false);
  const hydrated = useSyncExternalStore(() => () => {}, () => true, () => false);

  const initialStages: StagePlanItem[] = activeCase === 'empty-target'
    ? []
    : [{
        clientKey: STAGE_U13_ID,
        existingStageId: STAGE_U13_ID,
        name: '單一循環',
        config: { ...defaultStageConfig('round_robin'), groupCount: 1, advanceCount: null },
      }];

  const baseline: PlanBaseline = {
    revision: 4,
    stages: initialStages.map((s, idx) => ({
      id: s.existingStageId ?? STAGE_U13_ID,
      order: idx + 1,
      name: s.name,
      format: s.config.format,
      config: s.config,
    })),
    matchCount: 0,
    currentDraws: [],
    rosterCount: 12,
  };

  const preview = samplePreview();
  const initialConfirm: CrossApplyPendingState | null =
    activeCase === 'confirm-sheet'
      ? {
          sourceDivisionId: DIV_OPEN,
          sourceDivisionName: '公開組',
          preview,
          error: null,
          inline: true,
        }
      : activeCase === 'invalid'
        ? {
            sourceDivisionId: DIV_OPEN,
            sourceDivisionName: '公開組',
            preview,
            error: '無法套用其他組別的賽制：有 1 項設定不符合U13目前條件。',
            inline: true,
          }
        : null;

  const initialAutosaveStatus: AutosaveStatus =
    activeCase === 'conflict'
      ? { kind: 'conflict', serverRevision: 5 }
      : activeCase === 'locked'
        ? { kind: 'locked', reason: 'published' }
        : { kind: 'saved', savedAt: null, clearedDrawCount: 0 };

  const initialCrossApplyNotice =
    activeCase === 'error'
      ? '無法預覽其他組別的賽制，請稍後再試。'
      : activeCase === 'locked'
        ? '無法套用其他組別的賽制：賽事已發布。'
        : null;

  const mockPreview: typeof previewStagePlanFromDivision = async () => ({
    status: 'preview',
    preview: samplePreview(),
  });

  const mockApply: typeof applyStagePlanFromDivision = async () => ({
    status: 'saved',
    baseline: {
      revision: 5,
      stages: [
        { id: STAGE_OPEN_1_ID, order: 1, name: '預賽', format: 'round_robin', config: preview.draft.stages[0].config },
        { id: STAGE_OPEN_2_ID, order: 2, name: '決賽', format: 'single_elim', config: preview.draft.stages[1].config },
      ],
      matchCount: 0,
      currentDraws: [],
      rosterCount: 12,
    },
    clearedMatchCount: 0,
    clearedDrawStageIds: [],
  });

  const divisions: OrganizerFlowSnapshot['divisions'] = [
    { id: DIV_OPEN, divisionOrder: 1, name: '公開組', teamCount: 32, stageCount: 2, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: true },
    { id: DIV_ALL_AGE, divisionOrder: 2, name: '全齡組', teamCount: 28, stageCount: 2, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: true },
    { id: DIV_U13, divisionOrder: 3, name: 'U13', teamCount: 12, stageCount: initialStages.length, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: true },
  ];
  const flowSnapshot: OrganizerFlowSnapshot = {
    tournamentId: TOURNAMENT_ID,
    isPublic: activeCase === 'locked',
    hasTournamentName: true,
    eventDayCount: 2,
    courtCount: 8,
    matchCount: 0,
    completedMatchCount: 0,
    divisions,
  };
  const steps = buildOrganizerFlow(flowSnapshot, DIV_U13);
  const teams = Array.from({ length: 12 }, (_, idx) => ({ id: `t-${idx + 1}`, name: `U13-${idx + 1}` }));

  return (
    <div className={styles.page}>
      <div className={styles.banner}>
        <span className={styles.bannerTitle}>S09 C 跨組套用樣本（474 · 494）</span>
        <div className={styles.caseLinks}>
          {CASE_ITEMS.map((item) => (
            <Link
              key={item.key}
              href={`/style-check/organizer-v2/stage-cross-apply?case=${item.key}`}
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
                <StatusBadge semanticColor status={activeCase === 'locked' ? 'lifecycle.pub' : 'lifecycle.draft'} />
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
            currentDivisionId={DIV_U13}
            collapsed={railCollapsed}
            onToggleCollapse={() => setRailCollapsed((v) => !v)}
          />
          <main className={shellStyles.workspaceMain}>
            <StagesView
              tournament={{ id: TOURNAMENT_ID, name: '2026 星芽盃' }}
              division={{ id: DIV_U13, name: 'U13' }}
              divisions={flowSnapshot.divisions}
              stages={[]}
              teams={teams}
              matches={[]}
              swissPanels={[]}
              renderSwissPanel={() => null}
              planner={(
                <StagePlanEditor
                  key={activeCase}
                  tournamentId={TOURNAMENT_ID}
                  divisionId={DIV_U13}
                  divisionName="U13"
                  rosterCount={12}
                  expectedRevision={4}
                  baseline={baseline}
                  initialStages={initialStages}
                  crossApplyDivisions={activeCase === 'menu-many-divisions' ? MANY_DIVISIONS : OTHER_DIVISIONS}
                  previewCrossApplyAction={mockPreview}
                  applyCrossApplyAction={mockApply}
                  initialApplyMenuOpen={activeCase === 'menu-divisions' || activeCase === 'menu-many-divisions' || activeCase === 'empty-target'}
                  initialApplyMenuView={activeCase === 'menu-divisions' || activeCase === 'menu-many-divisions' || activeCase === 'empty-target' ? 'divisions' : 'root'}
                  initialCrossApplyConfirm={initialConfirm}
                  initialCrossApplyNotice={initialCrossApplyNotice}
                  initialAutosaveStatus={initialAutosaveStatus}
                  locked={activeCase === 'locked'}
                  isPublished={activeCase === 'locked'}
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
