import { describe, expect, it } from 'vitest';

import type { MatchRecord } from '@/lib/stages/types';

import {
  countMatchesByDivision,
  describeDivisionMatches,
  displayUrl,
  playableMatches,
  posterSubtitle,
  summarizeProgress,
} from './publication-stats';

type Row = Pick<MatchRecord, 'stageId' | 'matchKey' | 'teamAId' | 'teamBId' | 'courtNo' | 'scheduledAt' | 'status'>;

function row(overrides: Partial<Row> = {}): Row {
  return {
    stageId: 's1',
    matchKey: 'rr:g1:r1:m1',
    teamAId: 'a',
    teamBId: 'b',
    courtNo: 1,
    scheduledAt: '2026-10-10T09:00:00+08:00',
    status: 'pending',
    ...overrides,
  };
}

const walkover = (overrides: Partial<Row> = {}) =>
  row({ matchKey: 'se:r1:m1', teamBId: null, courtNo: null, scheduledAt: null, ...overrides });

describe('playableMatches', () => {
  it('drops walkover rows but keeps placeholders still waiting for a team', () => {
    const awaiting = row({ matchKey: 'se:r2:m1', teamAId: null, teamBId: null });
    expect(playableMatches([row(), walkover(), awaiting])).toEqual([row(), awaiting]);
  });

  it('drops a later free pass that has neither teams nor a court yet', () => {
    const laterWalkover = row({
      matchKey: 'de:lb:r1:m1', teamAId: null, teamBId: null, courtNo: null, scheduledAt: null,
    });
    expect(playableMatches([row(), laterWalkover])).toEqual([row()]);
  });
});

describe('countMatchesByDivision', () => {
  const divisions = [{ id: 'd1', name: '男子組' }, { id: 'd2', name: '女子組' }];
  const stages = [{ id: 's1', divisionId: 'd1' }, { id: 's2', divisionId: 'd2' }];

  it('counts playable matches per division in division order', () => {
    expect(countMatchesByDivision(divisions, stages, [
      row(), row(), walkover(), row({ stageId: 's2' }),
    ])).toEqual([
      { id: 'd1', name: '男子組', matchCount: 2, byeCount: 1, stageCount: 1, stagesWithMatches: 1 },
      { id: 'd2', name: '女子組', matchCount: 1, byeCount: 0, stageCount: 1, stagesWithMatches: 1 },
    ]);
  });

  it('gives a division with no matches a zero, and ignores unknown stages', () => {
    expect(countMatchesByDivision(divisions, stages, [row(), row({ stageId: 'gone' })])).toEqual([
      { id: 'd1', name: '男子組', matchCount: 1, byeCount: 0, stageCount: 1, stagesWithMatches: 1 },
      { id: 'd2', name: '女子組', matchCount: 0, byeCount: 0, stageCount: 1, stagesWithMatches: 0 },
    ]);
  });

  it('counts a stage as covered by any row, including a walkover or a reserved swiss row', () => {
    const twoStages = [
      { id: 's1', divisionId: 'd1' }, { id: 's1b', divisionId: 'd1' }, { id: 's2', divisionId: 'd2' },
    ];
    expect(countMatchesByDivision(divisions, twoStages, [
      row(), walkover({ stageId: 's1b' }),
    ])).toEqual([
      { id: 'd1', name: '男子組', matchCount: 1, byeCount: 1, stageCount: 2, stagesWithMatches: 2 },
      { id: 'd2', name: '女子組', matchCount: 0, byeCount: 0, stageCount: 1, stagesWithMatches: 0 },
    ]);
  });
});

describe('describeDivisionMatches', () => {
  it('passes and lists every division when all have matches', () => {
    expect(describeDivisionMatches([
      { id: 'd1', name: '公開組', matchCount: 66, stageCount: 2, stagesWithMatches: 2 },
      { id: 'd2', name: '女子組', matchCount: 25, stageCount: 1, stagesWithMatches: 1 },
    ])).toEqual({ ready: true, detail: '公開組 66 場、女子組 25 場' });
  });

  it('fails and names the divisions without matches', () => {
    expect(describeDivisionMatches([
      { id: 'd1', name: '公開組', matchCount: 66, stageCount: 2, stagesWithMatches: 2 },
      { id: 'd2', name: '女子組', matchCount: 0, stageCount: 1, stagesWithMatches: 0 },
    ])).toEqual({ ready: false, detail: '女子組還沒有賽程（公開組 66 場、女子組 0 場）。' });
  });

  it('fails a partially generated division even though it has matches', () => {
    expect(describeDivisionMatches([
      { id: 'd1', name: '公開組', matchCount: 66, stageCount: 2, stagesWithMatches: 1 },
      { id: 'd2', name: '女子組', matchCount: 25, stageCount: 1, stagesWithMatches: 1 },
    ])).toEqual({
      ready: false,
      detail: '公開組只有部分階段有賽程，需要重新產生（公開組 66 場、女子組 25 場）。',
    });
  });

  it('fails when there are no divisions at all', () => {
    expect(describeDivisionMatches([]).ready).toBe(false);
  });
});

describe('summarizeProgress', () => {
  it('counts done and playing over the playable matches only', () => {
    const stats = summarizeProgress([
      row({ status: 'done' }), row({ status: 'done' }), row({ status: 'playing' }), row(),
      walkover({ status: 'done' }),
    ]);
    expect(stats).toEqual({ total: 4, done: 2, playing: 1, donePercent: 50, playingPercent: 25 });
  });

  it('is all zero for an event without matches', () => {
    expect(summarizeProgress([])).toEqual({ total: 0, done: 0, playing: 0, donePercent: 0, playingPercent: 0 });
  });

  it('never lets the two bar segments exceed the whole', () => {
    const stats = summarizeProgress([
      ...Array.from({ length: 2 }, () => row({ status: 'done' })),
      row({ status: 'playing' }),
    ]);
    expect(stats.donePercent + stats.playingPercent).toBeLessThanOrEqual(100);
  });
});

describe('posterSubtitle', () => {
  it('joins the date range and the venue', () => {
    expect(posterSubtitle(['2026-10-11', '2026-10-10'], '臺北市迎風河濱公園滾球場'))
      .toBe('10/10（六） – 10/11（日） · 臺北市迎風河濱公園滾球場');
  });

  it('writes one day once and drops a missing venue', () => {
    expect(posterSubtitle(['2026-10-10'], null)).toBe('10/10（六）');
    expect(posterSubtitle(['2026-10-10'], '  ')).toBe('10/10（六）');
  });

  it('keeps the venue alone when no day is set', () => {
    expect(posterSubtitle([], '市立體育館')).toBe('市立體育館');
    expect(posterSubtitle([], null)).toBe('');
  });
});

describe('displayUrl', () => {
  it('drops the scheme and trailing slash for the typed-in fallback', () => {
    expect(displayUrl('https://app.example.test/p/autumn-open')).toBe('app.example.test/p/autumn-open');
    expect(displayUrl('http://localhost:3100/p/x/')).toBe('localhost:3100/p/x');
  });
});
