import type { StageConfig } from '@/lib/engine';

import { defaultStageConfig, LIMITS } from './config';
import type { StagePlanDraft, StagePlanItem } from './stage-plan';

export type StageTemplateId =
  | 'groups-round-robin-final'
  | 'groups-double-elim-final';

export interface StageTemplateMeta {
  id: StageTemplateId;
  label: string;
}

export const STAGE_TEMPLATES: readonly StageTemplateMeta[] = [
  {
    id: 'groups-round-robin-final',
    label: '預賽分組循環＋決賽單敗',
  },
  {
    id: 'groups-double-elim-final',
    label: '預賽分組雙敗＋決賽單敗',
  },
] as const;

export interface StageTemplateLayout {
  groupCount: number;
  advancePerGroup: 2;
  knockoutSize: number;
  minGroupSize: number | null;
  maxGroupSize: number | null;
}

const FALLBACK_GROUP_COUNT = 2;
const FALLBACK_KNOCKOUT_SIZE = 4;
const ADVANCE_PER_GROUP = 2 as const;
const TEMPLATE_MATCH_MINUTES = 40;
const TEMPLATE_FINAL_PLACEMENT_SCOPE = 4 as const;

/**
 * Derive default group count and knockout size K from team count:
 * K is the largest power of 2 <= (2/3) * N (at least 4), groupCount = K / 2,
 * capped at LIMITS.groups.max. Unknown or < 6 teams falls back to 2 groups -> 4.
 */
export function resolveStageTemplateLayout(
  rosterCount: number | null,
): StageTemplateLayout {
  if (
    rosterCount === null ||
    !Number.isSafeInteger(rosterCount) ||
    rosterCount < 6
  ) {
    const minGroupSize =
      rosterCount !== null && Number.isSafeInteger(rosterCount) && rosterCount >= 0
        ? Math.floor(rosterCount / FALLBACK_GROUP_COUNT)
        : null;
    const maxGroupSize =
      minGroupSize === null
        ? null
        : minGroupSize + (rosterCount! % FALLBACK_GROUP_COUNT > 0 ? 1 : 0);
    return {
      groupCount: FALLBACK_GROUP_COUNT,
      advancePerGroup: ADVANCE_PER_GROUP,
      knockoutSize: FALLBACK_KNOCKOUT_SIZE,
      minGroupSize,
      maxGroupSize,
    };
  }

  const maxQualifiers = Math.floor((rosterCount * 2) / 3);
  let knockoutSize = FALLBACK_KNOCKOUT_SIZE;
  while (
    knockoutSize * 2 <= maxQualifiers &&
    knockoutSize <= LIMITS.groups.max
  ) {
    knockoutSize *= 2;
  }
  const groupCount = Math.min(LIMITS.groups.max, knockoutSize / ADVANCE_PER_GROUP);
  const effectiveKnockoutSize = groupCount * ADVANCE_PER_GROUP;
  const minGroupSize = Math.floor(rosterCount / groupCount);
  const maxGroupSize = minGroupSize + (rosterCount % groupCount > 0 ? 1 : 0);

  return {
    groupCount,
    advancePerGroup: ADVANCE_PER_GROUP,
    knockoutSize: effectiveKnockoutSize,
    minGroupSize,
    maxGroupSize,
  };
}

function buildQualifyingConfig(
  format: 'round_robin' | 'group_double_elim',
  layout: StageTemplateLayout,
): StageConfig {
  const base = defaultStageConfig(format);
  const config: StageConfig = {
    ...base,
    time: { ...base.time, minutes: TEMPLATE_MATCH_MINUTES },
    groupCount: layout.groupCount,
    advanceCount: layout.knockoutSize,
    groupAdvanceCounts: Array.from(
      { length: layout.groupCount },
      () => layout.advancePerGroup,
    ),
  };
  delete config.finalRankingRule;
  return config;
}

function buildFinalConfig(): StageConfig {
  const base = defaultStageConfig('single_elim');
  return {
    ...base,
    time: { ...base.time, minutes: TEMPLATE_MATCH_MINUTES },
    placementScope: TEMPLATE_FINAL_PLACEMENT_SCOPE,
  };
}

/** Generate an editable StagePlanDraft for a preset template. */
export function createStageTemplateDraft(
  templateId: StageTemplateId,
  divisionId: string,
  expectedRevision: number,
  rosterCount: number | null,
): StagePlanDraft {
  const layout = resolveStageTemplateLayout(rosterCount);
  const qualifyingFormat =
    templateId === 'groups-round-robin-final' ? 'round_robin' : 'group_double_elim';

  const stages: StagePlanItem[] = [
    {
      clientKey: `${templateId}-qualifying`,
      existingStageId: null,
      name: '預賽',
      config: buildQualifyingConfig(qualifyingFormat, layout),
    },
    {
      clientKey: `${templateId}-final`,
      existingStageId: null,
      name: '決賽',
      config: buildFinalConfig(),
    },
  ];

  return { divisionId, expectedRevision, stages };
}

/** Plain-language one-line description for the template tile. */
export function describeStageTemplate(
  templateId: StageTemplateId,
  rosterCount: number | null,
): string {
  const isDoubleElim = templateId === 'groups-double-elim-final';
  if (
    rosterCount === null ||
    !Number.isSafeInteger(rosterCount) ||
    rosterCount < 6
  ) {
    return isDoubleElim
      ? '分組雙敗、每組取前兩名 → 單敗淘汰'
      : '分組循環、每組取前兩名 → 單敗淘汰';
  }

  const layout = resolveStageTemplateLayout(rosterCount);
  const perGroup =
    layout.minGroupSize === layout.maxGroupSize
      ? `${layout.minGroupSize} 隊`
      : `${layout.minGroupSize}–${layout.maxGroupSize} 隊`;
  const qualifyingVerb = isDoubleElim ? '打雙敗取 2' : '循環取 2';

  return `${rosterCount} 隊分 ${layout.groupCount} 組、每組 ${perGroup}${qualifyingVerb} → ${layout.knockoutSize} 強單敗淘汰`;
}

/** Plain-language one-line description for single round robin. */
export function describeRoundRobinOnly(rosterCount: number | null): string {
  if (
    rosterCount === null ||
    !Number.isSafeInteger(rosterCount) ||
    rosterCount < 2
  ) {
    return '每隊互打一次，依積分排名';
  }
  const matchCount = (rosterCount * (rosterCount - 1)) / 2;
  return `${rosterCount} 隊每隊互打一次，共 ${matchCount} 場，依積分排名`;
}
