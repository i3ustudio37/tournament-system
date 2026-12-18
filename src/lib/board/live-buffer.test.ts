import { describe, expect, it } from 'vitest';
import { liveBufferWarnings, type LiveFinishedMatch, type LiveTarget } from './live-buffer';

const target: LiveTarget = { id: 'next', stageId: 'final', matchKey: 'se:r1:m1', teamAId: 'a', teamBId: 'b', courtNo: 4 };
const names = new Map([['a', '甲隊'], ['b', '乙隊']]);
const previous: LiveFinishedMatch[] = [
  { id: 'old', stageId: 'prelim', teamAId: 'b', teamBId: 'a', matchNo: 1, actualFinishedAt: '2026-12-06T23:35:00+08:00', bufferMinutes: 45 },
  { id: 'prior-a', stageId: 'prelim', teamAId: 'a', teamBId: 'c', matchNo: 2, actualFinishedAt: '2026-12-06T23:57:00+08:00', bufferMinutes: 8 },
  { id: 'prior-b', stageId: 'intermediate', teamAId: 'd', teamBId: 'b', matchNo: 3, actualFinishedAt: '2026-12-06T23:58:00+08:00', bufferMinutes: 10 },
];

describe('live rest warnings', () => {
  it('uses each team’s latest finished match and its stage buffer across stages and midnight', () => {
    const result = liveBufferWarnings([target], previous, names, Date.parse('2026-12-07T00:01:00+08:00'));
    expect(result.warnings.map(({ message }) => message)).toEqual([
      '甲隊在第 2 場後休息不足，最早 00:05 可開始',
      '乙隊在第 3 場後休息不足，最早 00:08 可開始',
    ]);
  });

  it('expires exactly at the boundary and keeps the key stable while only time changes', () => {
    const early = liveBufferWarnings([target], previous, names, Date.parse('2026-12-07T00:04:59.999+08:00'));
    const boundary = liveBufferWarnings([target], previous, names, Date.parse('2026-12-07T00:05:00+08:00'));
    expect(boundary.warnings.map(({ teamId }) => teamId)).toEqual(['b']);
    expect(boundary.warningKey).toBe(early.warningKey);
    expect(liveBufferWarnings([target], previous, names, Date.parse('2026-12-07T00:08:00+08:00')).warnings).toEqual([]);
  });

  it('ignores legacy rows without a finish and one-sided bye rows', () => {
    const legacyAndBye: LiveFinishedMatch[] = [
      { ...previous[0], actualFinishedAt: null },
      { ...previous[0], teamBId: null },
    ];
    expect(liveBufferWarnings([target], legacyAndBye, names, Date.parse('2026-12-06T23:58:00+08:00')).warnings).toEqual([]);
  });

  it('skips a forfeit before start and still warns after a forfeit with an actual finish', () => {
    // The finish trigger leaves actual_finished_at null when a pending match is forfeited.
    const forfeit: LiveFinishedMatch = { ...previous[1], id: 'forfeit', actualFinishedAt: null };
    const now = Date.parse('2026-12-07T00:01:00+08:00');
    expect(liveBufferWarnings([target], [forfeit], names, now).warnings).toEqual([]);
    expect(liveBufferWarnings([target], [{ ...forfeit, actualFinishedAt: previous[1].actualFinishedAt }], names, now).warnings)
      .toMatchObject([{ teamId: 'a', previousMatchId: 'forfeit', previousFinishedAt: previous[1].actualFinishedAt }]);
  });

  it('can warn for the known team on a target with an unfilled slot', () => {
    const result = liveBufferWarnings([{ ...target, teamBId: null }], previous, names, Date.parse('2026-12-06T23:58:00+08:00'));
    expect(result.warnings.map(({ teamId }) => teamId)).toEqual(['a']);
  });
});
