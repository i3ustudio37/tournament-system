import { fixtureBoard } from '@/lib/public/contract-fixture';
import { organizerFixture } from '@/lib/board/ops-fixture';
import { generateSingleElimination, generateDoubleElimination } from '@/lib/engine';
import { defaultStageConfig } from './config';
import { planNextStageDraw } from './advance';
import { sourceAdvancement } from '@/app/(app)/t/[id]/standings/source-advancement';
import type { ScoredMatchRecord } from './results';
import type { StageRecord } from './types';

/** Two settled groups advancing everybody: swapping a result only changes seats. */
export function seatMismatchFixture(format: 'single_elim' | 'double_elim' = 'single_elim') {
  const { snapshot, ops } = organizerFixture(fixtureBoard());
  const base = snapshot.matches[0];
  const source: StageRecord = { ...snapshot.stages[0], id: 'source', stageOrder: 1, format: 'round_robin',
    config: { ...defaultStageConfig('round_robin'), tiebreakRule: 'h2h-ratio-v1', groupCount: 2, advanceCount: 4 } };
  const target: StageRecord = { ...source, id: 'target', stageOrder: 2, format,
    config: { ...defaultStageConfig(format), pairingRule: 'crossover-v1' } };
  const teams = snapshot.teams.slice(0, 4).map((team, index) => ({ ...team, id: `t${index + 1}`, divisionId: source.divisionId, seed: index + 1 }));
  snapshot.stages = [source, target]; snapshot.teams = teams;
  ops.entries = teams.map((team, index) => ({ stageId: source.id, teamId: team.id, seedInStage: index + 1, groupNo: Math.floor(index / 2) + 1 }));
  const sourceMatches: ScoredMatchRecord[] = [1, 2].map((group) => ({ ...base, id: `rr-${group}`, stageId: source.id,
    matchKey: `rr:g${group}:r1:m1`, roundNo: 1, groupNo: group,
    teamAId: teams[(group - 1) * 2].id, teamBId: teams[(group - 1) * 2 + 1].id,
    status: 'done', scoreA: 13, scoreB: 2 }));
  const bracket = (format === 'single_elim' ? generateSingleElimination : generateDoubleElimination)(teams, target.config);
  snapshot.matches = [...sourceMatches, ...bracket.matches.map((match, index): ScoredMatchRecord => ({ ...base,
    id: `target-${index}`, stageId: target.id, matchKey: match.key, roundNo: match.round, groupNo: null,
    teamAId: null, teamBId: null, scoreA: null, scoreB: null, status: 'pending', actualStartedAt: null, conditional: match.conditional ?? false,
  }))];
  const { plan } = sourceAdvancement(source, snapshot.matches, ops.entries, teams, []);
  const draw = planNextStageDraw({ tournamentId: snapshot.tournament.id, stage: target, matches: snapshot.matches,
    order: plan.qualified.map((team) => team.teamId), qualifiers: plan.qualified, sourceGroupCount: 2, teamNames: new Map() });
  if (!draw.ok) throw new Error(draw.error);
  for (const fill of draw.value.fills) Object.assign(snapshot.matches.find((match) => match.id === fill.matchId)!, { teamAId: fill.teamAId, teamBId: fill.teamBId });
  ops.entries.push(...teams.map((team, index) => ({ stageId: target.id, teamId: team.id, seedInStage: index + 1, groupNo: null })));
  const input = () => ({ source, target, matches: snapshot.matches, entries: ops.entries, teams: snapshot.teams, overrides: ops.overrides, tieResolutions: ops.tieResolutions });
  const swap = () => { sourceMatches[0].scoreA = 2; sourceMatches[0].scoreB = 13; };
  return { snapshot, ops, source, target, input, swap };
}
