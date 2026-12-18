/**
 * #330: `tiePlayoffNotice` on each standings table is the public page's own
 * `showsTiePlayoffNotice`, so the App never has to guess from `guaranteedPlaces`.
 */
import { describe, expect, it, vi } from 'vitest';

import { readTieResolutionRow } from '@/lib/stages/tie-resolution-records';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

import { seedingTieFixture } from '@/lib/stages/tie-seeding-fixture';
import { gdeConfirmationFixture } from '@/lib/stages/group-confirmation-fixture';
import * as tiePrompt from '@/lib/stages/tie-prompt';
import { fixtureBoard } from '../contract-fixture';
import { toPublicTournamentV1 } from './to-v1';

const id = (group: number, n: number) => `team-g${group}-${n}`;

let k = 0;
function game(group: number, a: number, b: number, score: [number, number]): MatchRecord {
  k += 1;
  return {
    id: `m330-${k}`, stageId: 'stage-rr', matchKey: `rr:g${group}:r${k}:m1`, roundNo: k, groupNo: group,
    teamAId: id(group, a), teamBId: id(group, b), scoreA: score[0], scoreB: score[1],
    matchNo: 200 + k, courtNo: 1, scheduledAt: '2026-08-01T01:00:00.000Z', exactTime: true, conditional: false,
    status: 'done',
  };
}

/** A strict order: lower number beats higher. */
function ordered(group: number): MatchRecord[] {
  const out: MatchRecord[] = [];
  for (let a = 1; a <= 5; a++) for (let b = a + 1; b <= 5; b++) out.push(game(group, a, b, [13, 5 + a]));
  return out;
}

/** 1 and 2 beat everyone; 3, 4, 5 go round in a perfect cycle: they share 3rd after every tiebreaker. */
function cycleAtThird(group: number): MatchRecord[] {
  return [
    game(group, 1, 2, [13, 7]),
    ...[3, 4, 5].flatMap((n) => [game(group, 1, n, [13, 2]), game(group, 2, n, [13, 2])]),
    game(group, 3, 4, [13, 7]), game(group, 4, 5, [13, 7]), game(group, 5, 3, [13, 7]),
  ];
}

/** Three groups of five, eight qualify: two per group plus two of the three 3rd places. */
function board(options: { last?: boolean; records?: ReturnType<typeof record>[] } = {}) {
  const base = fixtureBoard();
  const rr = base.stages.find((stage) => stage.id === 'stage-rr')!;
  const stage: StageRecord = {
    ...rr,
    config: { format: 'round_robin', pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 }, groupCount: 3, advanceCount: 8, tiebreakRule: 'h2h-ratio-v1' },
  };
  const stages = base.stages.map((entry) => entry.id === 'stage-rr' ? stage : entry)
    .filter((entry) => !(options.last && entry.id === 'stage-ko'));
  const teams = [1, 2, 3].flatMap((group) => [1, 2, 3, 4, 5].map((n) => ({
    id: id(group, n), divisionId: 'div-1', name: `${group}-${n} 隊`, org: null, seed: null, teamNo: group * 10 + n, ...EMPTY_TEAM_STAFF,
  })));
  return {
    ...base,
    stages,
    teams,
    entries: teams.map((team, index) => ({ stageId: 'stage-rr', teamId: team.id, groupNo: Math.floor(index / 5) + 1, seedInStage: (index % 5) + 1 })),
    matches: [
      ...cycleAtThird(1), ...ordered(2), ...ordered(3),
      ...base.matches.filter((match) => match.stageId !== 'stage-rr' && !(options.last && match.stageId === 'stage-ko')),
    ],
    tieResolutions: options.records ?? [],
  };
}

const record = (teamIds: string[]) => readTieResolutionRow({
  id: 'tr-330', stage_id: 'stage-rr', group_no: 1, scope: 'group', team_ids: teamIds, method: 'playoff', created_at: '2026-08-01T08:00:00Z',
})!;

const tables = (snapshot: ReturnType<typeof board>) =>
  toPublicTournamentV1(snapshot).results.standings.filter((table) => table.stageId === 'stage-rr');

describe('public contract v1 — tiePlayoffNotice (issue 330)', () => {
  it('flags a contested 3rd place tie that guaranteedPlaces alone cannot see', () => {
    const [g1, g2, g3] = tables(board());
    expect(g1.guaranteedPlaces).toBe(2);
    expect(g1.rows.filter((row) => row.rank === 3)).toHaveLength(3);
    expect(g1.tiePlayoffNotice).toBe(true);
    expect(g2.tiePlayoffNotice).toBe(false);
    expect(g3.tiePlayoffNotice).toBe(false);
  });

  it('keeps flagging once a play-off record ordered the tie', () => {
    const [g1, g2] = tables(board({ records: [record([id(1, 5), id(1, 3), id(1, 4)])] }));
    expect(g1.rows.some((row) => row.tieResolution === 'playoff')).toBe(true);
    expect(g1.rows.filter((row) => row.rank === 3)).toHaveLength(1);
    expect(g1.tiePlayoffNotice).toBe(true);
    expect(g2.tiePlayoffNotice).toBe(false);
  });

  it('flags a tie on the last stage, where the table is the placing', () => {
    const [g1, g2] = tables(board({ last: true }));
    // The stage keeps its advanceCount, so guaranteedPlaces alone would hide this tie.
    expect(g1.guaranteedPlaces).toBe(2);
    expect(g1.tiePlayoffNotice).toBe(true);
    expect(g2.tiePlayoffNotice).toBe(false);
  });

  it('stays false with no tie, and while a tied group still has games', () => {
    const snapshot = board();
    const pending = snapshot.matches.find((match) => match.stageId === 'stage-rr' && match.groupNo === 1)!;
    Object.assign(pending, { status: 'pending', scoreA: null, scoreB: null });
    const [g1, g2] = tables(snapshot);
    expect(g1.outstanding).toBe(1);
    expect(g1.tiePlayoffNotice).toBe(false);
    expect(g2.tiePlayoffNotice).toBe(false);
  });
});

describe('public contract v1 — seeding tie notice (issue 550)', () => {
  const notice = (b: ReturnType<typeof seedingTieFixture>) => toPublicTournamentV1(b).results.standings[0].tiePlayoffNotice;

  it('a: flags three tied qualifiers when four advance and advancement is unsubmitted', () => {
    const b = seedingTieFixture();
    expect(toPublicTournamentV1(b).results.standings[0].rows.map(r => r.rank)).toEqual([1, 1, 1, 4]);
    expect(notice(b)).toBe(true);
  });
  it.each(['entry', 'started-match'] as const)('b: hides seeding-only ties after submission via %s', signal => {
    const b = seedingTieFixture();
    if (signal === 'entry') b.entries.push({ ...b.entries[0], stageId: b.stages[1].id });
    else b.matches.find(m => m.stageId === b.stages[1].id)!.actualStartedAt = b.readAt;
    expect(notice(b)).toBe(false);
  });
  it('c: retains last-stage placing ties', () => {
    const b = seedingTieFixture(); b.stages = [b.stages[0]];
    expect(notice(b)).toBe(true);
  });
  it('d: retains ties crossing the advancement line', () => {
    const b = seedingTieFixture(); b.stages[0].config.advanceCount = 2;
    expect(notice(b)).toBe(true);
  });
  it('e: hides ties entirely outside qualification', () => {
    const b = seedingTieFixture(); b.stages[0].config.advanceCount = 1;
    // Reverse every result: team four wins, the three tied teams share second.
    for (const m of b.matches.filter(m => m.stageId === b.stages[0].id)) [m.scoreA, m.scoreB] = [m.scoreB, m.scoreA];
    expect(toPublicTournamentV1(b).results.standings[0].rows.map(r => r.rank)).toEqual([1, 2, 2, 2]);
    expect(notice(b)).toBe(false);
  });
  it.each([false, true])('f: keeps a recorded playoff visible, submitted=%s', submitted => {
    const b = seedingTieFixture();
    b.tieResolutions!.push({ id: 'tr-550', stageId: b.stages[0].id, scope: 'group', groupNo: null, teamIds: ['team-3', 'team-1', 'team-2'], method: 'playoff', createdAt: b.readAt, note: null });
    if (submitted) b.entries.push({ ...b.entries[0], stageId: b.stages[1].id });
    expect(notice(b)).toBe(true);
  });
  it('g: hides unfinished round-robin ties', () => {
    const b = seedingTieFixture();
    Object.assign(b.matches[3], { status: 'pending', scoreA: null, scoreB: null });
    expect(notice(b)).toBe(false);
  });
  it('g: hides Swiss ties until all configured rounds finish', () => {
    const b = seedingTieFixture(); const stage = b.stages[0];
    stage.format = 'swiss'; stage.config = { ...stage.config, format: 'swiss', roundCount: 3, tiebreakRule: 'diff-v1' };
    b.matches = b.matches.map(m => m.stageId === stage.id ? { ...m, matchKey: `swiss:r${m.roundNo}:m${m.id.split('-').at(-1)}` } : m);
    expect(notice(b)).toBe(true);
    stage.config.roundCount = 4;
    expect(notice(b)).toBe(false);
  });
  it('h: leaves the complete grouped double-elimination contract byte-identical', () => {
    const b = gdeConfirmationFixture(4, 2, 'playoff', [1, 2]);
    const current = JSON.stringify(toPublicTournamentV1(b));
    const original = tiePrompt.showsTiePlayoffNotice;
    const legacy = vi.spyOn(tiePrompt, 'showsTiePlayoffNotice').mockImplementation((table, last, finished) => original(table, last, finished));
    try {
      const old = toPublicTournamentV1(b);
      expect(old.results.standings).toEqual([]);
      expect(JSON.stringify(old)).toBe(current);
    } finally { legacy.mockRestore(); }
  });
});
