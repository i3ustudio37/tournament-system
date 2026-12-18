import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { confirmationGroups, confirmationRequirement, confirmationReminder, groupConfirmationValid, groupRankingChangeGuard } from './group-confirmation';
import { rrConfirmationFixture, gdeConfirmationFixture, swissConfirmationFixture, confirmedRecords } from './group-confirmation-fixture';
import { toPublicTournamentV1 } from '@/lib/public/contract/to-v1';
import { organizerFixture } from '@/lib/board/ops-fixture';
import { buildStandingsView, advancementStep } from '@/lib/board/ops-model';
import { withdrawalCandidates } from '@/lib/teams/withdrawal';
import { prepareForfeit } from '@/lib/teams/forfeit-core';
import { placementSeedsForStageData } from './propagate';

describe('G2 shared confirmation validity and engine ranges', () => {
  it('compares team → rank only; duplicate or missing teams, changed ranks and incomplete groups fail', () => {
    const ranking = [{ teamId: 'a', rank: 1 }, { teamId: 'b', rank: 1 }];
    const record = { stageId: 's', groupNo: 0, ranking: [...ranking].reverse(), legacy: false, confirmedAt: '' };
    expect(groupConfirmationValid(record, ranking, true)).toBe(true);
    expect(groupConfirmationValid(record, ranking, false)).toBe(false);
    expect(groupConfirmationValid(record, [ranking[0]], true)).toBe(false);
    expect(groupConfirmationValid(record, [ranking[0], ranking[0]], true)).toBe(false);
    expect(groupConfirmationValid(record, [{ ...ranking[0], rank: 2 }, ranking[1]], true)).toBe(false);
    expect(groupConfirmationValid({ ...record, ranking: [ranking[0], ranking[0]] }, ranking, true)).toBe(false);
  });
  it.each([['single RR', () => rrConfirmationFixture(), [0]], ['grouped RR', () => rrConfirmationFixture(2), [1, 2]], ['Swiss', swissConfirmationFixture, [0]], ['GDE two groups', () => gdeConfirmationFixture(4, 2, 'playoff'), [1, 2]]] as const)('%s uses database group numbers %j', (_name, make, groupNos) => {
    const b = make();
    expect(confirmationGroups(b.stages[0], b).map(g => g.groupNo)).toEqual(groupNos);
  });
  it.each([[4, 2, 'playoff', [1, 2]], [6, 5, 'playoff', [1, 2, 3, 4, 5, 6]], [6, 5, 'tie', [1, 2, 3, 4, 5, 5]]] as const)('GDE %i teams scope %i %s includes the whole decided band', (n, scope, mode, ranks) => {
    const b = gdeConfirmationFixture(n, scope, mode);
    const groups = confirmationGroups(b.stages[0], b);
    expect(groups[0].complete).toBe(true); expect(groups[1].complete).toBe(false);
    expect(groups[0].ranking.map(r => r.rank)).toEqual(ranks);
    b.groupConfirmations = confirmedRecords(b);
    expect(confirmationGroups(b.stages[0], b)[0].confirmed).toBe(true);
    expect(toPublicTournamentV1(b).results.finalPlacements[0].groupConfirmations).toEqual([{ groupNo: 1, confirmation: 'confirmed' }]);
  });
  it('Swiss between rounds cannot be confirmed', () => {
    const b = swissConfirmationFixture(); b.groupConfirmations = confirmedRecords(b);
    b.matches = b.matches.filter(m => m.roundNo < 3);
    expect(confirmationGroups(b.stages[0], b)[0]).toMatchObject({ complete: false, confirmed: false, invalid: true });
  });
  it('lists missing groups, blocks empty stages, and excludes single/double elimination', () => {
    const b = rrConfirmationFixture(3); b.groupConfirmations = confirmedRecords(b).filter(r => r.groupNo === 2);
    expect(confirmationRequirement(b.stages[0], b)).toBe('還有小組沒確認名次：A 組、C 組');
    expect(confirmationRequirement(b.stages[1], b)).toBeNull();
    b.stages[1].format = 'double_elim'; expect(confirmationRequirement(b.stages[1], b)).toBeNull();
    b.matches = []; expect(confirmationRequirement(b.stages[0], b)).toBe('還有小組沒確認名次：A 組、B 組、C 組');
    expect(confirmationReminder(b.stages[0], b)).toBeNull();
  });
  it('completed records remain valid before send; invalidated scores become reference in public and board', () => {
    const b = rrConfirmationFixture(2); b.groupConfirmations = confirmedRecords(b);
    expect(confirmationRequirement(b.stages[0], b)).toBeNull();
    expect(toPublicTournamentV1(b).results.standings.every(t => t.confirmation === 'confirmed')).toBe(true);
    b.matches[0] = { ...b.matches[0], scoreA: 5, scoreB: 13 };
    expect(toPublicTournamentV1(b).results.standings[0].confirmation).toBe('reference');
    const { snapshot, ops } = organizerFixture(b); ops.groupConfirmations = b.groupConfirmations;
    expect(buildStandingsView(snapshot, ops, b.stages[0].id).tables[0].confirmation).toMatchObject({ invalid: true, confirmed: false });
    expect(advancementStep(snapshot, ops, b.stages[0].id).confirmationError).toBe('還有小組沒確認名次：A 組');
    b.matches[0].status = 'playing'; expect(confirmationGroups(b.stages[0], b)[0].confirmed).toBe(false);
  });
  it('legacy rows count only while submitted; no row never implies confirmed', () => {
    const b = rrConfirmationFixture(); const stage = b.stages[0];
    b.entries.push({ ...b.entries[0], stageId: b.stages[1].id });
    expect(confirmationGroups(stage, b)[0].confirmed).toBe(false);
    b.groupConfirmations = [{ stageId: stage.id, groupNo: 0, legacy: true, ranking: null, confirmedAt: '' }];
    expect(confirmationRequirement(stage, b)).toBeNull();
    const changed = b.matches.map(m => ({ ...m, scoreA: 5, scoreB: 13 }));
    expect(groupRankingChangeGuard(stage, b, changed)).toBeNull();
    b.entries = b.entries.filter(e => e.stageId === stage.id);
    expect(confirmationGroups(stage, b)[0]).toMatchObject({ confirmed: false, invalid: false });
    expect(confirmationRequirement(stage, b)).not.toBeNull();
  });
  it.each([rrConfirmationFixture, swissConfirmationFixture, () => gdeConfirmationFixture(4, 2, 'playoff', [1, 2])])('forfeits and withdrawals cannot alter completed group rankings; reinstatement has no matches to change', make => {
    const b = make(); const stage = b.stages[0];
    const matches = b.matches.map(m => ({ ...m, endScores: null }));
    const ctx = { stages: b.stages, matches, placementSeedsByStage: placementSeedsForStageData(b.entries, b.teams) };
    b.groupConfirmations = confirmedRecords(b);
    if (b.stages[1]) b.entries.push({ ...b.entries[0], stageId: b.stages[1].id });
    expect(confirmationGroups(stage, b).every(g => g.complete && g.confirmed)).toBe(true);
    const before = confirmationGroups(stage, b).map(g => g.ranking);
    const withdrawn = b.teams.map(t => ({ teamId: t.id, withdrawnAt: b.readAt }));
    expect(withdrawalCandidates(ctx, withdrawn, true)).toEqual([]);
    expect(withdrawalCandidates(ctx, [], true)).toEqual([]);
    for (const m of matches.filter(m => m.status === 'done')) expect(prepareForfeit(ctx, m, stage, 'a').ok).toBe(false);
    expect(confirmationGroups(stage, { ...b, matches }).map(g => g.ranking)).toEqual(before);
    expect(confirmationGroups(stage, { ...b, matches }).every(g => g.confirmed)).toBe(true);
  });
  it('guard blocks changed rankings only while submitted, permits same ranks, and skips legacy', () => {
    const b = rrConfirmationFixture(2); const stage = b.stages[0]; b.groupConfirmations = confirmedRecords(b);
    b.entries.push({ ...b.entries[0], stageId: b.stages[1].id });
    expect(groupRankingChangeGuard(stage, b, b.matches.map(m => ({ ...m, scoreB: 7 })))).toBeNull();
    const changed = b.matches.map((m, i) => i ? m : { ...m, scoreA: 5, scoreB: 13 });
    expect(groupRankingChangeGuard(stage, b, changed)).toBe('這次沒有存檔：更正後A 組的名次會改變。請先到晉級處理「撤回晉級」，改完比分、重新確認名次後再送出。');
    b.entries = b.entries.filter(e => e.stageId === stage.id); expect(groupRankingChangeGuard(stage, b, changed)).toBeNull();
  });
});

it.each([['Swiss', swissConfirmationFixture], ['GDE', () => gdeConfirmationFixture(6, 5, 'tie', [1, 2])]] as const)('%s guard compares the real engine scope', (_name, make) => {
  const b = make(); const stage = b.stages[0];
  b.groupConfirmations = confirmedRecords(b);
  if (!b.stages[1]) b.stages.push({ ...stage, id: 'next', stageOrder: 2, format: 'single_elim', config: { ...stage.config, format: 'single_elim' } });
  b.entries.push({ ...b.entries[0], stageId: b.stages[1].id });
  expect(groupRankingChangeGuard(stage, b, b.matches)).toBeNull();
  const changed = b.matches.map(m => m.status === 'done' ? { ...m, scoreA: m.scoreB, scoreB: m.scoreA } : m);
  expect(groupRankingChangeGuard(stage, b, changed)).toContain('的名次會改變');
});


it('U3 lists only completed unconfirmed groups, including invalidated completed records', () => {
  const b = rrConfirmationFixture(3);
  b.groupConfirmations = confirmedRecords(b).filter(r => r.groupNo === 2);
  b.matches[2] = { ...b.matches[2], status: 'pending', scoreA: null, scoreB: null };
  expect(confirmationRequirement(b.stages[0], b)).toBe('還有小組沒確認名次：A 組');
  b.matches[1] = { ...b.matches[1], scoreA: 5, scoreB: 13 };
  expect(confirmationRequirement(b.stages[0], b)).toBe('還有小組沒確認名次：A 組、B 組');
});
it.each([rrConfirmationFixture, swissConfirmationFixture])('U3 leaves no space before an ungrouped stage name', make => {
  const b = make(); const stage = b.stages[0];
  b.groupConfirmations = confirmedRecords(b);
  if (!b.stages[1]) b.stages.push({ ...stage, id: 'next', stageOrder: 2, format: 'single_elim' });
  b.entries.push({ ...b.entries[0], stageId: b.stages[1].id });
  const changed = b.matches.map(m => ({ ...m, scoreA: m.scoreB, scoreB: m.scoreA }));
  expect(groupRankingChangeGuard(stage, b, changed)).toBe(`這次沒有存檔：更正後${stage.name}的名次會改變。請先到晉級處理「撤回晉級」，改完比分、重新確認名次後再送出。`);
});

it('U3 blocks unfinished unconfirmed groups on the server without a display reminder', () => {
  const b = rrConfirmationFixture(2);
  b.groupConfirmations = confirmedRecords(b).filter(r => r.groupNo === 2);
  b.matches[0] = { ...b.matches[0], status: 'pending', scoreA: null, scoreB: null };
  expect(confirmationRequirement(b.stages[0], b)).toBe('還有小組沒確認名次：A 組');
  expect(confirmationReminder(b.stages[0], b)).toBeNull();
  const { snapshot, ops } = organizerFixture(b); ops.groupConfirmations = b.groupConfirmations;
  expect(advancementStep(snapshot, ops, b.stages[0].id).confirmationError).toBeNull();
});
it('U3 lists only the completed unconfirmed group in both server and display messages', () => {
  const b = rrConfirmationFixture(2);
  b.matches[1] = { ...b.matches[1], status: 'pending', scoreA: null, scoreB: null };
  expect(confirmationRequirement(b.stages[0], b)).toBe('還有小組沒確認名次：A 組');
  expect(confirmationReminder(b.stages[0], b)).toBe('還有小組沒確認名次：A 組');
  const { snapshot, ops } = organizerFixture(b);
  expect(advancementStep(snapshot, ops, b.stages[0].id).confirmationError).toBe('還有小組沒確認名次：A 組');
});
