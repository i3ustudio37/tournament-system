/** #19 B4: tie prompts, record usage, the panel and the record action. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(async () => ({ id: 'owner' })),
  getTournamentDetail: vi.fn(),
  listDivisionTargets: vi.fn(),
  createClient: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  maybeSingle: vi.fn(),
  readScheduleRevision: vi.fn(async () => 7),
  recordTieResolutionAtomically: vi.fn(),
  deleteTieResolutionAtomically: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listDivisionTargets: mocks.listDivisionTargets,
}));
vi.mock('@/lib/stages/repository', () => ({ readScheduleRevision: mocks.readScheduleRevision }));
vi.mock('@/lib/stages/tie-resolutions', () => ({
  recordTieResolutionAtomically: mocks.recordTieResolutionAtomically,
  deleteTieResolutionAtomically: mocks.deleteTieResolutionAtomically,
}));

import { recordTieResolution, deleteTieResolution } from '@/app/(app)/t/[id]/standings/tie-actions';
import { TieResolutionPanel } from '@/app/(app)/t/[id]/standings/TieResolutionPanel';
import { StandingsBlock } from '@/app/(app)/t/[id]/standings/StandingsBlock';
import { PublicStandings } from '@/app/p/[slug]/PublicStandings';
import publicStandingsStyles from '@/app/p/[slug]/panels.module.css';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

import { standingDecidedByLabel, TIE_LOT_NOTICE, TIE_PLAYOFF_NOTICE, TIE_PLAYOFF_OR_LOT_NOTICE } from './ranking-text';
import { buildStageStandings } from './results';
import { showsTiePlayoffNotice, stageTieRecords, teamSetKey, unresolvedTies, usedResolutionKeys } from './tie-prompt';
import { readTieResolutionRow, TIE_RESOLUTION_ERRORS } from './tie-resolution-records';
import type { MatchRecord, StageRecord } from './types';

const T = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEAMS = [1, 2, 3, 4].map((n) => ({ id: T(n), name: `T${n}`, seed: null }));

let k = 0;
function done(a: number, sa: number, sb: number, b: number, status: MatchRecord['status'] = 'done'): MatchRecord {
  k += 1;
  return {
    id: `m${k}`, stageId: 's1', matchKey: `rr:g1:r${k}:m1`, roundNo: k, groupNo: 1,
    teamAId: T(a), teamBId: T(b), scoreA: status === 'done' ? sa : null, scoreB: status === 'done' ? sb : null,
    matchNo: k, courtNo: 1, scheduledAt: '2026-10-10T09:00:00+08:00', exactTime: true, conditional: false, status,
  };
}
const stage: StageRecord = {
  id: 's1', stageOrder: 1, name: '預賽', format: 'round_robin', divisionId: 'd', status: 'active',
  config: {
    format: 'round_robin', pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    groupCount: 1, advanceCount: 2, tiebreakRule: 'h2h-ratio-v1',
  },
};
// T1, T2, T3 in a perfect cycle; all beat T4. Two advance: the line cuts the tie.
const CYCLE = () => [
  done(1, 13, 7, 2), done(2, 13, 7, 3), done(3, 13, 7, 1),
  done(1, 13, 0, 4), done(2, 13, 0, 4), done(3, 13, 0, 4),
];
const record = (id: string, teamIds: string[], method = 'playoff') =>
  readTieResolutionRow({ id, stage_id: 's1', group_no: null, scope: 'group', team_ids: teamIds, method, created_at: '2026-10-08T00:00:00Z' })!;
const table = (matches: MatchRecord[], records: ReturnType<typeof record>[] = [], config = stage.config) =>
  buildStageStandings({ manualRankings: [], stage: { ...stage, config }, matches, teams: TEAMS, entries: [], tieResolutions: records }).tables[0];

describe('unresolvedTies', () => {
  it('offers the tie the advancement line runs through', () => {
    expect(unresolvedTies(table(CYCLE()), false)).toEqual([{ teamIds: [T(1), T(2), T(3)], rank: 1 }]);
  });

  it('offers nothing while the group is unfinished', () => {
    const matches = CYCLE();
    matches[5] = { ...matches[5], status: 'pending', scoreA: null, scoreB: null };
    expect(unresolvedTies(table(matches), false)).toEqual([]);
  });

  it('offers nothing once a record ordered the tie', () => {
    expect(unresolvedTies(table(CYCLE(), [record('r1', [T(3), T(1), T(2)])]), false)).toEqual([]);
  });

  it('a qualifying tie is offered with explicit seeding opt-in, with legacy and last-stage defaults unchanged', () => {
    const config = { ...stage.config, advanceCount: 3 };
    expect(unresolvedTies(table(CYCLE(), [], config), false)).toEqual([]);
    expect(unresolvedTies(table(CYCLE(), [], config), false, true, { seedingTies: true })).toHaveLength(1);
    expect(unresolvedTies(table(CYCLE(), [], { ...config, advanceCount: null }), true)).toHaveLength(1);
  });
});

describe('issue 330: 比序相同，由大會加賽決定最終名次', () => {
  it('is said for an open tie and for one a record ordered, not otherwise', () => {
    expect(TIE_PLAYOFF_NOTICE).toBe('比序相同，由大會加賽決定最終名次');
    expect(showsTiePlayoffNotice(table(CYCLE()), false)).toBe(true);
    expect(showsTiePlayoffNotice(table(CYCLE(), [record('r1', [T(3), T(1), T(2)], 'lot')]), false)).toBe(true);
    const unfinished = CYCLE();
    unfinished[5] = { ...unfinished[5], status: 'pending', scoreA: null, scoreB: null };
    expect(showsTiePlayoffNotice(table(unfinished), false)).toBe(false);
    expect(showsTiePlayoffNotice(table(CYCLE(), [], { ...stage.config, advanceCount: 3 }), false)).toBe(false);
    expect(showsTiePlayoffNotice(table(CYCLE()), false, false)).toBe(false);
  });

  it('StandingsBlock writes the sentence once under the table, only when asked', () => {
    const props = {
      table: table(CYCLE()), stageName: '預賽', nextStageName: '決賽', tiebreakRule: 'h2h-ratio-v1' as const,
      teamNames: new Map(TEAMS.map((team) => [team.id, team.name])),
    };
    const shown = renderToStaticMarkup(createElement(StandingsBlock, { ...props, tiePlayoffNotice: true }));
    expect(shown.split(TIE_PLAYOFF_NOTICE)).toHaveLength(2);
    expect(shown.indexOf(TIE_PLAYOFF_NOTICE)).toBeGreaterThan(shown.indexOf('</table>'));
    expect(renderToStaticMarkup(createElement(StandingsBlock, props))).not.toContain(TIE_PLAYOFF_NOTICE);
  });

  it('the public standings say it for the tied group, before and after the record', () => {
    const render = (records: ReturnType<typeof record>[]) => renderToStaticMarkup(createElement(PublicStandings, {
      stages: [stage, { ...stage, id: 's2', stageOrder: 2, name: '決賽', format: 'single_elim', status: 'draft' }],
      matches: CYCLE(), entries: [], tieResolutions: records,
      teams: TEAMS.map((team, i) => ({ ...team, org: null, divisionId: 'd', teamNo: i + 1, ...EMPTY_TEAM_STAFF })),
    }));
    const wideGroup = (html: string) => html.slice(html.indexOf(`class="${publicStandingsStyles.desktopStandings}"`), html.indexOf(`class="${publicStandingsStyles.mobileStandings}"`));
    const open = wideGroup(render([]));
    const wideRows = (html: string) => html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>')).split('</tr>').slice(0, -1);
    expect(open.indexOf(TIE_PLAYOFF_OR_LOT_NOTICE)).toBeGreaterThan(-1);
    expect(open.indexOf(TIE_PLAYOFF_OR_LOT_NOTICE)).toBeLessThan(open.indexOf('<table'));
    expect(wideRows(open).map((row) => row.includes('data-rank-tie-mark'))).toEqual([true, true, true, false]);

    const resolved = wideGroup(render([record('r1', [T(3), T(1), T(2)], 'lot')]));
    expect(resolved).toContain(TIE_LOT_NOTICE);
    expect(resolved).not.toContain('>並列<');
    expect(wideRows(resolved).map((row) => row.includes('>抽籤<'))).toEqual([true, true, true, false]);
    const separated = renderToStaticMarkup(createElement(PublicStandings, {
      stages: [stage], matches: [done(1, 13, 7, 2), done(1, 13, 7, 3), done(2, 13, 7, 3)], entries: [],
      teams: TEAMS.map((team, i) => ({ ...team, org: null, divisionId: 'd', teamNo: i + 1, ...EMPTY_TEAM_STAFF })),
    }));
    expect(separated).not.toContain(TIE_PLAYOFF_NOTICE);
  });
});

describe('比序 column for a recorded tie (issue 103 X4)', () => {
  it('labels every team of the resolved group, the last one included', () => {
    const resolved = table(CYCLE(), [record('r1', [T(3), T(1), T(2)])]);
    const labels = resolved.standings.map((row) => standingDecidedByLabel('h2h-ratio-v1', row));
    expect(labels).toEqual(['加賽', '加賽', '加賽', null]);

    const html = renderToStaticMarkup(createElement(StandingsBlock, {
      table: resolved, stageName: '預賽', nextStageName: '決賽', tiebreakRule: 'h2h-ratio-v1',
      teamNames: new Map(TEAMS.map((team) => [team.id, team.name])),
    }));
    // Three rank badges plus three 比序 cells.
    expect(html.match(/>加賽</g)).toHaveLength(6);
  });

  it('keeps the deciding step for teams outside any recorded tie', () => {
    expect(standingDecidedByLabel('h2h-ratio-v1', { decidedBy: 'pointsRatio', tieResolution: null })).toBe('相關隊伍商率');
    expect(standingDecidedByLabel('h2h-ratio-v1', { decidedBy: null })).toBeNull();
  });
});

describe('record usage', () => {
  it('marks a matching record used and a stale one unused', () => {
    const used = record('r1', [T(3), T(1), T(2)]);
    const stale = record('r2', [T(1), T(2)]);
    const t = table(CYCLE(), [used, stale]);
    expect(usedResolutionKeys([t])).toEqual(new Set([teamSetKey([T(1), T(2), T(3)])]));
    expect(stageTieRecords([used, stale], 's1', [t]).map((r) => [r.id, r.used])).toEqual([['r1', true], ['r2', false]]);
  });
});

describe('TieResolutionPanel', () => {
  const scope = { tournamentId: 't', divisionId: 'd', stageId: 's1', groupNo: null };
  it('offers to record a tie and lists records with delete', () => {
    const html = renderToStaticMarkup(createElement(TieResolutionPanel, {
      scope,
      ties: [{ rank: 1, teams: [{ teamId: T(1), name: 'T1' }, { teamId: T(2), name: 'T2' }] }],
      records: [{ id: 'r9', names: ['T2', 'T1'], method: 'lot', note: null, used: false }],
      frozen: false, revision: 7,
    }));
    expect(html).toContain('記錄加賽結果');
    expect(html).toContain('第 1 名並列：T1、T2');
    expect(html).toContain('這筆加賽結果目前沒有用到');
    // #330: an older 抽籤 record keeps its mark.
    expect(html).toContain('>抽籤<');
    expect(html).toContain('刪除');
  });

  it('frozen after advancement: no write controls', () => {
    const html = renderToStaticMarkup(createElement(TieResolutionPanel, {
      scope,
      ties: [{ rank: 1, teams: [{ teamId: T(1), name: 'T1' }, { teamId: T(2), name: 'T2' }] }],
      records: [{ id: 'r9', names: ['T2', 'T1'], method: 'playoff', note: '13：9', used: true }],
      frozen: true, revision: 7,
    }));
    expect(html).toContain('晉級送出後無法再新增或刪除加賽結果');
    expect(html).not.toContain('記錄加賽結果');
    expect(html).not.toContain('name="resolutionId"');
    expect(html).toContain('加賽：T2 → T1（13：9）');
  });

  it('renders nothing when there is nothing to record or list', () => {
    expect(renderToStaticMarkup(createElement(TieResolutionPanel, { scope, ties: [], records: [], frozen: false, revision: 7 }))).toBe('');
  });
});

describe('recordTieResolution action', () => {
  const TID = '10000000-0000-4000-8000-000000000001';
  const DID = '20000000-0000-4000-8000-000000000001';
  const SID = '50000000-0000-4000-8000-000000000001';
  const form = (fields: Record<string, string | string[]>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries({ tournamentId: TID, divisionId: DID, stageId: SID, schedule_revision: '7', ...fields })) {
      for (const item of Array.isArray(value) ? value : [value]) data.append(key, item);
    }
    return data;
  };
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireUser.mockResolvedValue({ id: 'owner' });
    mocks.readScheduleRevision.mockResolvedValue(7);
    mocks.getTournamentDetail.mockResolvedValue({ id: TID });
    mocks.listDivisionTargets.mockResolvedValue([{ id: DID }]);
    mocks.createClient.mockResolvedValue({ from: mocks.from });
    mocks.from.mockReturnValue({ select: mocks.select });
    mocks.select.mockReturnValue({ eq: mocks.eq });
    mocks.eq.mockReturnValue({ eq: mocks.eq, maybeSingle: mocks.maybeSingle });
    mocks.maybeSingle.mockResolvedValue({ data: { format: 'round_robin', config: { tiebreakRule: 'ratio-v1' } }, error: null });
    mocks.recordTieResolutionAtomically.mockResolvedValue({ ok: true, revision: 8, id: 'r1' });
    mocks.deleteTieResolutionAtomically.mockResolvedValue({ ok: true, revision: 8 });
  });

  const initial = { error: null, savedAt: null };

  it.each(['different', 'same', 'delete'])('protects B’s record from an older %s submission', async (attempt) => {
    const original = { id: T(9), teamIds: [T(2), T(1)], method: 'lot', note: 'B' };
    let record: typeof original | null = original;
    let revision = 8;
    mocks.readScheduleRevision.mockResolvedValueOnce(revision);
    mocks.recordTieResolutionAtomically.mockImplementation(async (_, expected, input) => {
      if (expected !== revision) return { ok: false, code: 'stale_revision' };
      record = { id: original.id, teamIds: input.teamIds, method: input.method, note: input.note };
      return { ok: true, id: original.id, revision: ++revision };
    });
    mocks.deleteTieResolutionAtomically.mockImplementation(async (_, expected) => {
      if (expected !== revision) return { ok: false, code: 'stale_revision' };
      record = null;
      return { ok: true, revision: ++revision };
    });
    const result = attempt === 'delete'
      ? await deleteTieResolution(initial, form({ resolutionId: original.id }))
      : await recordTieResolution(initial, form(attempt === 'same'
        ? { order: original.teamIds, method: original.method, note: ' B ' }
        : { order: [T(1), T(2)], method: 'playoff', note: 'A' }));
    expect(result).toMatchObject({ code: 'stale_revision', error: TIE_RESOLUTION_ERRORS.stale_revision, savedAt: null });
    expect({ record, revision }).toEqual({ record: original, revision: 8 });
  });

  it.each([
    ['missing', []], ['duplicate', ['7', '7']], ['empty', ['']], ['whitespace', [' 7 ']],
    ['negative', ['-1']], ['fraction', ['7.0']], ['exponent', ['7e0']],
    ['unsafe', [String(Number.MAX_SAFE_INTEGER)]],
  ])('rejects a %s version before either RPC', async (_, revision) => {
    const fields = { schedule_revision: revision };
    const save = await recordTieResolution(initial, form({ ...fields, order: [T(2), T(1)] }));
    const remove = await deleteTieResolution(initial, form({ ...fields, resolutionId: T(9) }));
    expect(mocks.recordTieResolutionAtomically).not.toHaveBeenCalled();
    expect(mocks.deleteTieResolutionAtomically).not.toHaveBeenCalled();
    for (const state of [save, remove]) expect(state).toMatchObject({ code: 'stale_revision', savedAt: null });
  });

  it('sends the order, method, trimmed note and current revision', async () => {
    const state = await recordTieResolution({ error: null, savedAt: null },
      form({ method: 'lot', order: [T(2), T(1)], note: '  抽籤  ', groupNo: '2' }));
    expect(state.error).toBeNull();
    expect(mocks.recordTieResolutionAtomically).toHaveBeenCalledWith(TID, 7, {
      stageId: SID, scope: 'group', groupNo: 2, teamIds: [T(2), T(1)], method: 'lot', note: '抽籤',
    });
    expect(mocks.revalidatePath).toHaveBeenCalled();
  });

  it('issue 330: a form without a method records a play-off', async () => {
    const state = await recordTieResolution({ error: null, savedAt: null }, form({ order: [T(2), T(1)] }));
    expect(state.error).toBeNull();
    expect(mocks.recordTieResolutionAtomically).toHaveBeenCalledWith(TID, 7, {
      stageId: SID, scope: 'group', groupNo: null, teamIds: [T(2), T(1)], method: 'playoff', note: null,
    });
  });

  it.each([
    ['round_robin', 'rr-v1:pd.pf;end=lot', 'playoff', 'lot'],
    ['swiss', 'swiss-v3:ow;end=playoff', 'lot', 'playoff'],
    ['round_robin', 'rr-v1:pd.pf;end=lot', 'invalid', 'lot'],
    ['round_robin', 'swiss-v3:ow;end=lot', 'playoff', 'playoff'],
  ])('uses the %s stage config %s for a group form submitting %s', async (format, tiebreakRule, submitted, method) => {
    mocks.maybeSingle.mockResolvedValue({ data: { format, config: { tiebreakRule } }, error: null });
    const result = await recordTieResolution(initial, form({ method: submitted, order: [T(1), T(2)] }));

    expect(result.error).toBeNull();
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('stages');
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith('format, config');
    expect(mocks.eq.mock.calls).toEqual([['id', SID], ['division_id', DID], ['tournament_id', TID]]);
    expect(mocks.recordTieResolutionAtomically).toHaveBeenCalledExactlyOnceWith(TID, 7, {
      stageId: SID, scope: 'group', groupNo: null, teamIds: [T(1), T(2)], method, note: null,
    });
  });

  it('keeps the form method for cross-group records without a stage setting read', async () => {
    const result = await recordTieResolution(initial, form({ scope: 'cross_group', method: 'lot', order: [T(1), T(2)] }));

    expect(result.error).toBeNull();
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(mocks.recordTieResolutionAtomically).toHaveBeenCalledExactlyOnceWith(TID, 7, {
      stageId: SID, scope: 'cross_group', groupNo: null, teamIds: [T(1), T(2)], method: 'lot', note: null,
    });
  });

  it.each([
    [{ code: 'PGRST000', message: 'stage read failed' }, 'unknown'],
    [null, 'wrong_stage'],
  ] as const)('fails closed with stage read error %j and no scoped stage', async (error, code) => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error });
    const result = await recordTieResolution(initial, form({ method: 'playoff', order: [T(1), T(2)] }));

    expect(result).toEqual({ error: TIE_RESOLUTION_ERRORS[code], savedAt: null, code });
    expect(mocks.recordTieResolutionAtomically).not.toHaveBeenCalled();
  });

  it('refuses a repeated team, a bad method, a foreign division and a foreign owner before the RPC', async () => {
    expect((await recordTieResolution({ error: null, savedAt: null }, form({ method: 'lot', order: [T(1), T(1)] }))).error)
      .toContain('不同的隊伍');
    expect((await recordTieResolution({ error: null, savedAt: null }, form({ method: 'coin', order: [T(1), T(2)] }))).error)
      .toContain('加賽');
    mocks.listDivisionTargets.mockResolvedValue([]);
    expect((await recordTieResolution({ error: null, savedAt: null }, form({ method: 'lot', order: [T(1), T(2)] }))).error)
      .toContain('找不到');
    mocks.getTournamentDetail.mockResolvedValue(null);
    expect((await recordTieResolution(initial, form({ order: [T(1), T(2)] }))).error).toContain('找不到');
    expect((await deleteTieResolution(initial, form({ resolutionId: T(9) }))).error).toContain('找不到');
    expect(mocks.requireUser).toHaveBeenCalled();
    expect(mocks.getTournamentDetail).toHaveBeenCalledWith(TID, 'owner');
    expect(mocks.deleteTieResolutionAtomically).not.toHaveBeenCalled();
    expect(mocks.recordTieResolutionAtomically).not.toHaveBeenCalled();
  });

  it('turns refusal codes into words', async () => {
    mocks.recordTieResolutionAtomically.mockResolvedValue({ ok: false, code: 'advancement_submitted' });
    expect((await recordTieResolution({ error: null, savedAt: null }, form({ method: 'playoff', order: [T(1), T(2)] }))).error)
      .toContain('晉級已送出');
    mocks.deleteTieResolutionAtomically.mockResolvedValue({ ok: false, code: 'not_found' });
    expect((await deleteTieResolution({ error: null, savedAt: null }, form({ resolutionId: T(9) }))).error)
      .toContain('這筆加賽結果已被刪除，請重新整理頁面');
  });
});
