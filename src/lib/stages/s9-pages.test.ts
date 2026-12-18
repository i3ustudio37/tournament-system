vi.mock('@/lib/stages/manual-rankings', () => ({ listManualRankings: vi.fn(async () => []) }));
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import StandingsPage from '@/app/(app)/t/[id]/d/[divisionId]/standings/page';
import { resolveDivisionRoute, type DivisionRouteContext } from '@/app/(app)/t/[id]/division-routing';
import { listCurrentDrawRecords, listStageEntriesForDivision, readCurrentAdvancementSnapshot, readScheduleRevision } from './repository';
import { listTieResolutions } from './tie-resolutions';
import { TIE_RESOLUTION_ERRORS } from './tie-resolution-records';
import { defaultStageConfig } from './config';
import type { StageRecord } from './types';
import type { ScoredMatchRecord } from './results';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

vi.mock('@/app/(app)/t/[id]/division-routing', () => ({ resolveDivisionRoute: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/actions', () => ({ redrawAdvancement: vi.fn(), advanceToNextStage: vi.fn() }));
vi.mock('./repository', () => ({ listStageEntriesForDivision: vi.fn(), listCurrentDrawRecords: vi.fn(), readCurrentAdvancementSnapshot: vi.fn(), readScheduleRevision: vi.fn(async () => 1) }));
vi.mock('./advancement-overrides', () => ({ listAdvancementOverrides: vi.fn(async () => []), listAdvancementOverrideAudits: vi.fn(async () => []) }));
vi.mock('@/app/(app)/t/[id]/standings/override-actions', () => ({ recordAdvancementOverride: vi.fn(), revertAdvancementOverride: vi.fn() }));
vi.mock('@/lib/divisions/award-settings', () => ({ listDivisionAwardSettings: vi.fn(async () => []) }));
vi.mock('./tie-resolutions', () => ({ listTieResolutions: vi.fn(async () => []) }));
vi.mock('@/app/(app)/t/[id]/standings/tie-actions', () => ({ recordTieResolution: vi.fn(), deleteTieResolution: vi.fn() }));

const source: StageRecord = { id: 'source', divisionId: 'division', stageOrder: 1, name: '預賽', format: 'round_robin', status: 'complete',
  config: { ...defaultStageConfig('round_robin'), groupCount: 2, advanceCount: 2, tiebreakRule: undefined } }; // existing data: no #19 key
const target: StageRecord = { id: 'target', divisionId: 'division', stageOrder: 2, name: '決賽', format: 'single_elim', status: 'active',
  config: { ...defaultStageConfig('single_elim'), placementScope: 2, pairingRule: 'draw-v1' } };
function match(stageId: string, key: string, a: string, b: string, group: number | null, no: number, done: boolean): ScoredMatchRecord {
  return { id: `match-${no}`, stageId, matchKey: key, roundNo: 1, groupNo: group, teamAId: a, teamBId: b,
    scoreA: done ? 13 : null, scoreB: done ? 1 : null, matchNo: no, courtNo: no,
    scheduledAt: '2026-11-14T02:00:00Z', exactTime: true, conditional: false, status: done ? 'done' : 'pending', endScores: null };
}
const params = Promise.resolve({ id: 'tournament', divisionId: 'division' });
function fixture(publishedAt: string | null = '2026-11-01T00:00:00Z'): DivisionRouteContext {
  const tournament = { id: 'tournament', name: '測試賽事', isPublic: publishedAt !== null, publishedAt, venue: '公園', publicSlug: 'public', createdAt: '2026-11-01', teamCount: 4, stageCount: 2, units: {} };
  const division = { id: 'division', name: '男子組', divisionOrder: 1, stageCount: 2 };
  return {
    tournament, division, divisions: [division],
    snapshot: { tournament, revision: 1, stages: [source, target],
      teams: ['a', 'b', 'c', 'd'].map((id, index) => ({ id, name: `隊伍 ${id}`, org: null, seed: index + 1, teamNo: index + 1, divisionId: 'division', ...EMPTY_TEAM_STAFF })),
      matches: [match('source', 'rr:g1:r1:m1', 'a', 'b', 1, 1, true), match('source', 'rr:g2:r1:m1', 'c', 'd', 2, 2, true), match('target', 'se:r1:m1', 'a', 'c', null, 3, false)],
      schedule: { days: [], courts: [], divisions: [] },
    },
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveDivisionRoute).mockResolvedValue(fixture());
  vi.mocked(listStageEntriesForDivision).mockResolvedValue([
    ...['a', 'b', 'c', 'd'].map((teamId, index) => ({ stageId: 'source', teamId, groupNo: index < 2 ? 1 : 2, seedInStage: index + 1 })),
    ...['a', 'c'].map((teamId, index) => ({ stageId: 'target', teamId, groupNo: null, seedInStage: index + 1 })),
  ]);
  vi.mocked(listCurrentDrawRecords).mockResolvedValue({});
  vi.mocked(readCurrentAdvancementSnapshot).mockResolvedValue({ qualified: [{ teamId: 'a', group: 1, rank: 1 }, { teamId: 'c', group: 2, rank: 1 }], fillers: [] } as never);
});

describe('S9 pages with existing loaded data', () => {
  it('opens final placements first and sends receiving stage IDs from the advancement sidebar', async () => {
    const html = renderToStaticMarkup(await StandingsPage({ params }));
    const panels = html.split('role="tabpanel"').slice(1);
    expect(panels.find((panel) => panel.includes('最終名次 · 階段 2'))?.slice(0, 200)).not.toContain('hidden');
    expect(panels.find((panel) => panel.includes('階段排名 · 階段 1'))?.slice(0, 200)).toContain('hidden');
    expect(html).toContain('name="stageId" value="target"'); expect(html).toContain('name="stageId" value="source"');
    expect(html).toContain('重抽晉級籤'); expect(html).toContain('已全部晉級'); expect(html).toContain('2 隊已寫入決賽籤位');
    expect(html).toContain('排序依序為勝場、分差、得分、相互對戰；輪空勝不計分差。');
    expect(listStageEntriesForDivision).toHaveBeenCalledExactlyOnceWith('tournament', 'division');
    expect(listCurrentDrawRecords).not.toHaveBeenCalled();
  });
  it('shows publication and receiving match lock explanations from the page snapshot', async () => {
    vi.mocked(resolveDivisionRoute).mockResolvedValue(fixture(null));
    expect(renderToStaticMarkup(await StandingsPage({ params }))).toContain('已發布後才能使用。');
    const live = fixture(); live.snapshot.matches[2].status = 'playing'; live.snapshot.matches[2].scoreA = 0;
    vi.mocked(resolveDivisionRoute).mockResolvedValue(live);
    expect(renderToStaticMarkup(await StandingsPage({ params }))).toContain('無法重新抽籤，因為「決賽」已有開始或完成的場次。');
  });
  it('enables grouped double-elimination redraw from each group champion', async () => {
    const grouped = fixture();
    grouped.snapshot.stages[0] = { ...source, format: 'group_double_elim', config: { ...defaultStageConfig('group_double_elim'), groupCount: 2, placementScope: 2, advanceCount: 2 } };
    grouped.snapshot.matches[0].matchKey = 'gde:g1:wb:r1:m1';
    grouped.snapshot.matches[1].matchKey = 'gde:g2:wb:r1:m1';
    vi.mocked(resolveDivisionRoute).mockResolvedValue(grouped);
    const html = renderToStaticMarkup(await StandingsPage({ params }));
    const redrawButton = html.match(/<button[^>]*aria-describedby="[^"]+"[^>]*>/)?.[0];
    expect(redrawButton).toBeDefined(); expect(redrawButton).not.toContain('disabled');
    expect(html).not.toContain('前一階段名次確定並晉級後才能使用。');
  });
  it('explains a missing or unreadable advancement draw before the director confirms', async () => {
    vi.mocked(readCurrentAdvancementSnapshot).mockResolvedValue(null);
    expect(renderToStaticMarkup(await StandingsPage({ params }))).toContain('這個階段尚未有可重新抽籤的晉級紀錄，請先完成晉級。');
    vi.mocked(readCurrentAdvancementSnapshot).mockRejectedValue(new Error('boom'));
    expect(renderToStaticMarkup(await StandingsPage({ params }))).toContain('無法確認晉級抽籤紀錄，請重新整理頁面。');
    expect(readCurrentAdvancementSnapshot).toHaveBeenCalledWith('tournament', 'target');
  });
  it('provides the stages link on the empty standings page', async () => {
    const empty = fixture(); empty.snapshot.stages = []; empty.snapshot.matches = [];
    vi.mocked(resolveDivisionRoute).mockResolvedValue(empty);
    const html = renderToStaticMarkup(await StandingsPage({ params }));
    expect(html).toContain('前往賽制');
    expect(html).toContain('href="/t/tournament/d/division/stages"');
  });
});


it('offers qualifying ties and the playoff notice only before submission in the organizer panel', async () => {
  const { seedingTieFixture } = await import('./tie-seeding-fixture');
  const b = seedingTieFixture();
  const f = fixture();
  b.stages.forEach(s => { s.divisionId = f.division.id; });
  b.teams.forEach(t => { t.divisionId = f.division.id; });
  f.snapshot.stages = b.stages; f.snapshot.teams = b.teams;
  f.snapshot.matches = b.matches.map(m => ({ ...m, endScores: null }));
  vi.mocked(resolveDivisionRoute).mockResolvedValue(f);
  vi.mocked(readCurrentAdvancementSnapshot).mockResolvedValue(null);
  vi.mocked(listStageEntriesForDivision).mockResolvedValue(b.entries);
  const before = renderToStaticMarkup(await StandingsPage({ params })).replace(/<!--.*?-->/g, '');
  expect(before).toContain('第 1 名並列');
  expect(before).toContain('比序相同，由大會加賽或抽籤決定最終名次');
  vi.mocked(listStageEntriesForDivision).mockResolvedValue([...b.entries, { ...b.entries[0], stageId: b.stages[1].id }]);
  const after = renderToStaticMarkup(await StandingsPage({ params })).replace(/<!--.*?-->/g, '');
  expect(after).not.toContain('第 1 名並列');
  expect(after).not.toContain('比序相同，由大會加賽決定最終名次');
  expect(after).not.toContain('比序相同，由大會加賽或抽籤決定最終名次');
});

it.each([
  ['rr-v1:pr;end=lot', '記錄抽籤結果'],
  ['rr-v1:pr;end=playoff', '記錄加賽結果'],
  ['ratio-v1', '記錄加賽結果'],
] as const)('passes %s through the division standings to the record form', async (tiebreakRule, button) => {
  const { seedingTieFixture } = await import('./tie-seeding-fixture');
  const board = seedingTieFixture();
  const context = fixture();
  board.stages[0].config.tiebreakRule = tiebreakRule;
  context.snapshot.stages = board.stages.map((stage) => ({ ...stage, divisionId: context.division.id }));
  context.snapshot.teams = board.teams.map((team) => ({ ...team, divisionId: context.division.id }));
  context.snapshot.matches = board.matches.map((match) => ({ ...match, endScores: null }));
  vi.mocked(resolveDivisionRoute).mockResolvedValue(context);
  vi.mocked(readCurrentAdvancementSnapshot).mockResolvedValue(null);
  vi.mocked(listStageEntriesForDivision).mockResolvedValue(board.entries);

  const html = renderToStaticMarkup(await StandingsPage({ params })).replace(/<!--.*?-->/g, '');
  expect(html).toContain(`>${button}</button>`);
});

it.each([1, 2])('renders writable tie controls only for a consistent division snapshot (revision %s)', async (revision) => {
  const f = fixture();
  f.snapshot.stages = [{ ...source, config: { ...source.config, groupCount: 1, tiebreakRule: 'ratio-v1' } }];
  f.snapshot.matches = ([['a', 'b'], ['a', 'c'], ['d', 'a'], ['b', 'c'], ['b', 'd'], ['c', 'd']]).map(([a, b], i) => ({
    ...match('source', `rr:r${i + 1}:m1`, a, b, null, i + 1, true), scoreB: 11,
  }));
  vi.mocked(resolveDivisionRoute).mockResolvedValue(f);
  vi.mocked(listStageEntriesForDivision).mockResolvedValue(f.snapshot.teams.map(({ id }, i) => ({
    stageId: 'source', teamId: id, groupNo: null, seedInStage: i + 1,
  })));
  let currentRevision = 1;
  vi.mocked(listTieResolutions).mockImplementationOnce(async () => {
    currentRevision = revision;
    return [{
      id: 'b-result', stageId: 'source', groupNo: null, scope: 'group', method: 'lot',
      teamIds: ['d', 'c'], note: '保留紀錄', createdAt: '',
    }];
  });
  vi.mocked(readScheduleRevision).mockImplementationOnce(async () => currentRevision);
  const html = renderToStaticMarkup(await StandingsPage({ params })).replace(/<!--.*?-->/g, '');
  expect(html).toContain('保留紀錄');
  if (revision === 1) {
    expect(html).toContain('記錄加賽結果');
    expect(html).toContain('name="resolutionId"');
  } else {
    expect(html).toContain(TIE_RESOLUTION_ERRORS.stale_revision);
    expect(html).not.toContain('記錄加賽結果');
    expect(html).not.toContain('name="resolutionId"');
  }
});
