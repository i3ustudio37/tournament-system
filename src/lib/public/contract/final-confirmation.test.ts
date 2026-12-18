import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { finalConfirmationFixture, finishFinalConfirmationFixture } from '@/lib/stages/final-confirmation-fixture';
import { confirmedRecords, rrConfirmationFixture, gdeConfirmationFixture, swissConfirmationFixture } from '@/lib/stages/group-confirmation-fixture';
import { confirmationGroups, confirmationRequirement, groupRankingChangeGuard } from '@/lib/stages/group-confirmation';
import { organizerFixture } from '@/lib/board/ops-fixture';
import { buildStandingsView } from '@/lib/board/ops-model';
import { toPublicTournamentV1 } from './to-v1';

function finalRr() { const b = rrConfirmationFixture(2); b.stages = [b.stages[0]]; b.stages[0].config.finalRankingRule = 'bands-v1'; return b; }
describe.each(['single_elim', 'double_elim'] as const)('G5 %s', format => {
  it('omits unfinished results; publishes reference, confirmed and invalidated rankings', () => {
    const unfinished = finalConfirmationFixture(format, false);
    expect(toPublicTournamentV1(unfinished).results.finalPlacements[0]).not.toHaveProperty('confirmation');
    expect(confirmationGroups(unfinished.stages[0], unfinished)[0].complete).toBe(false);
    const b = finalConfirmationFixture(format);
    const result = () => toPublicTournamentV1(b).results.finalPlacements[0];
    expect(result()).toMatchObject({ complete: true, outstanding: 0, confirmation: 'reference' });
    b.groupConfirmations = confirmedRecords(b);
    expect(b.groupConfirmations[0].ranking).toEqual(result().places!.filter(p => p.teamId).map(p => ({ teamId: p.teamId!, rank: p.place })));
    expect(result().confirmation).toBe('confirmed');
    b.groupConfirmations[0].ranking!.reverse();
    expect(result().confirmation).toBe('confirmed');
    const final = b.matches.find(m => m.matchKey === (format === 'single_elim' ? 'se:r2:m1' : 'de:gf:1'))!;
    [final.scoreA, final.scoreB] = [final.scoreB, final.scoreA];
    finishFinalConfirmationFixture(b);
    expect(result().confirmation).toBe('reference');
    const { snapshot, ops } = organizerFixture(b); ops.groupConfirmations = b.groupConfirmations;
    expect(buildStandingsView(snapshot, ops, b.stages[0].id).tables[0].confirmation).toMatchObject({ invalid: true });
    b.groupConfirmations = confirmedRecords(b);
    expect(result().confirmation).toBe('confirmed');
  });
  it('treats legacy rows as confirmed only while complete, including on the board', () => {
    const b = finalConfirmationFixture(format);
    b.groupConfirmations = [{ stageId: b.stages[0].id, groupNo: 0, legacy: true, ranking: null, confirmedAt: '' }];
    expect(toPublicTournamentV1(b).results.finalPlacements[0].confirmation).toBe('confirmed');
    const { snapshot, ops } = organizerFixture(b); ops.groupConfirmations = b.groupConfirmations;
    expect(buildStandingsView(snapshot, ops, b.stages[0].id).tables[0].confirmation).toMatchObject({ confirmed: true, invalid: false });
    b.matches = finalConfirmationFixture(format, false).matches;
    expect(toPublicTournamentV1(b).results.finalPlacements[0]).not.toHaveProperty('confirmation');
    expect(confirmationGroups(b.stages[0], b)[0]).toMatchObject({ complete: false, confirmed: false });
  });
  it('counts empty later stages in the same division, and keeps G2 requirements and guards excluded', () => {
    const b = finalConfirmationFixture(format), stage = b.stages[0];
    b.stages.push({ ...stage, id: 'other-division', divisionId: 'other', stageOrder: 99 });
    expect(toPublicTournamentV1(b).results.finalPlacements[0].confirmation).toBe('reference');
    b.stages.push({ ...stage, id: 'later', stageOrder: stage.stageOrder + 1 });
    b.groupConfirmations = confirmedRecords(b);
    expect(toPublicTournamentV1(b).results.finalPlacements[0]).not.toHaveProperty('confirmation');
    expect(confirmationGroups(stage, b)).toEqual([]);
    expect(confirmationRequirement(stage, b)).toBeNull();
    b.entries.push({ ...b.entries[0], stageId: 'later' });
    expect(groupRankingChangeGuard(stage, b, [])).toBeNull();
    const { snapshot, ops } = organizerFixture(b);
    expect(buildStandingsView(snapshot, ops, stage.id).tables.every(t => !t.confirmation)).toBe(true);
  });
});
describe('G5 overall confirmation', () => {
  it.each([finalRr, swissConfirmationFixture, () => gdeConfirmationFixture(6, 5, 'tie', [1, 2]), () => finalConfirmationFixture('double_elim')])('requires every occupied final group and follows legacy completion', make => {
    const b = make(); b.stages = [b.stages[0]];
    b.stages[0].config.finalRankingRule = 'bands-v1';
    const result = () => toPublicTournamentV1(b).results.overallPlacements[0];
    expect(result()).toMatchObject({ complete: true, confirmation: 'reference' });
    b.groupConfirmations = confirmedRecords(b);
    expect(result().confirmation).toBe('confirmed');
    b.groupConfirmations.pop();
    expect(result().confirmation).toBe('reference');
    b.groupConfirmations = confirmedRecords(b).map(r => ({ ...r, legacy: true, ranking: null }));
    expect(result().confirmation).toBe('confirmed');
    b.matches = b.matches.map(m => ({ ...m, status: 'pending', scoreA: null, scoreB: null }));
    expect(result()).not.toHaveProperty('confirmation');
    expect(confirmationGroups(b.stages[0], b).every(g => !g.confirmed)).toBe(true);
  });
});
