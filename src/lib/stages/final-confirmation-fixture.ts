/** G5 exercises real elimination propagation, including the unused reset final. */
import { fixtureBracketBoard } from '@/lib/public/contract-fixture-bracket';
import { placementSeedsForStageData, planPropagation } from './propagate';
import type { PublicBoardSnapshot } from '@/lib/public/contract/to-v1';
import { matchRef } from './schedule';

export function finalConfirmationFixture(format: 'single_elim' | 'double_elim', complete = true) {
  const b = structuredClone(fixtureBracketBoard());
  const stage = b.stages.find(s => s.format === format)!;
  b.stages = [stage];
  b.matches = b.matches.filter(m => m.stageId === stage.id);
  b.teams = b.teams.filter(t => t.divisionId === stage.divisionId);
  b.entries = b.entries.filter(e => e.stageId === stage.id);
  b.schedule.divisions = b.schedule.divisions.filter(d => d.id === stage.divisionId);
  if (!complete) return b;
  return finishFinalConfirmationFixture(b);
}

export function finishFinalConfirmationFixture(b: PublicBoardSnapshot) {
  const seeds = placementSeedsForStageData(b.entries, b.teams);
  for (let i = 0; i < 100; i++) {
    const plan = planPropagation(b.stages, b.matches, seeds);
    b.matches = b.matches.map(m => { const u = plan.updates.find(u => u.matchId === m.id); return u ? { ...m, teamAId: u.teamAId, teamBId: u.teamBId } : m; });
    const m = b.matches.find(m => m.status !== 'done' && m.teamAId && m.teamBId && !plan.voided.includes(matchRef(m.stageId, m.matchKey)));
    if (!m) break;
    m.status = 'done'; m.scoreA = 13; m.scoreB = 5;
  }
  return b;
}
