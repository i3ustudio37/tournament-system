/**
 * 主辦方調整 (#168 S1), public side.
 *
 * The public contract and the public page show only THAT a team was removed from
 * an advancement list, and how (取消資格 / 棄賽). The reason, the operator and the
 * time are not copied here.
 */

import type { AdvancementOverride } from '@/lib/stages/advance';
import {
  ADVANCEMENT_OVERRIDE_KIND_LABELS,
  type AdvancementOverrideKind,
} from '@/lib/stages/advancement-override-records';

import type { PublicAdvancementAdjustmentV1 } from './contract/v1';

/** Named fields only, in a fixed order (stage, then team), so snapshots stay stable. */
export function publicAdvancementAdjustments(
  records: readonly AdvancementOverride[] | undefined,
): PublicAdvancementAdjustmentV1[] {
  return (records ?? [])
    .map((record) => ({
      stageId: record.stageId,
      teamId: record.teamId,
      kind: record.kind,
      replacementTeamId: record.replacementTeamId as string | null,
    }))
    .sort(
      (x, y) =>
        x.stageId.localeCompare(y.stageId, 'en') || x.teamId.localeCompare(y.teamId, 'en'),
    );
}

/**
 * Teams removed with `kind = 'disqualified'` in any stage. Works on the public
 * adjustments and on the organiser's records alike (it only reads `teamId` and
 * `kind`), so the overall placements take the same input on both sides.
 */
export function disqualifiedTeamIdsOf(
  records: readonly { teamId: string; kind: string }[] | undefined,
): Set<string> {
  return new Set((records ?? []).filter((record) => record.kind === 'disqualified').map((record) => record.teamId));
}

/** 「主辦方調整・取消資格」 / 「主辦方調整・棄賽」. */
export function adjustmentTagText(kind: AdvancementOverrideKind): string {
  return `主辦方調整・${ADVANCEMENT_OVERRIDE_KIND_LABELS[kind]}`;
}

/** The adjustment of a team in one source stage, or `undefined`. */
export function adjustmentOf(
  adjustments: readonly PublicAdvancementAdjustmentV1[] | undefined,
  stageId: string,
  teamId: string,
): PublicAdvancementAdjustmentV1 | undefined {
  return adjustments?.find((entry) => entry.stageId === stageId && entry.teamId === teamId);
}

/** Any adjustment of a team (overall placements span stages). */
export function anyAdjustmentOf(
  adjustments: readonly PublicAdvancementAdjustmentV1[] | undefined,
  teamId: string,
): PublicAdvancementAdjustmentV1 | undefined {
  return adjustments?.find((entry) => entry.teamId === teamId);
}

/**
 * A copy of the team-name map where removed teams carry the tag after the name.
 * The shared standings blocks only take names, so the tag rides on the name.
 * `stageId` null means any stage (overall placements).
 */
export function namesWithAdjustmentTags(
  teamNames: ReadonlyMap<string, string>,
  adjustments: readonly PublicAdvancementAdjustmentV1[] | undefined,
  stageId: string | null,
): ReadonlyMap<string, string> {
  if (adjustments === undefined || adjustments.length === 0) return teamNames;
  const tagged = new Map(teamNames);
  for (const [teamId, name] of teamNames) {
    const found = stageId === null
      ? anyAdjustmentOf(adjustments, teamId)
      : adjustmentOf(adjustments, stageId, teamId);
    if (found !== undefined) tagged.set(teamId, `${name}（${adjustmentTagText(found.kind)}）`);
  }
  return tagged;
}
