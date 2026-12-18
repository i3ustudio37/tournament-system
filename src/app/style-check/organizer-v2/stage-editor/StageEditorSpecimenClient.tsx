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
import { StagePlanEditor, type StagePlanEditorProps } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { StagesView } from '@/app/(app)/t/[id]/stages/StagesView';
import type { AutosaveStatus, StageEditorTab, SyncedChangeInfo } from '@/app/(app)/t/[id]/stages/stage-editor-model';
import type { StageConfig } from '@/lib/engine';
import { buildOrganizerFlow, type OrganizerFlowSnapshot } from '@/lib/organizer-flow';
import { defaultStageConfig } from '@/lib/stages/config';
import type { StagePlanItem } from '@/lib/stages/stage-plan';
import { createStageTemplateDraft } from '@/lib/stages/templates';
import type { DivisionQuickSetup } from '@/lib/tournaments/quick-setup-repository';
import styles from './StageEditorSpecimen.module.css';

export type StageEditorSpecimenCase =
  | 'template-empty'
  | 'template-filled'
  | 'template-menu'
  | 'template-expanded'
  | 'template-preview'
  | 'template-clear'
  | 'quick-recompute'
  | '475'
  | '476'
  | '477'
  | '478'
  | '479'
  | '481'
  | '525'
  | '526'
  | '527'
  | '528'
  | '528-collapsed'
  | '530'
  | 'custom'
  | 'unequal'
  | 'field-error'
  | 'three-stages'
  | 'four-stages'
  | 'long-names'
  | 'sync'
  | 'apply-menu'
  | 'apply-menu-one'
  | 'rr-ends'
  | 'ranking-help'
  | 'de-advanced'
  | 'swiss'
  | 'saved'
  | 'saving'
  | 'error'
  | 'invalid'
  | 'locked';

const TOURNAMENT_ID = '00000000-0000-4000-8000-000000000475';
const DIV_OPEN = '00000000-0000-4000-8000-000000000001';
const DIV_ALL_AGE = '00000000-0000-4000-8000-000000000002';
const DIV_U13 = '00000000-0000-4000-8000-000000000003';
const STAGE_1_ID = '10000000-0000-4000-8000-000000000001';
const STAGE_2_ID = '10000000-0000-4000-8000-000000000002';
const STAGE_3_ID = '10000000-0000-4000-8000-000000000003';
const STAGE_4_ID = '10000000-0000-4000-8000-000000000004';

const CASE_ITEMS: readonly { key: StageEditorSpecimenCase; label: string }[] = [
  { key: 'template-empty', label: '尚未選範本' },
  { key: 'template-filled', label: '已選範本' },
  { key: 'template-menu', label: '套用賽制選單' },
  { key: 'template-expanded', label: '展開更換範本' },
  { key: 'template-preview', label: '尚無隊伍預覽' },
  { key: 'template-clear', label: '清空確認' },
  { key: 'quick-recompute', label: '隊數修改提示' },
  { key: '525', label: '525 分組設定' },
  { key: '526', label: '526 淘汰進階' },
  { key: '527', label: '527 單階段' },
  { key: '528', label: '528 1024展開' },
  { key: '528-collapsed', label: '528 1024收起' },
  { key: '530', label: '530 兩欄樣態' },
  { key: 'custom', label: '自訂輸入' },
  { key: 'unequal', label: '各組分別晉級' },
  { key: 'field-error', label: '欄位錯誤' },
  { key: 'three-stages', label: '三階段' },
  { key: 'four-stages', label: '四階段換行' },
  { key: 'long-names', label: '長名稱' },
  { key: 'sync', label: '同步亮顯' },
  { key: 'apply-menu', label: '套用賽制選單（兩項）' },
  { key: 'apply-menu-one', label: '套用賽制選單（單項）' },
  { key: 'rr-ends', label: '循環賽計局＋平手' },
  { key: 'ranking-help', label: '星芽盃決賽' },
  { key: 'de-advanced', label: '雙敗最後進階' },
  { key: 'swiss', label: '瑞士制' },
  { key: '475', label: '475 流程總覽' },
  { key: '476', label: '476 階段編輯' },
  { key: '477', label: '477 進階設定' },
  { key: '478', label: '478 連動復原' },
  { key: '479', label: '479 單階段' },
  { key: '481', label: '481 摘要' },
  { key: 'saved', label: '底列·已儲存' },
  { key: 'saving', label: '底列·儲存中' },
  { key: 'error', label: '底列·無法儲存' },
  { key: 'invalid', label: '底列·待修正' },
  { key: 'locked', label: '已鎖定' },
];

function twoStageItems(): StagePlanItem[] {
  const s1Config: StageConfig = {
    ...defaultStageConfig('group_double_elim'),
    groupCount: 8,
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 45, extraEnds: 1, bufferMinutes: 10 },
    advanceCount: 16,
    placementScope: 2,
    tieMode: 'playoff',
  };
  const s2Config: StageConfig = {
    ...defaultStageConfig('single_elim'),
    pointsToWin: 13,
    time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    advanceCount: null,
    placementScope: 8,
    tieMode: 'tie',
    pairingRule: 'crossover-v1',
    finalRankingRule: 'bands-v1',
  };
  return [
    { clientKey: STAGE_1_ID, existingStageId: STAGE_1_ID, name: '預賽', config: s1Config },
    { clientKey: STAGE_2_ID, existingStageId: STAGE_2_ID, name: '決賽', config: s2Config },
  ];
}

function oneStageRrItems(): StagePlanItem[] {
  const rrConfig: StageConfig = {
    ...defaultStageConfig('round_robin'),
    groupCount: 1,
    pointsToWin: 11,
    allowDraws: true,
    time: { mode: 'timed', minutes: 40, extraEnds: 1, bufferMinutes: 10 },
    advanceCount: null,
  };
  return [
    { clientKey: STAGE_1_ID, existingStageId: STAGE_1_ID, name: '循環賽', config: rrConfig },
  ];
}

function invalidStageItems(): StagePlanItem[] {
  const badConfig: StageConfig = {
    ...defaultStageConfig('group_double_elim'),
    groupCount: 8,
    advanceCount: null,
  };
  return [
    { clientKey: STAGE_1_ID, existingStageId: STAGE_1_ID, name: '預賽', config: badConfig },
  ];
}

function threeStageItems(): StagePlanItem[] {
  return [
    {
      clientKey: STAGE_1_ID,
      existingStageId: STAGE_1_ID,
      name: '預賽',
      config: { ...defaultStageConfig('round_robin'), groupCount: 8, advanceCount: 16 },
    },
    {
      clientKey: STAGE_2_ID,
      existingStageId: STAGE_2_ID,
      name: '複賽',
      config: { ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: 8 },
    },
    {
      clientKey: STAGE_3_ID,
      existingStageId: STAGE_3_ID,
      name: '決賽',
      config: { ...defaultStageConfig('single_elim'), placementScope: 4, advanceCount: null },
    },
  ];
}

function fourStageItems(): StagePlanItem[] {
  return [
    {
      clientKey: STAGE_1_ID,
      existingStageId: STAGE_1_ID,
      name: '第一階段預賽',
      config: { ...defaultStageConfig('round_robin'), groupCount: 8, advanceCount: 16 },
    },
    {
      clientKey: STAGE_2_ID,
      existingStageId: STAGE_2_ID,
      name: '第二階段複賽',
      config: { ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: 8 },
    },
    {
      clientKey: STAGE_3_ID,
      existingStageId: STAGE_3_ID,
      name: '準決賽',
      config: { ...defaultStageConfig('round_robin'), groupCount: 2, advanceCount: 4 },
    },
    {
      clientKey: STAGE_4_ID,
      existingStageId: STAGE_4_ID,
      name: '總決賽',
      config: { ...defaultStageConfig('single_elim'), placementScope: 4, advanceCount: null },
    },
  ];
}

function buildCaseProps(activeCase: StageEditorSpecimenCase): {
  rosterCount: number;
  stages: StagePlanItem[];
  initialSelectedStageId?: string;
  initialTab: StageEditorTab;
  initialAdvancedOpen: boolean;
  initialSyncBanner: SyncedChangeInfo | null;
  initialAutosaveStatus: AutosaveStatus;
  initialApplyMenuOpen?: boolean;
  quickSetup?: DivisionQuickSetup;
  initialTemplatePanelOpen?: boolean;
  initialTemplateSelection?: StagePlanEditorProps['initialTemplateSelection'];
  initialTemplateConfirmation?: StagePlanEditorProps['initialTemplateConfirmation'];
  awardValue: number | null;
  locked: boolean;
  isPublished: boolean;
  eventStarted: boolean;
} {
  const baseTwo = twoStageItems();
  const baseSyncedPrev = twoStageItems();
  baseSyncedPrev[0] = {
    ...baseSyncedPrev[0],
    config: { ...baseSyncedPrev[0].config, advanceCount: 8 },
  };

  switch (activeCase) {
    case 'template-empty':
    case 'template-filled':
    case 'template-menu':
    case 'template-expanded':
    case 'template-preview':
    case 'template-clear':
    case 'quick-recompute': {
      const templateId = 'groups-double-elim-final';
      const preview = activeCase === 'template-preview';
      const recompute = activeCase === 'quick-recompute';
      const expanded = activeCase === 'template-expanded';
      const stages = !preview && activeCase !== 'template-empty'
        ? createStageTemplateDraft(templateId, DIV_OPEN, 1, 12).stages.map((stage, index) => {
            const id = index === 0 ? STAGE_1_ID : STAGE_2_ID;
            return { ...stage, clientKey: id, existingStageId: id };
          })
        : [];
      return {
        rosterCount: preview ? 0 : recompute ? 32 : 12,
        stages,
        ...(stages.length > 0 && !expanded ? { initialSelectedStageId: STAGE_1_ID } : {}),
        initialTemplatePanelOpen: expanded,
        initialTemplateSelection: stages.length > 0 && !recompute ? templateId : undefined,
        initialApplyMenuOpen: activeCase === 'template-menu',
        initialTemplateConfirmation: activeCase === 'template-clear'
          ? { kind: 'clear', serverImpact: true, impact: { revision: 1, clearedMatchCount: 28, clearedDrawStageIds: [STAGE_1_ID] } }
          : undefined,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: null,
        locked: false,
        isPublished: false,
        eventStarted: false,
        quickSetup: preview || recompute
          ? { divisionId: DIV_OPEN, templateId, estimatedTeamCount: 32, appliedTeamCount: recompute ? 12 : null }
          : undefined,
      };
    }
    case '525':
    case '528':
    case '528-collapsed':
      return {
        rosterCount: 32,
        stages: baseTwo,
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case '526':
      return {
        rosterCount: 32,
        stages: baseTwo,
        initialSelectedStageId: STAGE_2_ID,
        initialTab: 'setup',
        initialAdvancedOpen: true,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case '527':
      return {
        rosterCount: 12,
        stages: oneStageRrItems(),
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 3,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case '530': {
      const stages = twoStageItems();
      stages[0] = {
        ...stages[0],
        config: {
          ...stages[0].config,
          format: 'round_robin',
          groupCount: 4,
          advanceCount: 12,
          pointsToWin: 15,
          allowDraws: true,
        },
      };
      stages[1] = {
        ...stages[1],
        config: { ...stages[1].config, placementScope: 4 },
      };
      return {
        rosterCount: 24,
        stages,
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: true,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 4,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    }
    case 'custom': {
      const stages = twoStageItems();
      stages[0] = {
        ...stages[0],
        config: {
          ...stages[0].config,
          groupCount: 6,
          advanceCount: 18,
          pointsToWin: 15,
          time: { mode: 'timed', minutes: 55, extraEnds: 1, bufferMinutes: 10 },
        },
      };
      return {
        rosterCount: 24,
        stages,
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    }
    case 'unequal': {
      const stages = twoStageItems();
      stages[0] = {
        ...stages[0],
        config: {
          ...stages[0].config,
          format: 'round_robin',
          groupCount: 4,
          advanceCount: 9,
          groupAdvanceCounts: [3, 2, 2, 2],
        },
      };
      return {
        rosterCount: 24,
        stages,
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    }
    case 'field-error':
      return {
        rosterCount: 16,
        stages: [
          {
            clientKey: STAGE_1_ID,
            existingStageId: STAGE_1_ID,
            name: '預賽',
            config: {
              ...defaultStageConfig('round_robin'),
              groupCount: 8,
              advanceCount: 20,
              pointsToWin: 11,
            },
          },
          {
            clientKey: STAGE_2_ID,
            existingStageId: STAGE_2_ID,
            name: '決賽',
            config: { ...defaultStageConfig('single_elim'), placementScope: 4, advanceCount: null },
          },
        ],
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'dirty', issueCount: 1 },
        awardValue: null,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case 'three-stages':
      return {
        rosterCount: 32,
        stages: threeStageItems(),
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 4,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case 'four-stages':
      return {
        rosterCount: 32,
        stages: fourStageItems(),
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 4,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case 'long-names':
      return {
        rosterCount: 32,
        stages: [
          {
            clientKey: STAGE_1_ID,
            existingStageId: STAGE_1_ID,
            name: '全國公開甲組循環分組資格預賽第一階段',
            config: {
              ...defaultStageConfig('group_double_elim'),
              groupCount: 8,
              advanceCount: 16,
              time: { mode: 'timed', minutes: 55, extraEnds: 1, bufferMinutes: 10 },
            },
          },
          {
            clientKey: STAGE_2_ID,
            existingStageId: STAGE_2_ID,
            name: '全國公開甲組單敗淘汰決賽排名階段',
            config: {
              ...defaultStageConfig('double_elim'),
              placementScope: 8,
              advanceCount: null,
              grandFinal: 'reset',
            },
          },
        ],
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: true,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case 'sync':
      return {
        rosterCount: 32,
        stages: baseTwo,
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: {
          sourceStageKey: STAGE_1_ID,
          stageKeys: [STAGE_2_ID],
          fieldsByStage: { [STAGE_2_ID]: ['entrant', 'placementScope'] },
          message: '階段 2 已跟著改成 16 隊（原本 8 隊），可一次復原。',
          previousStages: baseSyncedPrev,
        },
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case 'apply-menu':
    case 'apply-menu-one':
      return {
        rosterCount: 32,
        stages: baseTwo,
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        initialApplyMenuOpen: true,
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case 'rr-ends':
      return {
        rosterCount: 16,
        stages: [
          {
            clientKey: STAGE_1_ID,
            existingStageId: STAGE_1_ID,
            name: '計局循環賽',
            config: {
              ...defaultStageConfig('round_robin'),
              groupCount: 2,
              advanceCount: 4,
              allowDraws: true,
              time: { mode: 'ends', endsLimit: 6, minutesPerEnd: 8, bufferMinutes: 10 },
            },
          },
          {
            clientKey: STAGE_2_ID,
            existingStageId: STAGE_2_ID,
            name: '決賽',
            config: { ...defaultStageConfig('single_elim'), placementScope: 4, advanceCount: null },
          },
        ],
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: true,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 4,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case 'ranking-help':
      return {
        rosterCount: 16,
        stages: [{
          clientKey: STAGE_1_ID,
          existingStageId: STAGE_1_ID,
          name: '決賽',
          config: { ...defaultStageConfig('single_elim'), placementScope: 4 },
        }],
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: true,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 4,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case 'de-advanced':
      return {
        rosterCount: 16,
        stages: [
          {
            clientKey: STAGE_1_ID,
            existingStageId: STAGE_1_ID,
            name: '預賽',
            config: { ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: 8 },
          },
          {
            clientKey: STAGE_2_ID,
            existingStageId: STAGE_2_ID,
            name: '雙敗決賽',
            config: {
              ...defaultStageConfig('double_elim'),
              placementScope: 4,
              grandFinal: 'reset',
              advanceCount: null,
            },
          },
        ],
        initialSelectedStageId: STAGE_2_ID,
        initialTab: 'setup',
        initialAdvancedOpen: true,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 4,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case 'swiss':
      return {
        rosterCount: 24,
        stages: [
          {
            clientKey: STAGE_1_ID,
            existingStageId: STAGE_1_ID,
            name: '瑞士制預賽',
            config: { ...defaultStageConfig('swiss'), pointsToWin: 13, advanceCount: 8 },
          },
          {
            clientKey: STAGE_2_ID,
            existingStageId: STAGE_2_ID,
            name: '淘汰決賽',
            config: { ...defaultStageConfig('single_elim'), placementScope: 4, advanceCount: null },
          },
        ],
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: true,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 4,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case '475':
      return {
        rosterCount: 32,
        stages: baseTwo,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case '476':
      return {
        rosterCount: 32,
        stages: baseTwo,
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case '477':
      return {
        rosterCount: 32,
        stages: baseTwo,
        initialSelectedStageId: STAGE_2_ID,
        initialTab: 'setup',
        initialAdvancedOpen: true,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case '478':
      return {
        rosterCount: 32,
        stages: baseTwo,
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: {
          sourceStageKey: STAGE_1_ID,
          stageKeys: [STAGE_2_ID],
          fieldsByStage: { [STAGE_2_ID]: ['entrant', 'placementScope'] },
          message: '階段 2 已跟著改成 16 隊（原本 8 隊），可一次復原。',
          previousStages: baseSyncedPrev,
        },
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case '479':
      return {
        rosterCount: 12,
        stages: oneStageRrItems(),
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 3,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case '481':
      return {
        rosterCount: 32,
        stages: baseTwo,
        initialTab: 'summary',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: null, clearedDrawCount: 0 },
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case 'saved':
      return {
        rosterCount: 32,
        stages: baseTwo,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saved', savedAt: Date.UTC(2026, 10, 22, 6, 30), clearedDrawCount: 0 },
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case 'saving':
      return {
        rosterCount: 32,
        stages: baseTwo,
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'saving' },
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case 'error':
      return {
        rosterCount: 32,
        stages: baseTwo,
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'error', message: '無法儲存階段設定，請重試。' },
        awardValue: 8,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case 'invalid':
      return {
        rosterCount: 32,
        stages: invalidStageItems(),
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'dirty', issueCount: 1 },
        awardValue: null,
        locked: false,
        isPublished: false,
        eventStarted: false,
      };
    case 'locked':
      return {
        rosterCount: 32,
        stages: baseTwo,
        initialSelectedStageId: STAGE_1_ID,
        initialTab: 'setup',
        initialAdvancedOpen: false,
        initialSyncBanner: null,
        initialAutosaveStatus: { kind: 'locked', reason: 'event_started' },
        awardValue: 8,
        locked: true,
        isPublished: false,
        eventStarted: true,
      };
  }
}

export function StageEditorSpecimenClient({ activeCase }: { activeCase: StageEditorSpecimenCase }) {
  const [dark, setDark] = useState(false);
  const [railByCase, setRailByCase] = useState<Partial<Record<StageEditorSpecimenCase, boolean>>>({});
  const railCollapsed = railByCase[activeCase] ?? (activeCase === '528-collapsed');
  const hydrated = useSyncExternalStore(() => () => {}, () => true, () => false);

  const spec = buildCaseProps(activeCase);
  const divisions: OrganizerFlowSnapshot['divisions'] = [
    { id: DIV_OPEN, divisionOrder: 1, name: '公開組', teamCount: spec.rosterCount, stageCount: spec.stages.length, matchCount: 55, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: true },
    { id: DIV_ALL_AGE, divisionOrder: 2, name: '全齡組', teamCount: 28, stageCount: 2, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: true },
    { id: DIV_U13, divisionOrder: 3, name: 'U13', teamCount: 12, stageCount: 1, matchCount: 0, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: true },
  ];
  const flowSnapshot: OrganizerFlowSnapshot = {
    tournamentId: TOURNAMENT_ID,
    isPublic: spec.isPublished,
    hasTournamentName: true,
    eventDayCount: 2,
    courtCount: 8,
    matchCount: 55,
    completedMatchCount: spec.eventStarted ? 1 : 0,
    divisions,
  };
  const steps = buildOrganizerFlow(flowSnapshot, DIV_OPEN);
  const totalTeams = spec.rosterCount + 40;
  const teams = Array.from({ length: spec.rosterCount }, (_, i) => ({
    id: `team-${i + 1}`,
    name: `公開${String(i + 1).padStart(2, '0')}`,
  }));

  return (
    <div className={styles.page} data-theme={dark ? 'dark' : undefined}>
      <div className={styles.banner}>
        <span className={styles.bannerTitle}>S09 B 賽制編輯畫面樣本（525–528 · 530 · 475–481）</span>
        <button
          type="button"
          className={styles.caseLink}
          aria-pressed={dark}
          onClick={() => setDark((value) => !value)}
        >
          <Icon name={dark ? 'sun' : 'moon'} size={14} />
          {dark ? '淺色' : '深色'}
        </button>
        <div className={styles.caseLinks}>
          {CASE_ITEMS.map((item) => (
            <Link
              key={item.key}
              href={`/style-check/organizer-v2/stage-editor?case=${item.key}`}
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
                  {totalTeams} 隊
                </span>
                <StatusBadge semanticColor status={spec.isPublished ? 'lifecycle.pub' : 'lifecycle.draft'} />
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
            onToggleCollapse={() =>
              setRailByCase((prev) => ({
                ...prev,
                [activeCase]: !(prev[activeCase] ?? (activeCase === '528-collapsed')),
              }))
            }
          />
          <main className={shellStyles.workspaceMain}>
            <StagesView
              tournament={{ id: TOURNAMENT_ID, name: '2026 星芽盃' }}
              division={{ id: DIV_OPEN, name: '公開組' }}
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
                  divisionId={DIV_OPEN}
                  divisionName="公開組"
                  rosterCount={spec.rosterCount}
                  expectedRevision={1}
                  initialStages={spec.stages}
                  initialSelectedStageId={spec.initialSelectedStageId}
                  initialTab={spec.initialTab}
                  initialAdvancedOpen={spec.initialAdvancedOpen}
                  initialSyncBanner={spec.initialSyncBanner}
                  initialAutosaveStatus={spec.initialAutosaveStatus}
                  initialApplyMenuOpen={spec.initialApplyMenuOpen}
                  initialTemplatePanelOpen={spec.initialTemplatePanelOpen}
                  initialTemplateSelection={spec.initialTemplateSelection}
                  initialTemplateConfirmation={spec.initialTemplateConfirmation}
                  quickSetup={spec.quickSetup}
                  onOpenCrossApply={activeCase === 'apply-menu-one' ? undefined : () => {}}
                  awardSlot={{
                    stageId: '__specimen__',
                    node: (
                      <AwardPlacesBar
                        key={`${activeCase}-${spec.awardValue ?? 'empty'}`}
                        tournamentId={TOURNAMENT_ID}
                        divisionId={DIV_OPEN}
                        initialValue={spec.awardValue}
                        teamCount={spec.rosterCount}
                        previewOnly
                      />
                    ),
                  }}
                  locked={spec.locked}
                  isPublished={spec.isPublished}
                  eventStarted={spec.eventStarted}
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
