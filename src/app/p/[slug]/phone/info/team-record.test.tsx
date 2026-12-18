// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { clone, elimination, match, swissFixture } from '@participant/__fixtures__/snapshots';
import { buildCharts, type StageChart } from '@participant/model/bracket';
import { buildRankDivisions, OVERALL } from '@participant/model/rankView';
import { buildRoster, buildStandings } from '@participant/model/view';
import { buildTeamRecord } from '@participant/model/teamRecord';
import { TeamPanelProvider, TeamName } from './TeamPanel';
import { TeamSheet } from './RosterSection';
import { RankCard } from '../standings/RankCard';
import { MobileRankCard } from '../standings/MobileRankCard';
import { RankTableRow } from '../standings/RankParts';
import { RankFullscreen } from '../standings/RankFullscreen';
import { buildMobileRanks } from '../standings/mobile-rank';
import { RankPanel } from '../bracket/RoundRobinPanels';
import { Fullscreen } from '../bracket/Fullscreen';
import { SwissRounds } from '../bracket/SwissRounds';
import { all, board, harness, press, pressText, q } from '../bracket/test-utils';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => '/p/2026-open-k3m9px',
}));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(async () => { await h.cleanup(); delete (HTMLDialogElement.prototype as { showModal?: unknown }).showModal; });
const none = new Set<string>();
const teamSheet = () => all('dialog[open]').find(el => q('[aria-label="比賽紀錄"]', el))!;

it('renders three states with team scores on the left and switches opponents inside the same sheet', async () => {
  const s = clone();
  s.matches = [
    match({ id: 'done', teamAId: 'team-2', teamBId: 'team-1', status: 'done', scoreA: 5, scoreB: 13 }),
    match({ id: 'playing', status: 'playing', scoreA: 4, scoreB: 2 }),
    match({ id: 'upcoming' }),
  ];
  await h.mount(<TeamPanelProvider snapshot={s}><TeamName teamId="team-1">開隊伍</TeamName></TeamPanelProvider>);
  await pressText('開隊伍');
  const sheet = teamSheet();
  expect(q('[data-team-record="done"]', sheet)?.textContent).toContain('勝13 : 5乙隊');
  expect(q('[data-team-record="playing"]', sheet)?.textContent).toMatch(/^進行中4 : 2中央球場.*乙隊$/);
  expect(q('[data-team-record="upcoming"]', sheet)?.textContent).toMatch(/09:00.*中央球場/);
  expect(q('[data-team-record="playing"] [data-badge]', sheet)?.textContent ?? sheet.textContent).toContain('進行中');
  expect(all('button', sheet).at(-1)?.textContent).toBe('追蹤');
  await press(all('[data-team-record] button', sheet)[0]);
  expect(teamSheet()).toBe(sheet);
  expect(sheet.getAttribute('aria-label')).toBe('2. 乙隊');
  expect(q('[data-team-record="done"]', sheet)?.textContent).toContain('敗5 : 13甲隊');
});

it('shows 尚無比賽 for a team with no scheduled matches', async () => {
  const s = clone(); s.matches = [];
  await h.mount(<TeamSheet snapshot={s} team={buildRoster(s)[0].teams[0]} followed={false} onToggle={() => {}} message={null} onClose={() => {}} />);
  expect(teamSheet().textContent).toContain('尚無比賽');
});

it('exercises the shared model from web including cross-stage records, bye exclusion and order', () => {
  const s = clone();
  s.matches = [match({ id: 'two', matchNo: 2 }), match({ id: 'one', matchNo: 1 }), match({ id: 'bye', bye: true }),
    match({ id: 'unknown', teamAId: null, teamBId: null }), match({ id: 'final', stageId: 'stage-ko' })];
  expect(buildTeamRecord(s, 'team-1').map(section => section.matches.map(row => row.match.id))).toEqual([['one', 'two'], ['final']]);
});

it.each([false, true])('opens mobile rank card rows and preserves their follow colour marker (wide=%s)', async wide => {
  const s = clone(), division = buildMobileRanks(s)[0];
  await h.mount(<TeamPanelProvider snapshot={s}><MobileRankCard division={division} selection={{ stageId: 'stage-rr', groupId: 'all' }} onSelect={() => {}}
    followed={new Set(['team-1'])} controlsOpen={false} onOpen={() => {}} wide={wide} /></TeamPanelProvider>);
  const row = q('[data-rank-list] [role="button"]')!;
  expect(row).not.toBeNull();
  const name = q('[class*="teamName"]', row)!.textContent;
  expect(q('[data-followed]', q('[data-rank-list]')!)).not.toBeNull();
  await press(row);
  expect(teamSheet().getAttribute('aria-label')).toContain(name);
});

it('opens legacy RankCard and final-placement rows with team ids', async () => {
  const s = clone();
  s.results.finalPlacements = [{ stageId: 'stage-ko', scope: 2, complete: true, outstanding: 0,
    places: [{ place: 1, teamId: 'team-1', groupNo: null }, { place: 2, teamId: 'team-2', groupNo: null }] }];
  const division = buildRankDivisions(s)[0];
  await h.mount(<TeamPanelProvider snapshot={s}><RankCard division={division} selection={{ stageId: 'stage-ko', groupId: 'all' }} onSelect={() => {}} followed={none} /></TeamPanelProvider>);
  await press(q('[data-rank-list] [role="button"]'));
  expect(teamSheet().getAttribute('aria-label')).toContain('甲隊');
});

it('opens overall placement podium teams', async () => {
  const s = clone();
  s.results.overallPlacements = [{ divisionId: 'div-1', rule: 'bands-v1', complete: true, places: [{ place: 1, teamId: 'team-1', bandEnd: null }] }];
  const division = buildMobileRanks(s)[0];
  await h.mount(<TeamPanelProvider snapshot={s}><MobileRankCard division={division} selection={{ stageId: OVERALL, groupId: 'all' }} onSelect={() => {}}
    followed={none} controlsOpen={false} onOpen={() => {}} /></TeamPanelProvider>);
  await press(q('[data-rank-podium] [role="button"]'));
  expect(teamSheet().getAttribute('aria-label')).toContain('甲隊');
});

it('keeps pending and missing-team rows inert', async () => {
  const s = clone(), row = { key: 'test', label: '待定', rank: null, team: '待定', teamId: null, adjustment: null };
  await h.mount(<TeamPanelProvider snapshot={s}>
    <RankTableRow row={row} followed={none} numeric={false} expanded={false} rowHeight={44} />
    <RankTableRow row={{ ...row, teamId: 'team-1' }} pending followed={none} numeric={false} expanded={false} rowHeight={44} />
  </TeamPanelProvider>);
  expect(q('[role="button"]')).toBeNull();
});

it.each(['rank', 'bracket'])('opens above %s fullscreen, supports keyboard and restores its trigger', async kind => {
  const s = clone();
  const row = { key: 'team-1', label: '第 1 名', rank: 1, team: '甲隊', teamId: 'team-1', adjustment: null };
  const child = <RankTableRow row={row} followed={none} numeric={false} expanded rowHeight={44} />;
  const opened: HTMLDialogElement[] = [];
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function(this: HTMLDialogElement) { opened.push(this); this.setAttribute('open', ''); } });
  await h.mount(<TeamPanelProvider snapshot={s}>{kind === 'rank'
    ? <RankFullscreen title="排名" onClose={() => {}}>{child}</RankFullscreen>
    : <Fullscreen title="賽程圖" onClose={() => {}}>{child}</Fullscreen>}</TeamPanelProvider>);
  const trigger = q('[role="button"]')!; trigger.focus();
  await act(async () => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(opened.at(-1)).toBe(teamSheet());
  await pressText('完成', teamSheet());
  expect(document.activeElement).toBe(trigger);
  expect(q(kind === 'rank' ? '[data-rank-fullscreen]' : '[data-bracket-fullscreen]')).not.toBeNull();
});

it('opens teams from the round robin ranking window', async () => {
  const s = clone(), chart = buildCharts(s)[0] as Extract<StageChart, { kind: 'round_robin' }>;
  await h.mount(<TeamPanelProvider snapshot={s}><RankPanel group={chart.groups[0]} chip={null} table={buildStandings(s)[0]} followed={none} standingsHref="/rank" onClose={() => {}} /></TeamPanelProvider>);
  const trigger = q('[data-rank-row="team-1"]')!;
  await press(trigger);
  expect(teamSheet().getAttribute('aria-label')).toContain('甲隊');
  await pressText('完成', teamSheet());
  expect(document.activeElement).toBe(trigger);
});

it.each(['single_elim', 'double_elim'] as const)('keeps the %s match box opening its match, then opens team names', async format => {
  const s = elimination(format, [{ count: 1, label: '決賽' }]);
  s.stages = s.stages.filter(st => st.id === 'stage-ko');
  s.matches = s.matches.filter(m => m.stageId === 'stage-ko').map(m => ({ ...m, teamAId: 'team-1', teamBId: 'team-2' }));
  await h.mount(board(s));
  await press(q('[data-bracket-match]'));
  expect(q('[aria-label="比賽紀錄"]')).toBeNull();
  const trigger = all('dialog button').find(el => el.textContent?.includes('甲隊'))!;
  await press(trigger);
  expect(teamSheet().getAttribute('aria-label')).toContain('甲隊');
});

it.each([false, true])('opens SwissChart teams (wide=%s)', async wide => {
  vi.stubGlobal('matchMedia', () => ({ matches: wide, addEventListener() {}, removeEventListener() {} }));
  if (wide) vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  await h.mount(board(clone(swissFixture)));
  const trigger = q('[data-swiss-match] button')!;
  expect(trigger).not.toBeNull();
  const name = trigger.textContent;
  await press(trigger);
  expect(teamSheet().getAttribute('aria-label')).toContain(name);
});

it.each([false, true])('opens SwissRounds teams (wide=%s)', async wide => {
  const s = clone(swissFixture), chart = buildCharts(s).find(c => c.kind === 'swiss') as Extract<StageChart, { kind: 'swiss' }>;
  await h.mount(<TeamPanelProvider snapshot={s}><SwissRounds rounds={chart.rounds} followed={none} wide={wide} /></TeamPanelProvider>);
  const trigger = q('button[aria-haspopup="dialog"]')!;
  expect(trigger).not.toBeNull();
  const name = trigger.textContent;
  await press(trigger);
  expect(teamSheet().getAttribute('aria-label')).toContain(name);
});

it.each(['now', 'schedule', 'info', 'bracket'] as const)('existing %s entry receives the full cross-stage record', async view => {
  const s = clone();
  s.matches.push(match({ id: 'known-final', stageId: 'stage-ko', teamAId: 'team-1', teamBId: 'team-2' }));
  if (view === 'info') window.history.replaceState(null, '', '/?info=roster');
  await h.mount(board(s, { view }));
  const trigger = view === 'bracket' ? q('[data-vertex="team-1"]') : view === 'info'
    ? q('[data-roster-row="team-1"]') : q('button[aria-label="查看 甲隊 隊伍資料"]');
  await press(trigger);
  const sheet = teamSheet();
  expect(all('h4', sheet).map(el => el.textContent)).toEqual(['預賽', '決賽']);
  expect(all('[data-team-record]', sheet)).toHaveLength(4);
  await press(all('[data-team-record] button', sheet)[0]);
  expect(teamSheet()).toBe(sheet);
  expect(sheet.getAttribute('aria-label')).not.toContain('甲隊');
});

it('opens overall placement list rows after the podium', async () => {
  const s = clone();
  s.results.overallPlacements = [{ divisionId: 'div-1', rule: 'bands-v1', complete: true,
    places: s.teams.map((team, i) => ({ place: i + 1, teamId: team.id, bandEnd: null })) }];
  const division = buildMobileRanks(s)[0];
  await h.mount(<TeamPanelProvider snapshot={s}><MobileRankCard division={division} selection={{ stageId: OVERALL, groupId: 'all' }} onSelect={() => {}}
    followed={none} controlsOpen={false} onOpen={() => {}} /></TeamPanelProvider>);
  await press(q('[data-rank-list] [role="button"]'));
  expect(teamSheet().getAttribute('aria-label')).toContain('丁隊');
});
