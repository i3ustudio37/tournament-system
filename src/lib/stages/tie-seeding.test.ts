import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { seedingTieFixture } from './tie-seeding-fixture';
import { confirmationGroups, confirmationReminder, confirmationRequirement } from './group-confirmation';
import { confirmedRecords, gdeConfirmationFixture } from './group-confirmation-fixture';
import { buildStageStandings } from './results';
import * as tiePrompt from './tie-prompt';
import { UNRESOLVED_TIES_MESSAGE, unresolvedTies, showsTiePlayoffNotice } from './tie-prompt';
import { sourceAdvancement } from '@/app/(app)/t/[id]/standings/source-advancement';
import { planNextStageDraw, resolveAdvancement } from './advance';
import { organizerFixture } from '@/lib/board/ops-fixture';
import { advancementStep, buildStageList } from '@/lib/board/ops-model';
import { toPublicTournamentV1 } from '@/lib/public/contract/to-v1';
import type { PublicBoardSnapshot } from '@/lib/public/contract/to-v1';
import type { TieResolutionRecord } from './tie-resolution-records';

function tables(b: PublicBoardSnapshot) {
  const stage = b.stages[0];
  return buildStageStandings({ stage, matches: b.matches.filter(m => m.stageId === stage.id), teams: b.teams, entries: b.entries.filter(e => e.stageId === stage.id), tieResolutions: b.tieResolutions, manualRankings: [] }).tables;
}
function state(b: PublicBoardSnapshot) {
  const { snapshot, ops } = organizerFixture(b);
  ops.groupConfirmations = b.groupConfirmations;
  return advancementStep(snapshot, ops, b.stages[0].id);
}
function record(b: PublicBoardSnapshot, teamIds: string[], groupNo: number | null = null, method: 'playoff' | 'lot' = 'playoff') {
  const r: TieResolutionRecord = { id: `r-${groupNo}`, stageId: b.stages[0].id, scope: 'group', groupNo, teamIds, method, createdAt: b.readAt, note: null };
  b.tieResolutions!.push(r);
}
function draw(b: PublicBoardSnapshot) {
  const { plan, sourceStandings } = sourceAdvancement(b.stages[0], b.matches, b.entries, b.teams, b.tieResolutions ?? []);
  const list = resolveAdvancement(plan, []);
  if (!list.ok) throw Error(list.error);
  return planNextStageDraw({ tournamentId: b.tournament.id, stage: b.stages[1], matches: b.matches, order: list.order, qualifiers: list.qualifiers,
    sourceStandings, sourceGroupCount: b.stages[0].config.groupCount, rng: () => 0.5, teamNames: new Map(b.teams.map(t => [t.id, t.name])) });
}

describe('seeding ties before advancement', () => {
  it('a: four qualify but the tied three require processing and confirmation', () => {
    const b = seedingTieFixture();
    expect(tables(b)[0].standings.map(r => r.rank)).toEqual([1, 1, 1, 4]);
    expect(state(b)).toMatchObject({ step: 'tie', ties: [{ rank: 1, teamIds: ['team-1', 'team-2', 'team-3'] }] });
    expect(confirmationGroups(b.stages[0], b)[0]).toMatchObject({ tied: true, complete: true, confirmed: false });
  });
  it.each(['playoff', 'lot'] as const)('b: %s order determines unique ranks, seeds and semifinal pairs; deletion restores the tie', method => {
    const b = seedingTieFixture();
    record(b, ['team-3', 'team-1', 'team-2'], null, method);
    expect(tables(b)[0].standings.map(r => [r.teamId, r.rank])).toEqual([['team-3', 1], ['team-1', 2], ['team-2', 3], ['team-4', 4]]);
    b.groupConfirmations = confirmedRecords(b);
    expect(confirmationRequirement(b.stages[0], b)).toBeNull();
    const result = draw(b);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.entryRows.map(e => [e.team_id, e.seed_in_stage])).toEqual([['team-3', 1], ['team-1', 2], ['team-2', 3], ['team-4', 4]]);
    expect(result.value.fills.slice(0, 2).map(f => [f.teamAId, f.teamBId])).toEqual([['team-3', 'team-4'], ['team-1', 'team-2']]);
    b.tieResolutions = [];
    expect(state(b).step).toBe('tie');
    expect(confirmationGroups(b.stages[0], b)[0]).toMatchObject({ tied: true, confirmed: false });
  });
  it.each(['crossover-v1', 'draw-v1'] as const)('c: grouped leaders get unique seats and valid %s pairing', pairingRule => {
    const b = seedingTieFixture(2);
    expect(state(b).ties).toHaveLength(2);
    record(b, ['team-2', 'team-1'], 1); record(b, ['team-6', 'team-5'], 2);
    expect(state(b).ties).toHaveLength(0);
    b.stages[1].config.pairingRule = pairingRule;
    const result = draw(b);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const names = new Map(b.teams.map((t, i) => [t.id, { group: Math.floor(i / 4), rank: i % 4 === 1 ? 1 : 2 }]));
    for (const f of result.value.fills.filter(f => f.teamAId && f.teamBId)) {
      const a = names.get(f.teamAId!)!, c = names.get(f.teamBId!)!;
      expect(a.group).not.toBe(c.group); expect(a.rank).not.toBe(c.rank);
    }
  });
  it('d: opt-in preserves unfinished, tail-only, oversized, boundary and final-stage behavior', () => {
    const b = seedingTieFixture(); const table = tables(b)[0];
    expect(unresolvedTies(table, false)).toEqual([]);
    expect(unresolvedTies(table, false, true, { seedingTies: true })).toHaveLength(1);
    const tail = { ...table, advancement: new Map(table.standings.map(r => [r.teamId, 'out' as const])) };
    expect(unresolvedTies(tail, false, true, { seedingTies: true })).toEqual([]);
    expect(unresolvedTies({ ...table, outstanding: 1 }, false, true, { seedingTies: true })).toEqual([]);
    expect(unresolvedTies({ ...table, standings: table.standings.map(r => ({ ...r, played: 0 })) }, false, true, { seedingTies: true })).toEqual([]);
    const tooMany = { ...table, standings: Array.from({ length: 9 }, (_, i) => ({ ...table.standings[0], teamId: `t${i}` })) };
    expect(unresolvedTies(tooMany, true, true, { seedingTies: true })).toEqual([]);
    b.stages[0].config.advanceCount = 2;
    expect(unresolvedTies(tables(b)[0], false)).toHaveLength(1);
    expect(unresolvedTies(table, true)).toHaveLength(1);
  });
  it('e: Swiss seeding ties wait until all configured rounds finish', () => {
    const b = seedingTieFixture(); const source = b.stages[0];
    source.format = 'swiss'; source.config = { ...source.config, format: 'swiss', roundCount: 3, tiebreakRule: 'diff-v1' };
    // The three equal leaders have the same wins, difference and points scored.
    b.matches = b.matches.map(m => m.stageId === source.id ? { ...m, matchKey: `swiss:r${m.roundNo}:m${m.id.split('-').at(-1)}` } : m);
    expect(state(b).ties).toHaveLength(1);
    source.config.roundCount = 4;
    expect(state(b).ties).toHaveLength(0);
    expect(confirmationGroups(source, b)[0].tied).toBe(false);
  });
  it('f: submitted ties keep old outputs and return after withdrawal', () => {
    const b = seedingTieFixture();
    b.groupConfirmations = confirmedRecords(b);
    b.entries.push({ ...b.entries[0], stageId: b.stages[1].id });
    const original = tiePrompt.unresolvedTies;
    const oldRules = vi.spyOn(tiePrompt, 'unresolvedTies').mockImplementation((table, last, finished) => original(table, last, finished));
    const oldState = state(b);
    const oldGroups = confirmationGroups(b.stages[0], b);
    const oldRequirement = confirmationRequirement(b.stages[0], b);
    oldRules.mockRestore();
    expect(state(b)).toEqual(oldState);
    expect(confirmationGroups(b.stages[0], b)).toEqual(oldGroups);
    expect(confirmationRequirement(b.stages[0], b)).toEqual(oldRequirement);
    expect(state(b)).toMatchObject({ step: 'done', ties: [] });
    expect(confirmationGroups(b.stages[0], b)[0]).toMatchObject({ tied: false, confirmed: true });
    expect(confirmationRequirement(b.stages[0], b)).toBeNull();
    expect(unresolvedTies(tables(b)[0], false, true, { seedingTies: false })).toEqual([]);
    const { snapshot, ops } = organizerFixture(b);
    expect(buildStageList(snapshot, ops).stages.find(s => s.stageId === b.stages[0].id)).toMatchObject({ submitted: true, pending: false });
    b.entries = b.entries.filter(e => e.stageId === b.stages[0].id);
    expect(state(b).ties).toHaveLength(1);
    expect(confirmationGroups(b.stages[0], b)[0].tied).toBe(true);
  });
  it('g/h: public seeding notice changes while confirmed status and write requirement stay unchanged', () => {
    const b = seedingTieFixture(); b.groupConfirmations = confirmedRecords(b);
    const original = tiePrompt.unresolvedTies;
    const legacy = vi.spyOn(tiePrompt, 'unresolvedTies').mockImplementation((table, last, finished) => original(table, last, finished));
    const before = toPublicTournamentV1(b);
    legacy.mockRestore();
    const after = toPublicTournamentV1(b);
    expect(after.results.standings[0].tiePlayoffNotice).toBe(true);
    before.results.standings[0].tiePlayoffNotice = true;
    expect(after).toEqual(before);
    expect(before.results.standings[0].confirmation).toBe('confirmed');
    expect(showsTiePlayoffNotice(tables(b)[0], false)).toBe(false);
    expect(confirmationGroups(b.stages[0], b)[0]).toMatchObject({ tied: true, confirmed: true, invalid: false });
    expect(confirmationReminder(b.stages[0], b)).toBeNull();
    expect(confirmationRequirement(b.stages[0], b)).toBe(UNRESOLVED_TIES_MESSAGE);
    record(b, ['team-3', 'team-1', 'team-2']);
    expect(confirmationGroups(b.stages[0], b)[0]).toMatchObject({ tied: false, confirmed: false, invalid: true });
    expect(showsTiePlayoffNotice(tables(b)[0], false)).toBe(true);
    const resolvedPublic = toPublicTournamentV1(b);
    const oldRules = vi.spyOn(tiePrompt, 'unresolvedTies').mockImplementation((table, last, finished) => original(table, last, finished));
    expect(toPublicTournamentV1(b)).toEqual(resolvedPublic);
    oldRules.mockRestore();
    b.groupConfirmations = confirmedRecords(b);
    expect(confirmationRequirement(b.stages[0], b)).toBeNull();
  });
  it.each(['final-legacy', 'sent-boundary-legacy', 'gde-confirmed'] as const)('i: public confirmation contract stays stable for %s', scenario => {
    const b = scenario === 'gde-confirmed' ? gdeConfirmationFixture(4, 2, 'playoff', [1, 2]) : seedingTieFixture();
    if (scenario === 'final-legacy') b.stages = [b.stages[0]];
    if (scenario === 'sent-boundary-legacy') {
      b.stages[0].config.advanceCount = 2;
      b.entries.push({ ...b.entries[0], stageId: b.stages[1].id });
    }
    b.groupConfirmations = confirmedRecords(b).map(r => scenario === 'gde-confirmed' ? r : { ...r, legacy: true, ranking: null });
    const original = tiePrompt.unresolvedTies;
    const oldRules = vi.spyOn(tiePrompt, 'unresolvedTies').mockImplementation((table, last, finished) => original(table, last, finished));
    const before = toPublicTournamentV1(b);
    oldRules.mockRestore();
    expect(toPublicTournamentV1(b)).toEqual(before);
    const result = before.results;
    expect(confirmationGroups(b.stages[0], b).every(g => g.confirmed)).toBe(true);
    const relevant = result.standings.length ? result.standings : result.finalPlacements;
    expect(relevant).not.toHaveLength(0);
    expect(JSON.stringify(relevant)).toContain('"confirmation":"confirmed"');
  });
});

describe('showsTiePlayoffNotice seeding options (issue 550)', () => {
  it('passes the opt-in through without changing the default or submitted behavior', () => {
    const table = tables(seedingTieFixture())[0];
    expect(showsTiePlayoffNotice(table, false)).toBe(false);
    expect(showsTiePlayoffNotice(table, false, true, { seedingTies: true })).toBe(true);
    expect(showsTiePlayoffNotice(table, false, true, { seedingTies: false })).toBe(false);
    expect(showsTiePlayoffNotice(table, true)).toBe(true);
    expect(showsTiePlayoffNotice({ ...table, outstanding: 1 }, false, true, { seedingTies: true })).toBe(false);
    expect(showsTiePlayoffNotice(table, false, false, { seedingTies: true })).toBe(false);
    const tail = { ...table, advancement: new Map(table.standings.map(r => [r.teamId, 'out' as const])) };
    expect(showsTiePlayoffNotice(tail, false, true, { seedingTies: true })).toBe(false);
  });
});
