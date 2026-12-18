import type { ManualRankingRecord } from '@/lib/stages/manual-ranking-records';
import { sourceAdvancement } from '@/app/(app)/t/[id]/standings/source-advancement';
import { applyAdvancementOverrides, planNextStageDraw, resolveAdvancement, type AdvancementOverride } from './advance';
import { describeFirstRoundAdvancementSlots } from './advancement-slots';
import type { MatchRecord, StageRecord } from './types';

export const ADVANCEMENT_SEAT_MISMATCH_PENDING = '下一階段的對戰和目前名次不一致。要照新名次排，請先「撤回」再重新「送出」。';
export const ADVANCEMENT_SEAT_MISMATCH_STARTED = '下一階段的對戰和目前名次不一致。已有比賽開打，不能重排。';

export function advancementSeatMismatchNote(mismatch: boolean, started: boolean): string | null {
  return mismatch ? started ? ADVANCEMENT_SEAT_MISMATCH_STARTED : ADVANCEMENT_SEAT_MISMATCH_PENDING : null;
}

/** Compare current result-derived seats, including replacement chains, without mutating the draw. */
export function advancementSeatMismatch(input: {
  source: StageRecord;
  target: StageRecord | null;
  matches: readonly MatchRecord[];
  entries: Parameters<typeof sourceAdvancement>[2];
  teams: Parameters<typeof sourceAdvancement>[3];
  tieResolutions: Parameters<typeof sourceAdvancement>[4];
  manualRankings?: readonly ManualRankingRecord[];
  overrides: readonly AdvancementOverride[];
}): 'mismatch' | 'none' {
  const { source, target, matches, entries, teams, tieResolutions, overrides } = input;
  if (source.format !== 'round_robin' || target === null || target.config.pairingRule !== 'crossover-v1') return 'none';
  const slots = describeFirstRoundAdvancementSlots(source, target);
  if (slots === null || slots.some((slot) => slot?.kind !== 'group-rank')) return 'none';
  const received = entries.filter((entry) => entry.stageId === target.id).map((entry) => entry.teamId);
  if (received.length === 0) return 'none';
  const { plan } = sourceAdvancement(source, matches, entries, teams, tieResolutions, input.manualRankings ?? []);
  if (plan.outstanding !== 0 || plan.openPlaces !== 0) return 'none';
  const resolved = resolveAdvancement(plan, []);
  if (!resolved.ok) return 'none';
  const effective = applyAdvancementOverrides(resolved, overrides.filter((record) => record.stageId === source.id));
  const receivedSet = new Set(received);
  if (effective.blockedReason !== null || effective.order.length !== received.length ||
    receivedSet.size !== received.length || new Set(effective.order).size !== received.length ||
    effective.order.some((id) => !receivedSet.has(id))) return 'none';

  // A blank, unplayed projection asks the existing writer for expected seats even
  // after play has started. Actual scores, later-round entrants and actions stay intact.
  const expected = planNextStageDraw({
    tournamentId: '', stage: target,
    matches: matches.filter((match) => match.stageId === target.id).map((match) => ({
      ...match, teamAId: null, teamBId: null, scoreA: null, scoreB: null,
      status: 'pending', endScores: null, actualStartedAt: null,
    })),
    order: effective.order, qualifiers: effective.qualifiers,
    sourceGroupCount: source.config.groupCount,
    sourceGroupAdvanceCounts: source.config.groupAdvanceCounts,
    teamNames: new Map(),
  });
  if (!expected.ok) return 'none';
  const firstRound = target.format === 'single_elim' ? /^se:r1:m\d+$/ : /^de:wb:r1:m\d+$/;
  const actual = new Map(matches.filter((match) => match.stageId === target.id).map((match) => [match.matchKey, match]));
  return expected.value.fills.some((fill) => firstRound.test(fill.matchKey) &&
    (actual.get(fill.matchKey)?.teamAId !== fill.teamAId || actual.get(fill.matchKey)?.teamBId !== fill.teamBId))
    ? 'mismatch' : 'none';
}
