import { describe, expect, it } from 'vitest';
import { advancementSeatMismatch } from './advancement-seat-mismatch';
import { seatMismatchFixture } from './advancement-seat-mismatch-fixture';

describe('fixed crossover seat mismatch', () => {
  it.each(['single_elim', 'double_elim'] as const)('detects swapped ranks for %s, disappears after reseating', (format) => {
    const f = seatMismatchFixture(format);
    expect(advancementSeatMismatch(f.input())).toBe('none');
    f.swap();
    expect(advancementSeatMismatch(f.input())).toBe('mismatch');
    for (const match of f.snapshot.matches.filter((match) => match.stageId === f.target.id)) {
      for (const side of ['teamAId', 'teamBId'] as const) {
        if (match[side] === 't1') match[side] = 't2';
        else if (match[side] === 't2') match[side] = 't1';
      }
    }
    expect(advancementSeatMismatch(f.input())).toBe('none');
  });
  it('compares after a replacement chain inherits its seat, without deleting withdrawn teams from results', () => {
    const f = seatMismatchFixture();
    f.ops.overrides = [ ['t1', 'replacement'], ['replacement', 'final'] ].map(([teamId, replacementTeamId], index) => ({
      stageId: f.source.id, teamId, replacementTeamId, kind: 'withdrawn', createdAt: `2026-11-12T00:00:0${index}Z`,
    }));
    f.ops.entries = f.ops.entries.map((entry) => entry.stageId === f.target.id && entry.teamId === 't1' ? { ...entry, teamId: 'final' } : entry);
    f.snapshot.matches = f.snapshot.matches.map((match) => match.stageId === f.target.id ? { ...match,
      teamAId: match.teamAId === 't1' ? 'final' : match.teamAId, teamBId: match.teamBId === 't1' ? 'final' : match.teamBId } : match);
    expect(advancementSeatMismatch(f.input())).toBe('none');
    f.swap();
    expect(advancementSeatMismatch(f.input())).toBe('mismatch');
  });
  it('still detects after the receiving stage has scores and later-round teams', () => {
    const f = seatMismatchFixture(); f.swap();
    const match = f.snapshot.matches.find((match) => match.stageId === f.target.id)!;
    Object.assign(match, { scoreA: 13, scoreB: 2, status: 'done' });
    expect(advancementSeatMismatch(f.input())).toBe('mismatch');
  });
  it('ignores later-round slots when first-round seats agree and does not mutate input', () => {
    const f = seatMismatchFixture();
    Object.assign(f.snapshot.matches.find((match) => match.matchKey === 'se:r2:m1')!, { teamAId: 't4', teamBId: 't3', scoreA: 13, scoreB: 2, status: 'done' });
    const before = structuredClone(f.input());
    expect(advancementSeatMismatch(f.input())).toBe('none');
    expect(f.input()).toEqual(before);
  });
  it.each(['draw', 'unsubmitted', 'different-set', 'unfinished', 'tied', 'unequal', 'best-next', 'non-grouped', 'non-rr', 'non-elimination', 'undecided', 'missing-match'])( 'does not warn for %s', (scenario) => {
    const f = seatMismatchFixture(); f.swap();
    if (scenario === 'draw') f.target.config.pairingRule = 'draw-v1';
    if (scenario === 'unsubmitted') f.ops.entries = f.ops.entries.filter((entry) => entry.stageId !== f.target.id);
    if (scenario === 'different-set') f.ops.entries.find((entry) => entry.stageId === f.target.id)!.teamId = 'other';
    if (scenario === 'unfinished') Object.assign(f.snapshot.matches[0], { status: 'pending', scoreA: null, scoreB: null });
    if (scenario === 'tied') {
      f.source.config.allowDraws = true;
      Object.assign(f.snapshot.matches[0], { scoreA: 5, scoreB: 5 });
    }
    if (scenario === 'unequal') f.source.config.groupAdvanceCounts = [1, 3];
    if (scenario === 'best-next') f.target.config.byeRule = 'fill-best-next';
    if (scenario === 'non-grouped') f.source.config.groupCount = 1;
    if (scenario === 'non-rr') f.source.format = 'group_double_elim';
    if (scenario === 'non-elimination') f.target.format = 'round_robin';
    if (scenario === 'undecided') f.source.config.advanceCount = 3;
    if (scenario === 'missing-match') f.snapshot.matches = f.snapshot.matches.filter((match) => match.matchKey !== 'se:r1:m1');
    expect(advancementSeatMismatch(f.input())).toBe('none');
  });
});
