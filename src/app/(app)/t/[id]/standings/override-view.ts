/**
 * 主辦方調整 (#168 S1): what the standings page shows for the adjustments of
 * one source stage — the list with the records applied, the replacements each
 * team may be given, and the recorded adjustments with their reasons.
 *
 * Pure: the page reads the data, this shapes it for `AdvancePanel`.
 */

import {
  applyAdvancementOverrides,
  describeCandidate,
  replacementCandidates,
  type AdvancementCandidate,
  type AdvancementOverride,
  type AdvancementPlan,
} from '@/lib/stages/advance';
import {
  ADVANCEMENT_OVERRIDE_KIND_LABELS,
  latestOverrideReason,
  type AdvancementOverrideAudit,
} from '@/lib/stages/advancement-override-records';
import type { StageRecord } from '@/lib/stages/types';

import type { AdvanceAdjustment, AdvanceQualifier } from './AdvancePanel';
import type { OverrideTarget } from './AdvancementOverrideDialog';
import { reverseOverrides } from './override-model';

const TIME_FORMAT = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** The plan with the records applied: the qualifiers swapped, a missing seat blocking. */
export function planWithOverrides(
  plan: AdvancementPlan,
  records: readonly AdvancementOverride[],
  teamNames: ReadonlyMap<string, string>,
): { plan: AdvancementPlan; applied: ReturnType<typeof applyAdvancementOverrides> } {
  const applied = applyAdvancementOverrides(
    { order: plan.qualified.map((candidate) => candidate.teamId), qualifiers: plan.qualified },
    records,
    teamNames,
  );

  return {
    applied,
    plan: records.length === 0
      ? plan
      : { ...plan, qualified: applied.qualifiers, blockedReason: plan.blockedReason ?? applied.blockedReason },
  };
}

export interface OverrideViewInput {
  source: Pick<StageRecord, 'id' | 'config'>;
  target: Pick<StageRecord, 'name' | 'config'>;
  /** The plan before any record is applied. */
  plan: AdvancementPlan;
  records: readonly AdvancementOverride[];
  audits: readonly AdvancementOverrideAudit[];
  teamNames: ReadonlyMap<string, string>;
  groupLabel: (groupNo: number) => string;
  /** The source stage's complete finishing order. */
  sourceStandings: readonly AdvancementCandidate[];
  /** Best-next fillers of the receiving stage's current draw. */
  fillerTeamIds: readonly string[];
  /** Teams the receiving stage holds now. */
  advancedTeamIds: readonly string[];
  receivingStageStarted: boolean;
}

export interface OverrideView {
  plan: AdvancementPlan;
  qualified: AdvanceQualifier[];
  adjustments: AdvanceAdjustment[];
  adjustDisabledReason: string | null;
  /** The receiving stage already holds the list the plan (with records) gives. */
  alreadyAdvanced: boolean;
}

export function buildOverrideView(input: OverrideViewInput): OverrideView {
  const { plan, records, teamNames } = input;
  const { plan: appliedPlan, applied } = planWithOverrides(plan, records, teamNames);
  const nameOf = (teamId: string) => teamNames.get(teamId) ?? '（已刪除的隊伍）';
  const seatLabel = (candidate: AdvancementCandidate) =>
    describeCandidate(candidate, teamNames, input.groupLabel);

  // Undo the records on what the receiving stage holds, then compare with the
  // results alone (the same test the page always made).
  const advancedBase = reverseOverrides(
    input.advancedTeamIds,
    records,
    [...plan.qualified, ...plan.contenders].map((candidate) => candidate.teamId),
  );
  const alreadyAdvanced = advancedBase.length > 0 &&
    plan.blockedReason === null && applied.blockedReason === null &&
    advancedBase.length === plan.advanceCount &&
    plan.qualified.every((candidate) => advancedBase.includes(candidate.teamId)) &&
    advancedBase.every((teamId) =>
      [...plan.qualified, ...plan.contenders].some((candidate) => candidate.teamId === teamId));

  const sameGroupOnly = (input.source.config.groupCount ?? 1) >= 2 &&
    (input.target.config.pairingRule === 'crossover-v1' || input.target.config.pairingRule === 'draw-v1');
  const choicesFor = (removedTeamId: string): OverrideTarget['choices'] => {
    const candidates = replacementCandidates({
      sourceStandings: input.sourceStandings,
      qualifiers: appliedPlan.qualified,
      removedTeamId,
      overrides: records,
      fillerTeamIds: input.fillerTeamIds,
      sameGroupOnly,
    });

    return {
      options: candidates.map((candidate) => ({ teamId: candidate.teamId, label: seatLabel(candidate) })),
      suggestedTeamId: candidates[0]?.teamId ?? null,
    };
  };

  const qualified = appliedPlan.qualified.map((candidate): AdvanceQualifier => {
    const replaced = records.find((record) => record.replacementTeamId === candidate.teamId &&
      applied.statuses.get(record.teamId) === 'applied');
    const label = seatLabel(candidate);

    return {
      teamId: candidate.teamId,
      label,
      ...(replaced === undefined ? {} : { replacedName: nameOf(replaced.teamId) }),
      adjust: { teamId: candidate.teamId, teamLabel: label, choices: choicesFor(candidate.teamId) },
    };
  });

  const adjustments = records.map((record): AdvanceAdjustment => {
    const standing = input.sourceStandings.find((entry) => entry.teamId === record.teamId);
    const teamName = nameOf(record.teamId);
    const teamLabel = standing === undefined ? teamName : seatLabel(standing);
    const audit = latestOverrideReason(input.audits, record.stageId, record.teamId);
    const time = new Date(record.createdAt);

    return {
      teamId: record.teamId,
      teamName,
      kind: record.kind,
      kindLabel: ADVANCEMENT_OVERRIDE_KIND_LABELS[record.kind],
      replacementName: nameOf(record.replacementTeamId),
      reason: audit?.reason ?? null,
      timeLabel: Number.isNaN(time.getTime()) ? '' : `調整時間 ${TIME_FORMAT.format(time)}`,
      status: applied.statuses.get(record.teamId) ?? 'applied',
      rechoose: {
        teamId: record.teamId,
        teamLabel,
        choices: choicesFor(record.teamId),
        currentKind: record.kind,
      },
      revert: {
        teamId: record.teamId,
        teamName,
        replacementName: nameOf(record.replacementTeamId),
      },
    };
  });

  return {
    plan: appliedPlan,
    qualified,
    adjustments,
    adjustDisabledReason: plan.blockedReason !== null
      ? plan.blockedReason
      : input.receivingStageStarted
        ? `無法再調整或撤銷晉級名單，因為「${input.target.name}」已有比賽開打。`
        : null,
    alreadyAdvanced,
  };
}
