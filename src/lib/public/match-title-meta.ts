import { matchTitle, type MatchTitle } from '@participant/model/match-title';
import { cycleOfRound, cycleRounds, isRoundRobinCycleCount, ROUND_ROBIN_CYCLES_ENABLED } from '@/lib/engine/round-robin-cycles';
import { parseBracketKey } from '@/lib/stages/bracket';
import { groupLetter } from '@/lib/stages/labels';
import { isEliminationFormat } from '@/lib/stages/result-view';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { lastWinnersRound } from './bracket-rounds';
import type { PublicBracketPositionV1, PublicMatchTitleMetaV1 } from './contract/v1';

// Placement keys can carry a classification band. The final and third-place
// fixture within that band each decide only two places.
const PLACEMENT = /^(?:gde:g([1-9]\d*):)?pl:(?:de:)?p([1-9]\d*)-([1-9]\d*)(?::(s1|s2|f|t))?$/;

export function publicMatchTitleMeta(
  match: MatchRecord,
  stage: StageRecord | undefined,
  stages: readonly StageRecord[],
  bracket: Pick<PublicBracketPositionV1, 'region' | 'round' | 'group'> | null,
): PublicMatchTitleMetaV1 | undefined {
  const meta: PublicMatchTitleMetaV1 = {};
  const placement = stage && isEliminationFormat(stage.format) ? PLACEMENT.exec(match.matchKey) : null;
  const group = bracket?.group ?? (placement?.[1] ? Number(placement[1]) : match.groupNo);
  const grouped = stage?.format === 'group_double_elim' || (stage?.format === 'round_robin' && (stage.config.groupCount ?? 0) > 1);
  if (grouped && group !== null && Number.isSafeInteger(group) && group > 0) {
    meta.groupLabel = `${groupLetter(stages, match.stageId, group)} 組`;
  }
  if (bracket !== null) {
    meta.region = bracket.region;
    meta.bracketRound = bracket.round;
  }
  if (placement) {
    const start = Number(placement[2]);
    const end = Number(placement[3]);
    const purpose = placement[4];
    const isDecider = purpose === 'f' || purpose === 't';
    if (bracket === null) {
      meta.region = 'placement';
      meta.bracketRound = isDecider ? 2 : 1;
    }
    if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start < end && (purpose !== 't' || end - start === 3)) {
      meta.placeFrom = purpose === 't' ? end - 1 : start;
      meta.placeTo = purpose === 'f' ? start + 1 : end;
      if (purpose === 's1' || purpose === 's2') meta.classificationSemi = purpose === 's1' ? 1 : 2;
    }
  }
  return Object.keys(meta).length > 0 ? meta : undefined;
}

/** Prepare O5 titles from the full stage draw before filtering matches for display. */
export function stageMatchTitle(
  stage: StageRecord,
  stageMatches: readonly MatchRecord[],
  stages: readonly StageRecord[],
): (match: MatchRecord) => MatchTitle {
  const positions = new Map(isEliminationFormat(stage.format)
    ? stageMatches.map(({ matchKey }) => [matchKey, parseBracketKey(matchKey)] as const)
    : []);
  const lastRound = lastWinnersRound(positions.values());
  const cycles = stage.config.cycleCount;
  const roundsPerCycle = stage.format === 'round_robin' && ROUND_ROBIN_CYCLES_ENABLED &&
    isRoundRobinCycleCount(cycles) && cycles > 1
    ? stageCycleRounds(stageMatches, cycles)
    : undefined;

  return (match) => {
    const position = positions.get(match.matchKey);
    const bracket = position ? { ...position, group: position.group ?? null } : null;
    const cycleNo = roundsPerCycle !== undefined && Number.isSafeInteger(match.roundNo) && match.roundNo > 0
      ? cycleOfRound(match.roundNo, roundsPerCycle)
      : undefined;
    return matchTitle({
      stageName: stage.name,
      format: stage.format,
      roundNo: match.roundNo,
      lastWinnersRound: lastRound,
      cycles: roundsPerCycle === undefined ? undefined : cycles,
      cycleNo,
      ...publicMatchTitleMeta(match, stage, stages, bracket),
    });
  };
}

function stageCycleRounds(matches: readonly MatchRecord[], cycles: number): number {
  const teamsByGroup = new Map<number, Set<string>>();
  let maxRound = 0;
  for (const match of matches) {
    if (Number.isSafeInteger(match.roundNo) && match.roundNo > maxRound) maxRound = match.roundNo;
    const group = match.groupNo ?? 1;
    const teams = teamsByGroup.get(group) ?? new Set<string>();
    if (match.teamAId !== null) teams.add(match.teamAId);
    if (match.teamBId !== null) teams.add(match.teamBId);
    teamsByGroup.set(group, teams);
  }
  return cycleRounds(cycles, [...teamsByGroup.values()].map((teams) => teams.size), maxRound);
}
