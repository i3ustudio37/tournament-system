/** Fixtures shared only by G2 tests: real generators, propagation and ranks. */
import { generateGroupDoubleElimination, isWalkover } from '@/lib/engine';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import type { PublicBoardSnapshot } from '@/lib/public/contract/to-v1';
import { placementSeedsForStageData, planPropagation } from './propagate';
import { matchRef } from './schedule';
import { confirmationGroups, type GroupConfirmationRecord } from './group-confirmation';
export const g2id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export function rrConfirmationFixture(groupCount = 1) {
  const b = structuredClone(fixtureBoard());
  const template = b.matches[0];
  const stage = { ...b.stages[0], config: { ...b.stages[0].config, groupCount, advanceCount: groupCount } };
  b.stages = [stage, b.stages[1]];
  b.teams = Array.from({ length: groupCount * 2 }, (_, i) => ({ ...b.teams[0], id: `team-${i + 1}`, name: `隊伍 ${i + 1}`, teamNo: i + 1 }));
  b.matches = Array.from({ length: groupCount }, (_, i) => ({ ...template, id: `rr-${i}`, matchKey: `rr:g${i + 1}:r1:m1`, groupNo: groupCount === 1 ? null : i + 1,
    teamAId: b.teams[i * 2].id, teamBId: b.teams[i * 2 + 1].id, scoreA: 13, scoreB: 5, status: 'done' as const }));
  b.entries = b.teams.map((t, i) => ({ stageId: stage.id, teamId: t.id, groupNo: groupCount === 1 ? null : Math.floor(i / 2) + 1, seedInStage: i + 1 }));
  return b;
}
export function gdeConfirmationFixture(count: number, scope: 2 | 5, tieMode: 'playoff' | 'tie', completedGroups: readonly number[] = [1]) {
  const groupCount = 2;
  const b = rrConfirmationFixture(1);
  const stage = b.stages[0];
  stage.format = 'group_double_elim';
  stage.config = { ...stage.config, format: 'group_double_elim', groupCount, groupMethod: 'seed', sameUnit: 'allow', grandFinal: 'none', placementRule: 'band', placementScope: scope, tieMode };
  b.teams = Array.from({ length: count * groupCount }, (_, i) => ({ ...b.teams[0], id: `team-${i + 1}`, name: `隊伍 ${i + 1}`, seed: i + 1, teamNo: i + 1 }));
  const generated = generateGroupDoubleElimination(b.teams, stage.config);
  const template = b.matches[0];
  b.matches = generated.matches.map((m, i) => ({ ...template, id: `gde-${i}`, matchKey: m.key, roundNo: m.round, groupNo: m.group ?? null,
    teamAId: m.a.kind === 'team' ? m.a.teamId : null, teamBId: m.b.kind === 'team' ? m.b.teamId : null,
    endScores: null, scoreA: null, scoreB: null, status: 'pending', conditional: m.conditional === true,
    courtNo: isWalkover(m) ? null : 1, scheduledAt: isWalkover(m) ? null : template.scheduledAt, actualStartedAt: null,
  }));
  b.entries = (generated.entryOrder ?? b.teams.map(t => t.id)).map((teamId, i) => ({ stageId: stage.id, teamId, seedInStage: i + 1,
    groupNo: generated.groupAssignments[teamId] ?? b.matches.find(m => m.teamAId === teamId || m.teamBId === teamId)?.groupNo ?? null }));
  const seeds = placementSeedsForStageData(b.entries, b.teams);
  for (let i = 0; i < 100; i++) {
    const plan = planPropagation(b.stages, b.matches, seeds);
    b.matches = b.matches.map(m => { const u = plan.updates.find(u => u.matchId === m.id); return u ? { ...m, teamAId: u.teamAId, teamBId: u.teamBId } : m; });
    const m = b.matches.find(m => completedGroups.includes(m.groupNo ?? 0) && m.status !== 'done' && m.teamAId && m.teamBId && !plan.voided.includes(matchRef(m.stageId, m.matchKey)));
    if (!m) break;
    m.status = 'done'; m.scoreA = 13; m.scoreB = 5;
  }
  return b;
}
export function confirmedRecords(b: PublicBoardSnapshot): GroupConfirmationRecord[] {
  return b.stages.flatMap(stage => confirmationGroups(stage, b).filter(g => g.complete).map(g => ({ stageId: stage.id, groupNo: g.groupNo, ranking: g.ranking, legacy: false, confirmedAt: b.readAt })));
}
export function uuidFixture(b: PublicBoardSnapshot) {
  const ids = new Map<string, string>();
  const id = (s: string) => { if (!ids.has(s)) ids.set(s, g2id(ids.size + 1)); return ids.get(s)!; };
  const result = structuredClone(b);
  result.tournament.id = id(b.tournament.id);
  result.teams = b.teams.map(t => ({ ...t, id: id(t.id), divisionId: id(t.divisionId) }));
  result.stages = b.stages.map(s => ({ ...s, id: id(s.id), divisionId: id(s.divisionId) }));
  result.matches = b.matches.map(m => ({ ...m, id: id(m.id), stageId: id(m.stageId), teamAId: m.teamAId ? id(m.teamAId) : null, teamBId: m.teamBId ? id(m.teamBId) : null }));
  result.entries = b.entries.map(e => ({ ...e, stageId: id(e.stageId), teamId: id(e.teamId) }));
  result.schedule.divisions = b.schedule.divisions.map(d => ({ ...d, id: id(d.id) }));
  result.groupConfirmations = b.groupConfirmations?.map(r => ({ ...r, stageId: id(r.stageId), ranking: r.ranking?.map(r => ({ ...r, teamId: id(r.teamId) })) ?? null }));
  return result;
}
export function swissConfirmationFixture() {
  const b = structuredClone(fixtureSwissBoard());
  b.stages = [b.stages[0]];
  b.matches = b.matches.filter(m => m.stageId === b.stages[0].id);
  b.entries = b.entries.filter(e => e.stageId === b.stages[0].id);
  return b;
}
