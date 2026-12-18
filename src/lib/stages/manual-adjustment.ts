import type { DrawSnapshot, StageFormat } from '@/lib/engine';
import type { ScoredMatchRecord } from './results';
import type { MatchRecord, StageRecord } from './types';

function sameTeamSet(snapshotIds: readonly string[], entrantIds: readonly string[]): boolean {
  if (snapshotIds.length !== entrantIds.length) return false;
  const snapshotSet = new Set(snapshotIds);
  return snapshotSet.size === snapshotIds.length && entrantIds.every((id) => snapshotSet.has(id));
}

export function isKnownDrawKind(format: StageFormat, kind: unknown): kind is DrawSnapshot['kind'] {
  if (format === 'round_robin') return kind === 'groups';
  if (format === 'single_elim' || format === 'double_elim') return kind === 'bracket';
  if (format === 'swiss') return kind === 'swiss';
  return format === 'group_double_elim' && kind === 'group_double_elim';
}

export function hasRecordedStageResult(match: ScoredMatchRecord): boolean {
  return match.scoreA !== null || match.scoreB !== null || match.endScores !== null ||
    match.status === 'playing' || match.status === 'done';
}

/** The first stage is the only stage whose entrants are known before results. */
export function isStageAvailableForManualAdjustment(
  stage: StageRecord,
  snapshot: DrawSnapshot | undefined,
  entrantIds: readonly string[],
  stageMatches: readonly ScoredMatchRecord[],
  published: boolean,
): snapshot is DrawSnapshot {
  if (published || snapshot === undefined || stage.stageOrder !== 1 ||
      !isKnownDrawKind(stage.format, snapshot.kind) ||
      !sameTeamSet(snapshot.inputTeamIds, entrantIds)) return false;

  if (stage.format === 'round_robin' && snapshot.kind === 'groups') {
    if ((stage.config.groupMethod === undefined && stage.config.sameUnit === undefined) ||
        snapshot.groupCount !== (stage.config.groupCount ?? 1) ||
        snapshot.method !== (stage.config.groupMethod ?? 'random') ||
        snapshot.sameUnit !== (stage.config.sameUnit ?? 'separate')) return false;
  } else if (stage.format === 'group_double_elim' && snapshot.kind === 'group_double_elim') {
    if (snapshot.groupCount !== stage.config.groupCount ||
        snapshot.method !== (stage.config.groupMethod ?? 'random') ||
        snapshot.sameUnit !== (stage.config.sameUnit ?? 'separate')) return false;
  }

  return !stageMatches.some((match) => match.stageId === stage.id && hasRecordedStageResult(match));
}


export function lockedAdjustmentMatches(
  target: StageRecord,
  stages: readonly StageRecord[],
  matches: readonly MatchRecord[],
  lockedIds: ReadonlySet<string>,
  teams: readonly { id: string; name: string }[],
): { id: string; label: string }[] {
  const affectedStages = new Map(stages
    .filter((stage) => stage.divisionId === target.divisionId && stage.stageOrder >= target.stageOrder)
    .map((stage) => [stage.id, stage.name]));
  const teamNames = new Map(teams.map(({ id, name }) => [id, name]));
  const nameOf = (id: string | null) => (id === null ? undefined : teamNames.get(id)) ?? '待定';
  return matches.flatMap((match) => {
    const stageName = affectedStages.get(match.stageId);
    if (stageName === undefined || !lockedIds.has(match.id)) return [];
    const fixture = match.teamAId === null && match.teamBId === null
      ? `第 ${match.roundNo} 輪`
      : `${nameOf(match.teamAId)} vs ${nameOf(match.teamBId)}`;
    const label = `${stageName} · ${fixture}`;
    return [{ id: match.id, label: match.matchNo === null ? label : `場次 ${match.matchNo} · ${label}` }];
  });
}
