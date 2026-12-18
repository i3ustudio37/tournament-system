/**
 * 抽籤 as a way to settle a tie: the 比序 label, the three-way line under the
 * table, and the organizer / desktop pages that show them.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { StandingsBlock } from '@/app/(app)/t/[id]/standings/StandingsBlock';
import { PublicStandings } from '@/app/p/[slug]/PublicStandings';
import publicStandingsStyles from '@/app/p/[slug]/panels.module.css';
import { NEW_SWISS_TIEBREAK_RULE, type TiebreakRule } from '@/lib/engine';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

import {
  decidedByLabel,
  standingDecidedByLabel,
  TIE_LOT_NOTICE,
  TIE_PLAYOFF_NOTICE,
  TIE_PLAYOFF_OR_LOT_NOTICE,
  tieNoticeText,
} from './ranking-text';
import { buildStageStandings } from './results';
import { showsTiePlayoffNotice, tiePlayoffNoticeText } from './tie-prompt';
import { readTieResolutionRow } from './tie-resolution-records';
import type { MatchRecord, StageRecord } from './types';

const LOT = '比序相同，由大會抽籤決定最終名次';
const PLAYOFF = '比序相同，由大會加賽決定最終名次';
const BOTH = '比序相同，由大會加賽或抽籤決定最終名次';

describe('constants', () => {
  it('spell the three lines exactly', () => {
    expect(TIE_LOT_NOTICE).toBe(LOT);
    expect(TIE_PLAYOFF_NOTICE).toBe(PLAYOFF);
    expect(TIE_PLAYOFF_OR_LOT_NOTICE).toBe(BOTH);
  });
});

describe('decidedByLabel: 抽籤 only for a lot record (T2)', () => {
  const rules: [string, TiebreakRule][] = [['diff-v1', 'diff-v1'], ['ratio-v1', 'ratio-v1'], ['swiss rule', NEW_SWISS_TIEBREAK_RULE]];
  describe.each(rules)('%s', (_name, rule) => {
    it('lot method reads 抽籤', () => {
      expect(decidedByLabel(rule, 'tieResolution', undefined, 'lot')).toBe('抽籤');
    });
    it.each([['playoff', 'playoff' as const], ['null', null], ['omitted', undefined]])('%s method reads 加賽', (_label, method) => {
      expect(decidedByLabel(rule, 'tieResolution', undefined, method)).toBe('加賽');
    });
    it.each(['headToHead', 'pointsDiff', 'pointsFor', 'pointsRatio', 'wins', null] as const)('lot method does not change criterion %s', (criterion) => {
      expect(decidedByLabel(rule, criterion, undefined, 'lot')).toBe(decidedByLabel(rule, criterion));
    });
  });

  it('standingDecidedByLabel: lot row reads 抽籤 with or without a criterion', () => {
    expect(standingDecidedByLabel('diff-v1', { decidedBy: null, tieResolution: 'lot' })).toBe('抽籤');
    expect(standingDecidedByLabel('diff-v1', { decidedBy: 'pointsDiff', tieResolution: 'lot' })).toBe('抽籤');
  });
  it('standingDecidedByLabel: playoff row reads 加賽, plain row keeps its criterion', () => {
    expect(standingDecidedByLabel('diff-v1', { decidedBy: null, tieResolution: 'playoff' })).toBe('加賽');
    expect(standingDecidedByLabel('diff-v1', { decidedBy: 'headToHead', tieResolution: null })).toBe('對戰關係');
  });
});

describe('tieNoticeText truth table (T3)', () => {
  it.each([[['lot']], [['lot', 'lot']]])('all lot %j and nothing open: 抽籤 line', (methods) => {
    expect(tieNoticeText(methods, false)).toBe(LOT);
  });
  it.each([[['playoff']], [['playoff', 'playoff']]])('all playoff %j and nothing open: 加賽 line', (methods) => {
    expect(tieNoticeText(methods, false)).toBe(PLAYOFF);
  });
  it('lot and playoff together: both line', () => {
    expect(tieNoticeText(['lot', 'playoff'], false)).toBe(BOTH);
  });
  it.each([false, true])('no methods, unresolved=%s: both line', (open) => {
    expect(tieNoticeText([], open)).toBe(BOTH);
  });
  it.each([[['lot']], [['playoff']]])('%j with an open tie: both line', (methods) => {
    expect(tieNoticeText(methods, true)).toBe(BOTH);
  });
  it('an unknown method: both line', () => {
    expect(tieNoticeText(['lot', 'other'], false)).toBe(BOTH);
  });
});

const T = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEAMS = [1, 2, 3, 4, 5, 6].map((n) => ({ id: T(n), name: `T${n}`, seed: null }));

let k = 0;
function done(a: number, sa: number, sb: number, b: number): MatchRecord {
  k += 1;
  return {
    id: `mn${k}`, stageId: 's1', matchKey: `rr:g1:r${k}:m1`, roundNo: k, groupNo: 1,
    teamAId: T(a), teamBId: T(b), scoreA: sa, scoreB: sb,
    matchNo: k, courtNo: 1, scheduledAt: '2026-10-10T09:00:00+08:00', exactTime: true, conditional: false, status: 'done',
  };
}
const stage: StageRecord = {
  id: 's1', stageOrder: 1, name: '預賽', format: 'round_robin', divisionId: 'd', status: 'active',
  config: {
    format: 'round_robin', pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    groupCount: 1, advanceCount: 2, tiebreakRule: 'h2h-ratio-v1',
  },
};
const cycle = (a: number, b: number, c: number) => [done(a, 13, 7, b), done(b, 13, 7, c), done(c, 13, 7, a)];
const beats = (winners: number[], losers: number[]) => winners.flatMap((w) => losers.map((l) => done(w, 13, 0, l)));
const record = (id: string, teamIds: number[], method: 'playoff' | 'lot') =>
  readTieResolutionRow({ id, stage_id: 's1', group_no: null, scope: 'group', team_ids: teamIds.map(T), method, created_at: '2026-10-08T00:00:00Z' })!;
const build = (matches: MatchRecord[], records: ReturnType<typeof record>[], advanceCount: number | null, teams = TEAMS) =>
  buildStageStandings({
    manualRankings: [], stage: { ...stage, config: { ...stage.config, advanceCount } }, matches, teams, entries: [], tieResolutions: records,
  }).tables[0];
const noticeOf = (table: ReturnType<typeof build>, last: boolean) => {
  const text = tiePlayoffNoticeText(table, 'h2h-ratio-v1', 'round_robin', last);
  expect(text !== null).toBe(showsTiePlayoffNotice(table, last));
  return text;
};

/** T1-T3 cycle at the top, T4 > T5 > T6 in a strict order below. */
const topCycle = () => [...cycle(1, 2, 3), ...beats([1, 2, 3], [4, 5, 6]), done(4, 13, 7, 5), done(5, 13, 7, 6), done(4, 13, 7, 6)];
/** T1-T3 cycle at the top, T4-T6 cycle below: two open ties. */
const twoCycles = () => [...cycle(1, 2, 3), ...cycle(4, 5, 6), ...beats([1, 2, 3], [4, 5, 6])];

describe('tiePlayoffNoticeText on a table (T4)', () => {
  it('4a: one tie settled by lot, no other shared rank: 抽籤 line', () => {
    const table = build(topCycle(), [record('r1', [3, 1, 2], 'lot')], 2);
    expect(noticeOf(table, false)).toBe(LOT);
  });
  it('4b: the same tie settled by playoff: 加賽 line', () => {
    const table = build(topCycle(), [record('r1', [3, 1, 2], 'playoff')], 2);
    expect(noticeOf(table, false)).toBe(PLAYOFF);
  });
  it('4c: one tie settled by lot, another still open and deciding: both line', () => {
    const table = build(twoCycles(), [record('r1', [3, 1, 2], 'lot')], null);
    expect(noticeOf(table, true)).toBe(BOTH);
  });
  it('4d: earlier stage, tie settled by lot, eliminated teams still share a rank: both line', () => {
    const table = build(twoCycles(), [record('r1', [3, 1, 2], 'lot')], 3);
    expect(noticeOf(table, false)).toBe(BOTH);
  });
  it('4e: no tie at all: null', () => {
    const strict = [...beats([1], [2, 3, 4, 5, 6]), ...beats([2], [3, 4, 5, 6]), ...beats([3], [4, 5, 6]), ...beats([4], [5, 6]), ...beats([5], [6])];
    const table = build(strict, [], 2);
    expect(noticeOf(table, true)).toBeNull();
    expect(noticeOf(table, false)).toBeNull();
  });
});

// ---- Organizer and desktop pages (T7) ----

const T4 = TEAMS.slice(0, 4);
/** Perfect cycle among T1-T3, all beat T4: the shape tie-b4 uses. */
const CYCLE4 = () => [...cycle(1, 2, 3), ...beats([1, 2, 3], [4])];
const stages = [stage, { ...stage, id: 's2', stageOrder: 2, name: '決賽', format: 'single_elim' as const, status: 'draft' as const }];
const tables4 = (method: 'playoff' | 'lot') => build(CYCLE4(), [record('r1', [3, 1, 2], method)], 2, T4);

const organizerHtml = (method: 'playoff' | 'lot') => {
  const table = tables4(method);
  return renderToStaticMarkup(createElement(StandingsBlock, {
    table, stageName: '預賽', nextStageName: '決賽', tiebreakRule: 'h2h-ratio-v1',
    teamNames: new Map(T4.map((team) => [team.id, team.name])),
    tiePlayoffNotice: showsTiePlayoffNotice(table, false),
    tiePlayoffNoticeText: tiePlayoffNoticeText(table, 'h2h-ratio-v1', 'round_robin', false) ?? undefined,
  }));
};
const publicFull = (method: 'playoff' | 'lot') => renderToStaticMarkup(createElement(PublicStandings, {
  stages, matches: CYCLE4(), entries: [], tieResolutions: [record('r1', [3, 1, 2], method)],
  teams: T4.map((team, i) => ({ ...team, org: null, divisionId: 'd', teamNo: i + 1, ...EMPTY_TEAM_STAFF })),
}));
const publicHtml = (method: 'playoff' | 'lot') => {
  const html = publicFull(method);
  return html.slice(html.indexOf(`class="${publicStandingsStyles.desktopStandings}"`), html.indexOf(`class="${publicStandingsStyles.mobileStandings}"`));
};
const decidedCells = (html: string) => [...html.matchAll(/<span class="[^"]*decidedBy[^"]*">([^<]*)<\/span>/g)].map((match) => match[1]);
const noticeLines = (html: string) => [...html.matchAll(/<p class="standings-tie-playoff[^"]*">([^<]*)<\/p>/g)].map((match) => match[1]);

describe('organizer and public desktop pages (T7)', () => {
  it('7a: lot record: 比序 column reads 抽籤 on the organizer and the public desktop page', () => {
    expect(decidedCells(organizerHtml('lot'))).toEqual(['抽籤', '抽籤', '抽籤']);
    expect(decidedCells(publicHtml('lot'))).toEqual(['抽籤', '抽籤', '抽籤']);
  });
  it('7b: lot record: the line under the table is the 抽籤 line on both pages', () => {
    expect(noticeLines(organizerHtml('lot'))).toEqual([LOT]);
    expect(noticeLines(publicHtml('lot'))).toEqual([LOT]);
  });
  it('7c: playoff record: 比序 column reads 加賽 and the line is the 加賽 line', () => {
    expect(decidedCells(organizerHtml('playoff'))).toEqual(['加賽', '加賽', '加賽']);
    expect(decidedCells(publicHtml('playoff'))).toEqual(['加賽', '加賽', '加賽']);
    expect(noticeLines(organizerHtml('playoff'))).toEqual([PLAYOFF]);
    expect(noticeLines(publicHtml('playoff'))).toEqual([PLAYOFF]);
  });
  it('7d: rank badge and narrow rank mark keep showing 抽籤 for lot and 加賽 for playoff (unchanged from the base)', () => {
    const badges = (html: string) => [...html.matchAll(/<span class="[^"]*tieMark[^"]*">(?:<[^>]*>)*([^<]*)</g)].map((match) => match[1]);
    expect(badges(organizerHtml('lot'))).toEqual(['抽籤', '抽籤', '抽籤']);
    expect(badges(organizerHtml('playoff'))).toEqual(['加賽', '加賽', '加賽']);
    const marks = (html: string) => [...html.matchAll(/<span[^>]*data-rank-tie-mark[^>]*>([^<]*)<\/span>/g)].map((match) => match[1]);
    expect(marks(publicFull('lot'))).toEqual(['抽籤', '抽籤', '抽籤']);
    expect(marks(publicFull('playoff'))).toEqual(['加賽', '加賽', '加賽']);
  });
});
