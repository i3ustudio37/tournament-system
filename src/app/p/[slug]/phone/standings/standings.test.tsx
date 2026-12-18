// @vitest-environment jsdom
import ratioFixture from '@/lib/public/contract/__snapshots__/v1-fixture-ratio.json';
import drawsFixture from '@/lib/public/contract/__snapshots__/v1-fixture-draws.json';
import swissFixture from '@/lib/public/contract/__snapshots__/v1-fixture-swiss.json';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { toPublicTournamentV1 } from '@/lib/public/contract/to-v1';
import { tiebreakWords } from '@/lib/stages/ranking-text';
import { completeSheetClose } from '../test-helpers';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicTournamentV1 } from '@contract/v1';
import { clone, twoDivisions } from '@participant/__fixtures__/snapshots';
import { buildRankDivisions, OVERALL } from '@participant/model/rankView';
import { buildStandings } from '@participant/model/view';
import { emptyFollows, encodeFollows, FOLLOWS_STORAGE_KEY, followTeam, joinTournament } from '@/lib/public/follows';
import type { PublicBoardView } from '@/lib/public/board';
import { PhoneLiveProvider } from '../live-context';
import { PhoneBoard } from '../PhoneBoard';
import { rankLabel, standingDetail } from './rank-text';
import { MobileRankCard } from './MobileRankCard';
import { PhoneChrome } from '../PhoneChrome';
import { StandingsBody } from './StandingsBody';
import { buildMobileRanks, mobileRankSelection, pendingRankLabel } from './mobile-rank';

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

const CODE = '2026-open-k3m9px';
const HREFS: Record<PublicBoardView, string> = {
  now: `/p/${CODE}`, schedule: `/p/${CODE}?view=schedule`, bracket: `/p/${CODE}?view=bracket`,
  standings: `/p/${CODE}?view=standings`, info: `/p/${CODE}?view=info`,
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function mount(node: ReactNode) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => { root!.render(node); });
}
const rerender = (node: ReactNode) => act(async () => { root!.render(node); });
const show = (snapshot: PublicTournamentV1) => mount(<StandingsBody snapshot={snapshot} />);
const board = (snapshot: PublicTournamentV1, view: PublicBoardView = 'standings', divisionId: string | null = null) =>
  <PhoneLiveProvider><PhoneBoard snapshot={snapshot} view={view} hrefs={HREFS} divisionId={divisionId} /></PhoneLiveProvider>;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

const q = (selector: string, from: ParentNode = document) => from.querySelector<HTMLElement>(selector);
const all = (selector: string, from: ParentNode = document) => [...from.querySelectorAll<HTMLElement>(selector)];
const press = async (el: Element | null) => { await act(async () => { (el as HTMLElement).click(); }); await completeSheetClose(); };
const pressText = async (text: string, from: ParentNode = document) => {
  if (!all('button', from).some((el) => el.textContent === text) && q('button[aria-label="選擇排名"]', from)) {
    await press(q('button[aria-label="選擇排名"]', from));
  }
  await press(all('button', from).find((el) => el.textContent === text) ?? null);
};
const card = (id = 'div-1') => q(`[data-rank-card="${id}"]`)!;
const list = (id = 'div-1') => q(`[data-rank-list="${id}"]`)!;
const rowsOf = (from: ParentNode) => all('[role="group"], [role="button"]', from)
  .filter((el) => el.className.includes('row'));
const rankAndTeam = (from: ParentNode) => rowsOf(from).map((row) => [row.children[0].textContent, q('[class*="teamName"]', row)!.textContent]);
const full = () => q('dialog[data-rank-fullscreen]');
const sheet = () => q('[data-phone-capsule-layer] [role="dialog"]') ?? q('dialog[aria-label="小組"]');
const dropdown = (from: ParentNode = document) => q('button[aria-label="選擇排名"]', from) ?? q('button[aria-label="選擇小組"]', from);

/** ResizeObserver 替身：表格區量到 `sizes.list`，其餘量到 90。 */
const sizes = { list: 220 };
const watched: { cb: ResizeObserverCallback; el: Element }[] = [];
class FakeResizeObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(el: Element) {
    watched.push({ cb: this.cb, el });
    this.cb([{ target: el, contentRect: { height: el.hasAttribute('data-rank-list') ? sizes.list : 90 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {}
}
function measureList(height: number) {
  sizes.list = height;

  return act(async () => {
    for (const { cb, el } of watched) {
      if (el.isConnected && el.hasAttribute('data-rank-list')) cb([{ target: el, contentRect: { height } } as unknown as ResizeObserverEntry], undefined as unknown as ResizeObserver);
    }
  });
}
beforeEach(() => { watched.length = 0; sizes.list = 220; });
const withMeasure = () => vi.stubGlobal('ResizeObserver', FakeResizeObserver);

function complete(snapshot = clone()) {
  snapshot.results.overallPlacements = [{ divisionId: 'div-1', rule: 'bands-v1', complete: true, places: [
    { place: 1, teamId: 'team-1', bandEnd: null }, { place: 3, teamId: 'team-3', bandEnd: 4 }, { place: 3, teamId: 'team-4', bandEnd: 4 }, { place: 5, teamId: 'team-2', bandEnd: null },
  ] }];
  return snapshot;
}
function manyRows() {
  const s = clone();
  s.stages = s.stages.filter((stage) => stage.id === 'stage-rr');
  const table = s.results.standings[0];
  table.rows = Array.from({ length: 12 }, (_, i) => ({ ...table.rows[0], teamId: `large-${i}`, rank: i + 1 }));
  s.teams = table.rows.map((row, i) => ({ ...s.teams[0], id: row.teamId, name: `第${i + 1}隊` }));
  return s;
}
const uuid = (n: number) => `5f1d6b2a-0000-4000-8000-00000000000${n}`;
function withUuidTeams(snapshot: PublicTournamentV1): PublicTournamentV1 {
  let text = JSON.stringify(snapshot);

  for (let n = 1; n <= 6; n++) text = text.replaceAll(`"team-${n}"`, `"${uuid(n)}"`);

  return JSON.parse(text) as PublicTournamentV1;
}
function follow(snapshot: PublicTournamentV1, ...teamIds: string[]) {
  const { code, name } = snapshot.tournament;
  let state = joinTournament(emptyFollows(), code, name).state;

  for (const id of teamIds) state = followTeam(state, code, name, id, snapshot.teams.map((team) => team.id)).state;
  localStorage.setItem(FOLLOWS_STORAGE_KEY, encodeFollows(state));
}

describe('App RankTab.test.tsx scenarios', () => {
  it('1: shows a completed podium with tied third teams and leaves second empty, and lists only fourth onward beneath it', async () => {
    const s = withUuidTeams(complete());
    s.results.overallPlacements = [{ divisionId: 'div-1', rule: 'bands-v1', complete: true, places: [
      { place: 1, teamId: uuid(1), bandEnd: null }, { place: 3, teamId: uuid(3), bandEnd: 4 }, { place: 3, teamId: uuid(4), bandEnd: 4 }, { place: 5, teamId: uuid(2), bandEnd: null },
    ] }];
    follow(s, uuid(3));
    await show(s);
    const pod = q('[data-rank-podium]')!;
    expect(pod.textContent).toContain('丙隊');
    expect(pod.textContent).toContain('丁隊');
    expect(pod.textContent).not.toContain('待定');
    const crown = pod.querySelector('[data-rank="1"] svg[stroke="var(--champion-gold)"]');
    expect(crown?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(crown?.getAttribute('width')).toBe('24');
    expect(crown?.getAttribute('height')).toBe('24');
    expect(crown?.querySelector('path')?.getAttribute('fill')).toBe('currentColor');
    expect(all('[class*="badge"]', pod).map((el) => el.textContent)).toEqual(['追蹤']);
    expect(all('[class*="step"]', pod).map((el) => [el.textContent, (el as HTMLElement).dataset.followed])).toEqual([['', undefined], ['1', undefined], ['3', 'true']]);
    const rows = list();
    expect(rows.textContent).toContain('乙隊');
    expect(rows.textContent).not.toContain('甲隊');
  });

  it('2: keeps unfinished tables alongside completed divisions, with dots for all divisions only', async () => {
    const s = complete(twoDivisions());
    await show(s);
    expect(all('[data-rank-podium]')).toHaveLength(1);
    expect(card('div-1').contains(q('[data-rank-podium]'))).toBe(true);
    expect(q('[data-rank-status]', card('div-2'))!.textContent).toBe('暫定 · 尚有 1 場未完成');
    expect(q('[data-rank-dots]')).not.toBeNull();
    expect(all('[data-rank-card]')).toHaveLength(2);
    // 排名分頁不分組別：網址選了 ?d= 也照樣兩張卡片都在、圓點照舊。
    await rerender(board(s, 'standings', 'div-2'));
    expect(all('[data-rank-card]')).toHaveLength(2);
    expect(q('[data-rank-dots]')).not.toBeNull();
  });

  it('3: shows stage status, hides the single group dropdown and single division dots', async () => {
    await show(clone());
    expect(q('[data-rank-status]', card())!.textContent).toBe('暫定 · 尚有 2 場未完成');
    expect(q('[data-rank-podium]')).toBeNull();
    expect(q('[data-rank-dots]')).toBeNull();
    expect(q('button[aria-label="選擇小組"]')).toBeNull();
  });

  it('4: opens a full-screen table with scores, then closes with 完成', async () => {
    withMeasure();
    await show(manyRows());
    expect(full()).toBeNull();
    await pressText('展開全部（12 隊）');
    expect(full()).not.toBeNull();
    expect(full()!.getAttribute('aria-label')).toBe('公開組');
    expect(full()!.textContent).toContain('得分');
    expect(full()!.textContent).toContain('第12隊');
    expect(card().textContent).toContain('得分');
    await pressText('完成', full()!);
    expect(full()).toBeNull();
    expect(document.body.textContent).toContain('得分');
    expect(document.activeElement).toBe(all('button').find((el) => el.textContent === '展開全部（12 隊）'));
  });

  it('4b: closes the full-screen table with Esc', async () => {
    withMeasure();
    await show(manyRows());
    await pressText('展開全部（12 隊）');
    await act(async () => { full()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    await completeSheetClose();
    expect(full()).toBeNull();
  });

  it('5: supplements a followed row outside the leading ranks without repeating one already present', async () => {
    withMeasure();
    // 追蹤隊要是 UUID 才會被信任：把第 9 名與第 1 名換成 UUID。
    const swap = (snapshot: PublicTournamentV1, from: string, to: string) =>
      JSON.parse(JSON.stringify(snapshot).replaceAll(`"${from}"`, `"${to}"`)) as PublicTournamentV1;
    const s8 = swap(manyRows(), 'large-8', uuid(8));
    follow(s8, uuid(8));
    await show(s8);
    expect(q('[class*="gap"]', list())?.textContent).toBe('⋯');
    expect(list().textContent).toContain('第9隊');
    expect(all('[class*="badge"]', list()).map((el) => el.textContent)).toEqual(['追蹤']);
    await act(async () => root?.unmount());
    root = null; container?.remove(); localStorage.clear();
    const s0 = swap(manyRows(), 'large-0', uuid(1));
    follow(s0, uuid(1));
    await show(s0);
    expect(q('[class*="gap"]', list())).toBeNull();
    expect(all('[aria-label$="第1隊（追蹤）"], [aria-label*="第1隊"]', list())).toHaveLength(1);
  });

  it('6: shares the group selection between full-screen and card using the capsule', async () => {
    withMeasure();
    const s = manyRows();
    s.results.standings[0].groupNo = 1; s.results.standings[0].groupLabel = 'A';
    s.results.standings.push({ ...s.results.standings[0], groupNo: 2, groupLabel: 'B' });
    await show(s);
    await press(dropdown());
    expect(sheet()).not.toBeNull();
    expect(q('[role="group"][aria-label="組"]', sheet()!)).not.toBeNull();
    expect(all('[role="group"][aria-label="組"] button', sheet()!).map((el) => [el.textContent, el.getAttribute('aria-pressed')])).toEqual([['A 組', 'true'], ['B 組', 'false']]);
    await press(all('[role="group"][aria-label="組"] button', sheet()!).find((el) => el.textContent === 'B 組')!);
    if (document.querySelector('[data-capsule-panel]')) await press(document.querySelector('[data-capsule-panel] button[aria-label="完成"]'));
    expect(sheet()).toBeNull();
    expect(dropdown()!.textContent).toBe('預賽・B 組');
    await pressText('展開全部（12 隊）');
    expect(dropdown(full()!)!.textContent).toBe('預賽・B 組');
    await press(dropdown(full()!));
    expect(full()!.contains(sheet())).toBe(true);
    // Esc 只關小組面板，全螢幕面板還在。
    await act(async () => { sheet()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    await completeSheetClose();
    if (document.querySelector('[data-capsule-panel]')) await press(document.querySelector('[data-capsule-panel] button[aria-label="完成"]'));
    expect(sheet()).toBeNull();
    expect(full()).not.toBeNull();
    await press(dropdown(full()!));
    await press(all('[role="group"][aria-label="組"] button', sheet()!).find((el) => el.textContent === 'A 組')!);
    await pressText('完成', full()!);
    expect(full()).toBeNull();
    expect(dropdown()!.textContent).toBe('預賽・A 組');
  });

  it('7: renders elimination placements (pending ranks) when the stage is selected', async () => {
    const s = clone();
    s.results.finalPlacements[0].outstanding = 2;
    await show(s);
    expect(q('button[aria-label="選擇排名"]', card())?.textContent).toBe('預賽');
    expect(dropdown(card())?.textContent).not.toContain('全部');
    await pressText('決賽');
    expect(q('[data-rank-status]', card())!.textContent).toBe('暫定 · 尚有 2 場未完成');
    expect(document.body.textContent).not.toContain('分差');
    expect(q('button[aria-label="選擇排名"]', card())?.textContent).toBe('決賽');
    expect(rowsOf(card()).length).toBeGreaterThan(0);
    expect(card().textContent).toContain('待定');
  });

  it('8: shows expand for hidden columns even when the measured area contains all rows', async () => {
    withMeasure();
    const s = manyRows(); s.results.standings[0].rows = s.results.standings[0].rows.slice(0, 4);
    await show(s);
    await measureList(44 * 4 + 52);
    expect(rowsOf(list())).toHaveLength(4);
    expect(all('button').some((el) => el.textContent === '展開全部（4 隊）')).toBe(true);
    await measureList(44 * 4 - 1);
    expect(all('button').some((el) => el.textContent === '展開全部（4 隊）')).toBe(true);
  });

  it('9: keeps each division selection while the page switches between one division and all (the page ignores ?d=)', async () => {
    const s = twoDivisions();
    await mount(board(s));
    await pressText('決賽');
    expect(q('button[aria-label="選擇排名"]', card('div-1'))?.textContent).toBe('決賽');
    await rerender(board(s, 'standings', 'div-2'));
    expect(q('button[aria-label="選擇排名"]', card('div-1'))?.textContent).toBe('決賽');
    expect(card('div-2').textContent).not.toContain('決賽');
    await rerender(board(s, 'standings', null));
    expect(q('button[aria-label="選擇排名"]', card('div-1'))?.textContent).toBe('決賽');
    expect(q('[data-rank-status]', card('div-2'))!.textContent).toBe('暫定 · 尚有 1 場未完成');
    expect(localStorage.length).toBe(0);
  });

  // App 第 10 個情境（`target`：賽程圖的排名面板帶著組別／階段／小組進來）屬 P5，這一片不做；
  // 選擇都在元件 state，之後可加網址參數當 target。
  it.skip('10: opens the requested division, stage and group from the bracket ranking panel (P5)', () => {});
});

describe('same output as buildRankDivisions (plan L208)', () => {
  const order = (snapshot: PublicTournamentV1, divisionId: string, stageId: string, groupId: string) => {
    const division = buildRankDivisions(snapshot).find((item) => item.id === divisionId)!;
    const rows = stageId === OVERALL
      ? division.overall!.filter((row) => row.rank === null || row.rank >= 4)
      : division.stages.find((stage) => stage.id === stageId)!.groups.find((group) => group.id === groupId)!.rows;

    return rows.map((row) => [row.rank === null ? '—' : String(row.rank), row.team]);
  };

  it('single stage', async () => {
    const s = clone();
    s.stages = s.stages.filter((stage) => stage.id === 'stage-rr');
    await show(s);
    expect(rankAndTeam(card())).toEqual(order(s, 'div-1', 'stage-rr', 'all'));
    expect(rankAndTeam(card()).length).toBe(4);
    expect(q('[aria-label="階段"]', card())).toBeNull();
    // 讀屏文字照 App：名次，晉級／負／得／失，隊名。
    expect(rowsOf(card())[0].getAttribute('aria-label')).toBe('第 1 名，待定 · 負 0 · 得 26 · 失 13，甲隊');
    expect(all('[class*="head"] > span', card()).map((el) => el.textContent)).toEqual(['名次', '隊伍', '勝', '敗']);
  });

  it('multiple stages, each stage first group on selection', async () => {
    const s = clone();
    await show(s);
    expect(rankAndTeam(card())).toEqual(order(s, 'div-1', 'stage-rr', 'all'));
    await pressText('決賽');
    expect(rankAndTeam(card())).toEqual(order(s, 'div-1', 'stage-ko', 'all'));
    await pressText('預賽');
    expect(rankAndTeam(card())).toEqual(order(s, 'div-1', 'stage-rr', 'all'));
  });

  it('undecided ranks (placements without teams) keep their order and 待定 labels', async () => {
    const s = clone();
    await show(s);
    await pressText('決賽');
    const expected = order(s, 'div-1', 'stage-ko', 'all');
    expect(expected.length).toBeGreaterThan(0);
    expect(rankAndTeam(card())).toEqual(expected);
    expect(rowsOf(card()).map((el) => el.getAttribute('aria-label'))).toEqual(
      buildRankDivisions(s)[0].stages.find((stage) => stage.id === 'stage-ko')!.groups[0].rows.map((row) => `${row.label}，${row.team}`),
    );
  });

  it('tiebreak (issue 19): tied rank, 抽籤 resolution and the deciding tiebreaker', async () => {
    const s = clone();
    s.stages = s.stages.filter((stage) => stage.id === 'stage-rr');
    const rows = s.results.standings[0].rows;
    rows[1].rank = 1; rows[1].tieResolution = 'draw' as never;
    rows[0].decidedBy = '小分差';
    await show(s);
    const built = buildStandings(s)[0].rows;
    expect(rankAndTeam(card())).toEqual(order(s, 'div-1', 'stage-rr', 'all'));
    const labels = rowsOf(card()).map((el) => el.getAttribute('aria-label')!);
    expect(labels[0]).toBe(`${rankLabel(built[0])}，${standingDetail(built[0])}，甲隊`);
    expect(labels[0]).toContain('第 1 名，並列');
    expect(labels[0]).toContain('以小分差分開');
    expect(labels[1]).toContain('並列');
  });

  it('advancement adjustment (issue 168): the tag is first in the detail line and in the row label, with the follow mark', async () => {
    const s = withUuidTeams(clone());
    s.advancementAdjustments = [
      { stageId: 'stage-rr', teamId: uuid(2), kind: 'disqualified', replacementTeamId: uuid(3) },
      { stageId: 'stage-rr', teamId: uuid(4), kind: 'withdrawn', replacementTeamId: null },
    ];
    follow(s, uuid(2));
    await show(s);
    expect(rankAndTeam(card())).toEqual(order(s, 'div-1', 'stage-rr', 'all'));
    const labels = rowsOf(card()).map((el) => el.getAttribute('aria-label')!);
    expect(labels.find((label) => label.endsWith('乙隊，主辦方調整・取消資格（追蹤）'))).toMatch(/^第 2 名，主辦方調整・取消資格 · /);
    expect(labels.find((label) => label.endsWith('丁隊，主辦方調整・棄賽'))).toMatch(/^第 4 名，主辦方調整・棄賽 · /);
    expect(rowsOf(card()).filter((el) => el.dataset.followed)).toHaveLength(1);
  });

  it('overall placements: podium teams and fourth onward match the model', async () => {
    const s = complete();
    await show(s);
    expect(rankAndTeam(card())).toEqual(order(s, 'div-1', OVERALL, 'all'));
    const model = buildRankDivisions(s)[0];
    expect(all('[class*="step"]', q('[data-rank-podium]')!).map((el) => el.textContent)).toEqual(['', '1', '3']);
    expect(all('[class*="championName"]', q('[data-rank-podium]')!).map((el) => el.textContent)).toEqual(
      [2, 1, 3].flatMap((place) => model.overall!.filter((row) => row.rank === place).map((row) => row.team)),
    );
  });
});

describe('text helpers match the App (StandingsTab.tsx)', () => {
  it('standingDetail', () => {
    expect(standingDetail({ advancement: null, lost: 1, pointsFor: 20, pointsAgainst: 10 })).toBe('負 1 · 得 20 · 失 10');
    expect(standingDetail({ adjustment: '主辦方調整・棄賽', advancement: '晉級', lost: 0, pointsFor: 1, pointsAgainst: 2, decidedBy: '小分差' }))
      .toBe('主辦方調整・棄賽 · 晉級 · 負 0 · 得 1 · 失 2 · 以小分差分開');
  });
  it('rankLabel', () => {
    expect(rankLabel({ rank: 1, tied: true, resolution: null })).toBe('第 1 名，並列');
    expect(rankLabel({ rank: 3, tied: false, resolution: '加賽' })).toBe('第 3 名，加賽決定');
    expect(rankLabel({ rank: 2, tied: false, resolution: null })).toBe('第 2 名');
  });
});

describe('cards, dots and states', () => {
  it('shows the empty state when there is no division, and for a selected group without rows', async () => {
    const none = clone();
    none.schedule.divisions = [];
    await show(none);
    expect(q('[data-phone-standings]')!.textContent).toBe('尚無排名資料。');
    await act(async () => root?.unmount());
    root = null; container?.remove();
    const s = clone();
    s.results.standings = [];
    await show(s);
    expect(card().textContent).toContain('尚無排名資料。');
  });

  it('defaults to the stage and group of the followed team (resolveRankSelection)', async () => {
    const s = withUuidTeams(clone());
    const table = s.results.standings[0];
    table.groupNo = 1; table.groupLabel = 'A';
    const moved = table.rows.find((row) => row.teamId === uuid(4))!;
    table.rows = table.rows.filter((row) => row !== moved);
    s.results.standings.push({ ...table, groupNo: 2, groupLabel: 'B', rows: [{ ...moved, rank: 1 }] });
    follow(s, uuid(4));
    await show(s);
    expect(dropdown()!.textContent).toBe('預賽・B 組');
    expect(rankAndTeam(card())).toEqual([['1', '丁隊']]);
  });

  it('draws one card per division with the dots labelled by division and the current card', async () => {
    const scrollTo = vi.fn();
    Element.prototype.scrollTo = scrollTo as never;
    await show(twoDivisions());
    expect(all('[data-rank-card]').map((el) => q('h2', el)!.textContent)).toEqual(['公開組', '女子組']);
    const dots = all('[data-rank-dots] button');
    expect(dots.map((el) => el.getAttribute('aria-label'))).toEqual(['公開組', '女子組']);
    expect(dots.map((el) => el.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    expect(q('[data-rank-dots]')!.getAttribute('aria-label')).toBe('第 1 張，共 2 張');
    await press(dots[1]);
    expect(scrollTo).toHaveBeenCalled();
    expect(q('[data-rank-dots]')!.getAttribute('aria-label')).toBe('第 2 張，共 2 張');
    expect(all('[data-rank-dots] button').map((el) => el.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    delete (Element.prototype as { scrollTo?: unknown }).scrollTo;
  });

  it('synchronizes the division exactly when a swipe crosses the halfway point', async () => {
    await show(twoDivisions());
    const slides = all('[class*="slide"]');
    Object.defineProperty(slides[0], 'offsetWidth', { value: 300 });
    const track = q('[aria-label="組別排名"]')!;
    await act(async () => { track.scrollLeft = 149; track.dispatchEvent(new Event('scroll')); });
    expect(q('[data-rank-dots]')!.getAttribute('aria-label')).toBe('第 1 張，共 2 張');
    await act(async () => { track.scrollLeft = 151; track.dispatchEvent(new Event('scroll')); });
    expect(q('[data-rank-dots]')!.getAttribute('aria-label')).toBe('第 2 張，共 2 張');
    await act(async () => { track.scrollLeft = 149; track.dispatchEvent(new Event('scroll')); });
    expect(q('[data-rank-dots]')!.getAttribute('aria-label')).toBe('第 1 張，共 2 張');
  });

  it('starts no timer or polling, and writes nothing to the browser', async () => {
    withMeasure();
    const interval = vi.spyOn(globalThis, 'setInterval');
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    await show(manyRows());
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    await pressText('展開全部（12 隊）');
    await pressText('完成', full()!);
    expect(interval).not.toHaveBeenCalled();
    expect(timeout.mock.calls.map(call => call[1])).toEqual([220]);
    expect(setItem).not.toHaveBeenCalled();
  });
});

describe('inside the phone board', () => {
  it('draws the standings body only on the standings tab, and links in from 現在 stay valid', async () => {
    await mount(board(clone(), 'standings'));
    expect(q('[data-phone-standings]')).not.toBeNull();
    await rerender(board(clone(), 'now'));
    expect(q('[data-phone-standings]')).toBeNull();
    expect(q(`a[href="${HREFS.standings}"]`)).not.toBeNull();
    await rerender(board(clone(), 'schedule'));
    expect(q('[data-phone-standings]')).toBeNull();
  });

  it('adds synchronized division chips without the old schedule filter row on the standings tab', async () => {
    await mount(board(twoDivisions(), 'standings'));
    expect(q('[aria-label="篩選賽程"]')).toBeNull();
    expect(all('[aria-label="組別"] button', q('[data-phone-standings]')!).map((el) => el.textContent)).toEqual(['公開組', '女子組']);
  });
});

describe('hiding the old standings content on phones', () => {
  const css = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/phone.module.css'), 'utf8');
  const own = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/standings/standings.module.css'), 'utf8');

  it('hides the old panel and its division select inside the screen media query, only when the phone body exists', () => {
    const phoneQuery = css.indexOf('@media screen');
    const panel = css.indexOf(".on:has([data-phone-standings]) [id='public-panel-standings'] { display: none; }");
    const filter = css.indexOf(".on:has([data-phone-standings]) [aria-label='排名篩選'] { display: none; }");
    expect(phoneQuery).toBeGreaterThan(-1);
    expect(panel).toBeGreaterThan(phoneQuery);
    expect(filter).toBeGreaterThan(phoneQuery);
  });

  it('draws the carousel with CSS only: snap, scroll-driven depth where supported, no motion when reduced', () => {
    expect(own).toContain('scroll-snap-type: x mandatory');
    expect(own).toContain('scroll-snap-align: center');
    expect(own).toMatch(/@supports \(animation-timeline: view\(\)\)/);
    expect(own).toContain('animation-timeline: view(inline)');
    expect(own).toContain('prefers-reduced-motion: no-preference');
    expect(own).toMatch(/\.track\[data-multi\] \.depth/);
    expect(own.indexOf('.body, .full { display: none; }')).toBeLessThan(own.indexOf('@media screen'));
  });
});


describe('S3f mobile ranking', () => {
  it('synchronizes division chips, manual swipes and dots in both directions', async () => {
    const scrollTo = vi.fn();
    Element.prototype.scrollTo = scrollTo as never;
    await show(twoDivisions());
    const chips = all('[aria-label="組別"] button');
    expect(chips.map((el) => el.textContent)).toEqual(['公開組', '女子組']);
    expect(chips[0].getAttribute('aria-current')).toBe('true');
    await press(chips[1]);
    expect(scrollTo).toHaveBeenCalled();
    expect(chips[1].getAttribute('aria-current')).toBe('true');
    expect(q('[data-rank-dots]')!.getAttribute('aria-label')).toBe('第 2 張，共 2 張');
    const carousel = q('[aria-label="組別排名"]')!;
    Object.defineProperty(all('[class*="slide"]')[0], 'offsetWidth', { value: 316 });
    await act(async () => { carousel.scrollLeft = 0; carousel.dispatchEvent(new Event('scroll')); });
    expect(chips[0].getAttribute('aria-current')).toBe('true');
    delete (Element.prototype as { scrollTo?: unknown }).scrollTo;
  });

  it('puts the capsule beside the title, opens stage/group rows with arrows and immediately closes on either selection', async () => {
    const s = clone(), table = s.results.standings[0];
    table.groupNo = 1; table.groupLabel = 'A';
    s.results.standings.push({ ...table, groupNo: 2, groupLabel: 'B', rows: [] });
    await show(s);
    const control = q('[aria-label="選擇排名"]', card())!;
    expect(control.parentElement!.parentElement!.querySelector('h2')?.textContent).toBe('公開組');
    expect(q('[aria-label="選擇小組"]', card())).toBeNull();
    await press(control);
    const stages = q('[role="group"][aria-label="階段"]', sheet()!)!;
    expect(stages.textContent).toContain('預賽');
    expect(stages.textContent).toContain('›');
    expect(q('[role="group"][aria-label="組"]', sheet()!)).not.toBeNull();
    await pressText('B 組', sheet()!);
    if (document.querySelector('[data-capsule-panel]')) await press(document.querySelector('[data-capsule-panel] button[aria-label="完成"]'));
    expect(sheet()).toBeNull();
    expect(control.textContent).toBe('預賽・B 組');
    await press(control);
    await pressText('決賽', sheet()!);
    if (document.querySelector('[data-capsule-panel]')) await press(document.querySelector('[data-capsule-panel] button[aria-label="完成"]'));
    expect(sheet()).toBeNull();
    expect(control.textContent).toBe('決賽');
  });

  it('keeps the same card height with and without an unread bell', async () => {
    const dock = document.createElement('div'); dock.dataset.phoneDock = '';
    document.body.append(dock);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const top = this.hasAttribute('data-phone-bell') ? 708 : this.hasAttribute('data-phone-dock') ? 760 : 100;
      return { x: 0, y: top, top, bottom: this.hasAttribute('data-phone-division-row') ? 160 : top, width: 390, height: 60, left: 0, right: 390, toJSON() {} };
    });
    await show(twoDivisions());
    const body = q('[data-mobile-ranks]')!;
    expect(Number.parseFloat(body.style.getPropertyValue('--rank-card-height'))).toBe(554);
    const withoutBell = body.style.getPropertyValue('--rank-card-height');
    const bell = document.createElement('button'); bell.dataset.phoneBell = '';
    await act(async () => { dock.append(bell); });
    expect(body.style.getPropertyValue('--rank-card-height')).toBe(withoutBell);
    await act(async () => { bell.remove(); });
    expect(body.style.getPropertyValue('--rank-card-height')).toBe(withoutBell);
    dock.remove();
  });

  it('shows fade and followed supplements only when rows do not fit, and keeps expand for hidden columns', async () => {
    withMeasure();
    const s = JSON.parse(JSON.stringify(manyRows()).replaceAll('large-11', uuid(9))) as PublicTournamentV1;
    follow(s, uuid(9));
    await show(s);
    expect(q('[data-rank-fade]', card())).not.toBeNull();
    expect(card().textContent).toContain('展開全部（12 隊）');
    expect(rowsOf(list()).at(-1)?.textContent).toContain('第12隊');
    expect(rowsOf(list()).at(-1)?.dataset.followed).toBe('true');
    await measureList(44 * 12 + 52);
    expect(q('[data-rank-fade]', card())).toBeNull();
    expect(card().textContent).toContain('展開全部');
  });

  it('defaults an elimination-only unfinished division to overall, with pending team names instead of a podium', async () => {
    const s = clone(); s.stages = s.stages.filter((stage) => stage.format === 'single_elim');
    s.results.overallPlacements = [{ divisionId: 'div-1', rule: 'bands-v1', complete: false, places: [] }];
    await show(s);
    expect(q('[data-rank-podium]', card())).toBeNull();
    expect(q('[aria-label="選擇排名"]', card())?.textContent).toBe('總名次');
    expect(q('[data-pending-rank]', card())?.textContent).toBe(`爭取 1–${s.teams.filter((team) => team.divisionId === 'div-1').length} 名`);
    expect(rowsOf(list()).every((row) => row.children[0].textContent === '')).toBe(true);
    expect(list().textContent).not.toContain('待定');
  });

  it('keeps confirmed places and disqualifications, counting tied occupied places before labelling the pending range', async () => {
    const s = clone();
    const teams = s.teams.filter((team) => team.divisionId === 'div-1');
    s.results.overallPlacements = [{ divisionId: 'div-1', rule: 'bands-v1', complete: false,
      places: [{ place: 2, bandEnd: 3, teamId: teams[1].id }, { place: 2, bandEnd: 3, teamId: teams[2].id }], disqualified: [teams[3].id] }];
    const division = buildMobileRanks(s)[0];
    expect(division.pendingRange).toEqual({ start: 1, end: 1 });
    expect(pendingRankLabel(division.pendingRange!)).toBe('爭取第 1 名');
    expect(division.overall!.map((row) => [row.teamId, row.rank, !!row.pending])).toEqual([
      [teams[0].id, null, true], [teams[1].id, 2, false], [teams[2].id, 2, false], [teams[3].id, null, false],
    ]);
    await show(s);
    expect(rankAndTeam(list()).map(([rank]) => rank)).toEqual(['', '2', '2', '—']);
    expect(q('[data-rank-podium]')).toBeNull();
  });

  it('keeps unfinished numeric divisions on their followed group and honors an explicit saved choice', () => {
    const s = clone(); s.stages = s.stages.filter((stage) => stage.format === 'round_robin');
    s.results.overallPlacements = [{ divisionId: 'div-1', rule: 'bands-v1', complete: false, places: [] }];
    const division = buildMobileRanks(s)[0];
    expect(mobileRankSelection(division, undefined, new Set()).stageId).toBe('stage-rr');
    expect(mobileRankSelection(division, { stageId: 'removed-stage', groupId: 'all' }, new Set()).stageId).toBe('stage-rr');
    expect(mobileRankSelection(division, { stageId: OVERALL, groupId: 'all' }, new Set()).stageId).toBe(OVERALL);
  });
});

function screenWidth(initial: number, reduced = false) {
  let width = initial;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    media: query,
    matches: query === '(prefers-reduced-motion: reduce)' && reduced || query === '(min-width: 40rem)' && width >= 640 || query === '(hover: hover) and (pointer: fine)',
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  return (next: number) => act(async () => {
    width = next;
    listeners.forEach((listener) => listener());
  });
}

describe('wide ranking cards (W4, 畫布 77)', () => {
  const previous = () => q('button[aria-label="上一組"]');
  const next = () => q('button[aria-label="下一組"]');
  const carousel = () => q('[aria-label="組別排名"]')!;
  const key = (element: HTMLElement, value: string) => act(async () => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
  });

  it('uses the event content width for the clamped card size and keeps compact CSS intact', () => {
    const css = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/standings/standings.module.css'), 'utf8');
    expect(css).toMatch(/--card-w: min\(270px, calc\(100cqw - 14px\)\)/);
    expect(css).toMatch(/--card-w: min\(640px, calc\(100cqw - 14px\)\)/);
    expect(css).toContain('.columns { display: flex; gap: var(--space-4); }');
    expect(css).toContain('.body[data-wide-ranks] .card[data-wide] { height: var(--rank-card-height);');
    expect(css).toContain('.arrow { display: none; }');
    expect(css).toContain('@media print {');
    expect(css).toContain('.body, .full { display: none !important; }');
  });

  it.each([640, 834, 1194, 1873])('renders the complete wide table in fullscreen and a truncated card at width %i', async (width) => {
    screenWidth(width);
    withMeasure();
    const s = manyRows();
    s.results.standings[0].groupNo = 1; s.results.standings[0].groupLabel = 'A';
    s.results.standings.push({ ...s.results.standings[0], groupNo: 2, groupLabel: 'B' });
    await show(s);
    await measureList(60);
    expect(card().hasAttribute('data-wide')).toBe(true);
    expect(all('[class*="head"] > span', card()).map((el) => el.textContent)).toEqual(['名次', '隊伍', '勝', '敗', '得分', '失分', '分差', '商率']);
    expect(card().textContent).toContain('展開全部');
    await pressText('展開全部（12 隊）');
    const built = buildStandings(s)[0].rows;
    const fullBody = q('[class*=fullBody]', full()!)!;
    expect(rowsOf(fullBody).map((row) => [...row.children].slice(2).map((cell) => cell.textContent))).toEqual(
      built.map((row) => [row.won, row.lost, row.pointsFor, row.pointsAgainst, row.pointsDiff, row.pointsRatio ?? '—'].map(String)),
    );
    expect(rowsOf(fullBody)).toHaveLength(12);
    expect(fullBody.textContent).toContain('第12隊');
    await pressText('完成', full()!);
    expect(full()).toBeNull();
    await press(q('[aria-label="選擇排名"]', card()));
    await pressText('B 組', sheet()!);
    expect(q('[aria-label="選擇排名"]', card())!.textContent).toContain('B 組');
    expect(previous()).toBeNull();
    expect(next()).toBeNull();
    expect(q('[aria-label="排名篩選"]')).toBeNull();
  });

  it('keeps overall places from fourth in one column and expands the complete list', async () => {
    screenWidth(834);
    withMeasure();
    const s = manyRows();
    s.results.overallPlacements = [{ divisionId: 'div-1', rule: 'bands-v1', complete: true,
      places: s.teams.map((team, i) => ({ place: i + 1, teamId: team.id, bandEnd: null })),
    }];
    await show(s);
    await measureList(60);
    expect(q('[data-rank-podium]', card())).not.toBeNull();
    expect(all('[data-rank-column]', card())).toHaveLength(0);
    expect(card().textContent).toContain('展開全部');
    await pressText('展開全部（12 隊）');
    expect(rankAndTeam(q('[class*=fullBody]', full()!)!).map(([rank]) => rank)).toEqual(['4', '5', '6', '7', '8', '9', '10', '11', '12']);
  });

  it('keeps ties, adjustments, followed rows and the App A4 tie playoff notice', async () => {
    screenWidth(834);
    const s = withUuidTeams(clone());
    s.stages = s.stages.filter((stage) => stage.id === 'stage-rr');
    s.results.standings[0].tiePlayoffNotice = true;
    s.results.standings[0].rows[1].rank = 1;
    s.results.standings[0].rows[2].rank = 1;
    s.advancementAdjustments = [{ stageId: 'stage-rr', teamId: uuid(2), kind: 'disqualified', replacementTeamId: uuid(3) }];
    follow(s, uuid(2));
    await show(s);
    const hint = q('[data-rank-tie-hint]', card())!;
    expect(hint.textContent).toBe('比序相同，由大會加賽或抽籤決定最終名次');
    expect(hint.nextElementSibling?.contains(q('[data-rank-order]', card()))).toBe(true);
    const marks = () => rowsOf(list()).map((row) => q('[data-rank-tie-mark]', row)?.textContent ?? null);
    expect(marks()).toEqual(['並列', '並列', '並列', null]);
    expect(rowsOf(list()).some((row) => row.getAttribute('aria-label')?.includes('並列'))).toBe(true);
    expect(q('[data-followed]', list())?.getAttribute('aria-label')).toContain('主辦方調整・取消資格（追蹤）');
    s.results.standings[0].tiePlayoffNotice = false;
    await rerender(<StandingsBody snapshot={clone(s)} />);
    expect(card().textContent).not.toContain('比序相同，由大會加賽決定最終名次');
    expect(marks()).toEqual([null, null, null, null]);
    s.results.standings[0].tiePlayoffNotice = true;
    s.results.standings[0].rows.slice(0, 3).forEach((row, index) => {
      row.rank = index + 1;
      row.tieResolution = 'lot';
    });
    await rerender(<StandingsBody snapshot={clone(s)} />);
    expect(marks()).toEqual(['抽籤', '抽籤', '抽籤', null]);
  });

  it('shows only available arrows and moves the carousel on clicks and arrow keys', async () => {
    screenWidth(1194);
    const scrollTo = vi.fn();
    await show(twoDivisions());
    Object.defineProperty(carousel(), 'scrollTo', { value: scrollTo });
    Object.defineProperty(all('[class*="slide"]')[0], 'offsetWidth', { value: 654 });
    expect(previous()).toBeNull();
    expect(next()).not.toBeNull();
    expect(next()!.tagName).toBe('BUTTON');
    await press(next());
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 654, behavior: 'smooth' });
    expect(next()).toBeNull();
    expect(previous()).not.toBeNull();
    await press(previous());
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: 'smooth' });
    expect(previous()).toBeNull();
    expect(carousel().tabIndex).toBe(0);
    await key(carousel(), 'ArrowRight');
    expect(next()).toBeNull();
    await key(carousel(), 'ArrowLeft');
    expect(previous()).toBeNull();
    await key(carousel(), 'ArrowLeft');
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: 'smooth' });
    // 子選單的左右鍵不可切換卡片。
    const stage = q('button[aria-label="選擇排名"]', card())!;
    await key(stage, 'ArrowRight');
    expect(previous()).toBeNull();
  });

  it('moves ranking pages instantly when reduced motion is enabled', async () => {
    screenWidth(1194, true);
    const scrollTo = vi.fn();
    await show(twoDivisions());
    Object.defineProperty(carousel(), 'scrollTo', { value: scrollTo });
    Object.defineProperty(all('[class*="slide"]')[0], 'offsetWidth', { value: 654 });
    await press(next());
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 654, behavior: 'instant' });
    await press(previous());
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: 'instant' });
    await key(carousel(), 'ArrowRight');
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 654, behavior: 'instant' });
  });

  it('tracks the nearest centered card after touch or trackpad scrolling', async () => {
    screenWidth(834);
    await show(twoDivisions());
    Object.defineProperty(all('[class*="slide"]')[0], 'offsetWidth', { value: 574 });
    await act(async () => {
      carousel().scrollLeft = 574;
      carousel().dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(next()).toBeNull();
    expect(previous()).not.toBeNull();
    await act(async () => {
      carousel().scrollLeft = -10;
      carousel().dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(previous()).toBeNull();
    expect(next()).not.toBeNull();
  });

  it('keeps compact rendering below 40rem, and preserves selections when resizing', async () => {
    const resize = screenWidth(639);
    withMeasure();
    await show(twoDivisions());
    expect(card().hasAttribute('data-wide')).toBe(false);
    expect(previous()).toBeNull();
    expect(next()).toBeNull();
    expect(carousel().hasAttribute('tabindex')).toBe(false);
    await pressText('決賽');
    await resize(640);
    expect(card().hasAttribute('data-wide')).toBe(true);
    expect(q('button[aria-label="選擇排名"]', card())?.textContent).toBe('決賽');
    expect(next()).not.toBeNull();
    await resize(390);
    expect(card().hasAttribute('data-wide')).toBe(false);
    expect(next()).toBeNull();
    expect(q('button[aria-label="選擇排名"]', card())?.textContent).toBe('決賽');
  });

  it('closes a compact fullscreen when widening and restores compact truncation when narrowing', async () => {
    const resize = screenWidth(390);
    withMeasure();
    await show(manyRows());
    await pressText('展開全部（12 隊）');
    expect(full()).not.toBeNull();
    await resize(834);
    expect(full()).toBeNull();
    expect(card().hasAttribute('inert')).toBe(false);
    expect(rowsOf(list()).length).toBeLessThan(12);
    expect(card().textContent).toContain('展開全部');
    await resize(390);
    expect(full()).toBeNull();
    expect(card().textContent).toContain('展開全部（12 隊）');
    expect(rowsOf(list()).length).toBeLessThan(12);
    expect(all('[class*="head"] > span', card()).map((el) => el.textContent)).toEqual(['名次', '隊伍', '勝', '敗']);
  });
});

describe.each([390, 1180])('three podium tiers at %i px', (width) => {
  it.each([
    { ranks: [1, 2, 2, 2], steps: ['2', '1', '3'], counts: [3, 1, 0] },
    { ranks: [1, 1, 3], steps: ['2', '1', '3'], counts: [0, 2, 1] },
    { ranks: [1, 1, 1], steps: ['2', '1', '3'], counts: [0, 3, 0] },
    { ranks: [1, 2, 3], steps: ['2', '1', '3'], counts: [1, 1, 1] },
  ])('renders $ranks without placeholders and hides unfinished awards', async ({ ranks, steps, counts }) => {
    screenWidth(width);
    const s = complete();
    s.results.overallPlacements![0].places = ranks.map((place, i) => ({ place, teamId: `team-${i + 1}`, bandEnd: null }));
    await show(s);
    const pod = q('[data-rank-podium]')!;
    expect(all('[data-rank]', pod).map((el) => el.dataset.rank)).toEqual(steps);
    expect(all('[data-rank]', pod).map((el) => all('[role="group"], [role="button"]', el).length)).toEqual(counts);
    for (const place of all('[data-rank]', pod)) {
      const empty = all('[role="group"], [role="button"]', place).length === 0;
      expect(place.getAttribute('aria-hidden')).toBe(empty ? 'true' : null);
      const step = place.querySelector('[class*="step"]')!;
      expect(step.hasAttribute('data-empty')).toBe(empty);
      if (empty) {
        expect(place.textContent).toBe('');
        expect(place.querySelector('svg, [class*="medal"]')).toBeNull();
      }
    }
    expect(pod.textContent).not.toContain('待定');
    expect(all('[class*="championName"]', pod).map((el) => el.textContent).sort()).toEqual(s.teams.slice(0, ranks.length).map((team) => team.name).sort());
    s.results.overallPlacements![0].complete = false;
    await rerender(<StandingsBody snapshot={clone(s)} />);
    expect(q('[data-rank-podium]')).toBeNull();
  });
});

it('centres the crown on its grid column and overrides both theme fills for empty tiers without changing geometry', () => {
  const css = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/standings/standings.module.css'), 'utf8');
  expect(css).toMatch(/\.crown \{[^}]*justify-self: center/);
  expect(css).toContain(".place[data-rank] .step[data-empty], :global([data-theme='dark']) .place[data-rank] .step[data-empty] { background: transparent; border: var(--border-w) solid var(--border-strong); box-shadow: none; }");
  expect(css).toMatch(/\.place \{ flex: 1; min-width: 0; display: grid; gap: 6px; \}/);
  expect(css).toContain(".place[data-rank='1'] { flex: 1.1; }");
  expect(css).toMatch(/\.place\[data-rank='1'\] \.step \{ height: 108px; \}/);
  expect(css).toMatch(/\.place\[data-rank='2'\] \.step \{ height: 84px; \}/);
  expect(css).toMatch(/\.step \{[^}]*height: 64px/);
});

describe.each([390, 1180])('issue 397 pending tie notice at %i px', (width) => {
  it.each([true, false, undefined])('reads flag %s and renders once directly below the podium', async (flag) => {
    screenWidth(width);
    const s = complete();
    s.results.overallPlacements![0].hasPendingTieResolution = flag;
    await show(s);
    const notice = '比序相同，由大會加賽或抽籤決定最終名次';
    const notices = all('p').filter((el) => el.textContent === notice);
    expect(notices).toHaveLength(flag ? 1 : 0);
    if (flag) expect(q('[data-rank-podium]')!.nextElementSibling).toBe(notices[0]);
  });
  it('does not show for ties confined to fourth and later places', async () => {
    screenWidth(width);
    const s = complete();
    s.results.overallPlacements![0].hasPendingTieResolution = false;
    s.results.overallPlacements![0].places = [1, 2, 3, 4, 4, 4].map((place, i) => ({ place, teamId: `team-${i + 1}`, bandEnd: place === 4 ? 6 : null }));
    await show(s);
    expect(q('[data-rank-podium]')).not.toBeNull();
    expect(document.body.textContent).not.toContain('比序相同，由大會加賽決定最終名次');
  });
});


describe('App 1.17 mobile rank parity', () => {
  it.each(['暫定', '暫定 · 尚有 32 場未完成', '已完成'])('shows %s in the card and fullscreen headers', async (status) => {
    withMeasure();
    const division = buildMobileRanks(manyRows())[0];
    const stage = division.stages[0], group = stage.groups[0];
    group.status = status;
    group.tiePlayoff = true;
    await mount(<PhoneChrome code="rank" announcements={[]} view="standings"><MobileRankCard division={division} selection={{ stageId: stage.id, groupId: group.id }} onSelect={() => {}} followed={new Set()} controlsOpen={false} onOpen={() => {}} /></PhoneChrome>);
    expect(q('[data-rank-status]', card())!.textContent).toBe(status);
    expect(q('[data-rank-tie-hint]', card())!.textContent).toBe('比序相同，由大會加賽或抽籤決定最終名次');
    await measureList(400);
    const visibleWithHint = rowsOf(card()).length;
    group.tiePlayoff = false;
    await rerender(<PhoneChrome code="rank" announcements={[]} view="standings"><MobileRankCard division={division} selection={{ stageId: stage.id, groupId: group.id }} onSelect={() => {}} followed={new Set()} controlsOpen={false} onOpen={() => {}} /></PhoneChrome>);
    // The observer now measures only the space below the header and hint.
    expect(rowsOf(card()).length).toBe(visibleWithHint);
    group.tiePlayoff = true;
    await rerender(<PhoneChrome code="rank" announcements={[]} view="standings"><MobileRankCard division={division} selection={{ stageId: stage.id, groupId: group.id }} onSelect={() => {}} followed={new Set()} controlsOpen={false} onOpen={() => {}} /></PhoneChrome>);
    await pressText(`展開全部（${group.rows.length} 隊）`, card());
    expect(q('[data-fullscreen-header] [data-rank-status]', full()!)!.textContent).toBe(status);
    const hint = q('[data-rank-tie-hint]', full()!)!;
    expect(hint.textContent).toBe('比序相同，由大會加賽或抽籤決定最終名次');
    expect(hint.nextElementSibling?.contains(q('[data-rank-order]', full()!))).toBe(true);
  });

  it('omits stage status and tie hints from overall rankings', async () => {
    const division = buildMobileRanks(complete())[0];
    division.stages.forEach((stage) => stage.groups.forEach((group) => { group.status = '暫定'; group.tiePlayoff = true; }));
    await mount(<PhoneChrome code="rank" announcements={[]} view="standings"><MobileRankCard division={division} selection={{ stageId: OVERALL, groupId: 'all' }} onSelect={() => {}} followed={new Set()} controlsOpen={false} onOpen={() => {}} /></PhoneChrome>);
    expect(q('[data-rank-status]')).toBeNull();
    expect(q('[data-rank-tie-hint]')).toBeNull();
  });
});


describe('whole-table ratio column', () => {
  async function showTable(snapshot: PublicTournamentV1, wide = false) {
    const division = buildMobileRanks(snapshot)[0];
    const stage = division.stages.find((stage) => stage.id === snapshot.results.standings[0].stageId)!;
    const group = stage.groups[0];
    await mount(<PhoneChrome code="rank" announcements={[]} view="standings"><MobileRankCard
      division={division} selection={{ stageId: stage.id, groupId: group.id }} onSelect={() => {}}
      followed={new Set(group.rows.slice(-1).map((row) => row.teamId!))} controlsOpen={false} onOpen={() => {}} wide={wide}
    /></PhoneChrome>);
    return group;
  }
  const headings = (from: ParentNode) => all('[class*="head"] > span', from).map((cell) => q("[aria-hidden=true]", cell)?.textContent ?? cell.textContent);
  const cells = (row: HTMLElement) => [...row.children].map((cell) => cell.textContent);
  const featured = (draws: boolean) => ['名次', '隊伍', '勝', ...(draws ? ['和', '敗', '積分'] : ['敗'])];

  it.each([false, true])('renders the ratio contract fixture with two decimals (wide=%s)', async (wide) => {
    const snapshot = structuredClone(ratioFixture) as PublicTournamentV1;
    expect(snapshot.results.standings[0].tiebreakers).toContain('全組商率');
    const group = await showTable(snapshot, wide);
    expect(headings(card())).toEqual(wide ? [...featured(false), '得分', '失分', '分差', '商率'] : featured(false));
    if (!wide) await pressText('展開全部（3 隊）', card());
    const table = wide ? card() : full()!;
    expect(rowsOf(table).map((row) => cells(row).at(-1))).toEqual(['1.64', '0.75', '0.75']);
    expect(q('[data-followed]', table)!.lastElementChild!.textContent).toBe('0.75');
    expect(group.rows.every((row) => row.standing?.pointsRatio?.match(/^\d+\.\d{2}$/))).toBe(true);
  });

  it.each([false, true])('retains the shared contract step with draws=%s and shows null as an em dash', async (allowDraws) => {
    const board = structuredClone(fixtureBoard());
    board.stages[0].config = { ...board.stages[0].config, tiebreakRule: 'ratio-v1', allowDraws };
    const snapshot = toPublicTournamentV1(board);
    expect(snapshot.results.standings[0].tiebreakers).toContain('全組商率');
    snapshot.results.standings[0].rows[0].pointsRatio = null;
    await showTable(snapshot);
    expect(headings(card())).toEqual(featured(allowDraws));
    await pressText('展開全部（4 隊）', card());
    expect(cells(rowsOf(full()!)[0]).at(-1)).toBe('—');
    await press(q('button[aria-label="比序說明"]', full()!));
    const help = q('[role="dialog"][aria-modal="true"]', full()!)!;
    expect(help.textContent).toContain('全組得失分商率（得分÷失分）');
    expect(help.textContent).toContain('全組得分除以失分');
  });

  it.each([false, true])('keeps ratio after difference in expanded rows with draws=%s', async (allowDraws) => {
    withMeasure();
    const snapshot = structuredClone(ratioFixture) as PublicTournamentV1;
    if (allowDraws) {
      snapshot.results.standings[0].tiebreakers = tiebreakWords('ratio-v1', true);
      snapshot.results.standings[0].rows = snapshot.results.standings[0].rows.map((row) => ({ ...row, drawn: 0, points: row.won * 3 }));
    }
    await showTable(snapshot);
    await measureList(1);
    await pressText('展開全部（3 隊）', card());
    expect(headings(full()!)).toEqual([...featured(allowDraws), ...(allowDraws ? ['賽'] : []), '分差', '得分', '商率']);
    expect(rowsOf(full()!).every((row) => row.children.length === headings(full()!).length)).toBe(true);
    expect(rowsOf(full()!).map((row) => cells(row).slice(-2))).toEqual([['23', '1.64'], ['15', '0.75'], ['12', '0.75']]);
  });

  it('keeps long real team names inside the same shared scroll layout when expanded', async () => {
    withMeasure();
    const snapshot = structuredClone(ratioFixture) as PublicTournamentV1;
    snapshot.teams[0].name = '星光市立第一高級中學滾球代表隊0';
    await showTable(snapshot);
    await measureList(1);
    await pressText('展開全部（3 隊）', card());
    expect(full()!.textContent).toContain(snapshot.teams[0].name);
    const name = all('[class*=teamName]', full()!).find(el => el.textContent === snapshot.teams[0].name)!;
    expect(name.closest('[data-rank-numeric]')).not.toBeNull();
    expect(name.closest('[data-rank-scroll]')).toBeNull();
    const css = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/standings/standings.module.css'), 'utf8');
    expect(css).toContain('.teamName { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }');
  });

  it('keeps the complete wide draw order in both card and fullscreen', async () => {
    withMeasure();
    const snapshot = structuredClone(ratioFixture) as PublicTournamentV1;
    snapshot.results.standings[0].tiebreakers = ['勝場數'];
    snapshot.results.standings[0].rows.forEach((row, i) => { row.points = 3; row.drawn = 1; row.pointsRatio = i === 1 ? null : 1.234; });
    const group = await showTable(snapshot, true);
    const expected = [...featured(true), '賽', '得分', '失分', '分差', '商率'];
    expect(headings(card())).toEqual(expected);
    expect(q('[data-rank-scroll]', card())).toBeNull();
    await measureList(1);
    await pressText('展開全部（3 隊）', card());
    expect(headings(full()!)).toEqual(expected);
    expect(rowsOf(full()!).map(row => cells(row).slice(2))).toEqual(group.rows.map(({ standing: row }) => [row!.won, row!.drawn, row!.lost, row!.points, row!.played, row!.pointsFor, row!.pointsAgainst, row!.pointsDiff, row!.pointsRatio ?? '—'].map(String)));
  });

  it.each([
    ['diff-v1', clone()],
    ['h2h-ratio-v1', drawsFixture],
  ])('preserves every existing header and numeric cell for the %s fixture', async (_, fixture) => {
    const snapshot = structuredClone(fixture) as PublicTournamentV1;
    const group = await showTable(snapshot);
    const draws = group.rows.some((row) => row.standing?.points !== undefined);
    expect(headings(card())).toEqual(featured(draws));
    await pressText(`展開全部（${group.rows.length} 隊）`, card());
    expect(rowsOf(full()!).map((row) => cells(row).slice(2))).toEqual(group.rows.map(({ standing: row }) =>
      (draws ? [row!.won, row!.drawn ?? 0, row!.lost, row!.points, row!.played, row!.pointsDiff, row!.pointsFor, row!.pointsRatio ?? '—'] : [row!.won, row!.lost, row!.pointsDiff, row!.pointsFor, row!.pointsRatio ?? '—']).map(String)));
    expect(q('[data-ratio]', card())).toBeNull();
  });

  it.each([false, true])('shows Swiss criteria once in the table and fullscreen (wide=%s)', async (wide) => {
    withMeasure();
    const snapshot = structuredClone(swissFixture) as PublicTournamentV1;
    const raw = snapshot.results.standings[0];
    raw.tiebreakers = ['勝場數', '得失分商率（得分÷失分）', '得分', '對手勝場', '得失分差（得分減失分）', '兩隊對戰成績'];
    raw.rows.forEach((row) => {
      row.decidedBy = '小分差';
      row.tiebreakValues = [{ criterion: 'pr', label: '商率', value: 1.234 }];
    });
    await showTable(snapshot, wide);
    const primary = ['名次', '隊伍', '勝', '商率', '得分', 'BHN'];
    const expected = [...primary, '敗', '分差', ...(wide ? ['失分'] : [])];
    expect(headings(card())).toEqual(wide ? expected : primary);
    expect(cells(rowsOf(card())[0]).slice(3, 6)).toEqual(['1.23', String(raw.rows[0].pointsFor), '—']);
    expect(q('[data-rank-order]', card())?.textContent).toBe('勝場 → 商率 → 得分 → BHN → 分差 → 兩隊對戰');
    expect(q('[data-rank-scroll]', card())).toBeNull();
    if (!wide) expect(rowsOf(card())[0].getAttribute('aria-label')).toContain('以得失分差分開');
    await measureList(1);
    await pressText('展開全部（5 隊）', card());
    expect(headings(full()!)).toEqual(expected);
    expect(q('[data-rank-order]', full()!)?.textContent).toBe(q('[data-rank-order]', card())?.textContent);
    {
      const host = full()!;
      const trigger = q('button[aria-label="比序說明"]', host)!;
      expect(trigger.closest('[data-rank-scroll]')).toBeNull();
      await press(trigger);
      const dialog = q('[role="dialog"][aria-modal="true"]', host)!;
      expect(dialog.textContent).toContain('BHN｜對手勝場');
      expect(dialog.textContent).toContain('加總所有對手的勝場');
      expect(dialog.textContent).not.toContain('fBHN');
      await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
      expect(q('[role="dialog"][aria-modal="true"]', host)).toBeNull();
      expect(full()).toBe(host);
      expect(document.activeElement).toBe(trigger);
    }
  });

  it.each([false, true])('keeps Swiss long names in fixed-height rows with the full accessible name (wide=%s)', async (wide) => {
    withMeasure();
    const snapshot = structuredClone(swissFixture) as PublicTournamentV1;
    const raw = snapshot.results.standings[0];
    raw.tiebreakers = ['勝場數', '小分差（得分減失分）', '兩隊對戰成績'];
    raw.rows[0].decidedBy = '對戰關係';
    const team = snapshot.teams.find(({ id }) => id === raw.rows[0].teamId)!;
    team.name = '星羽市立第一高級中學法式滾球校友聯合代表隊藍隊年度選拔甲組';
    expect(Array.from(team.name)).toHaveLength(29);
    await showTable(snapshot, wide);
    const checkRow = (view: ParentNode) => {
      const row = rowsOf(view)[0];
      const name = q('[class*="teamName"]', row)!;
      expect(name.textContent).toBe(team.name);
      expect(name.parentElement).toBe(row.children[1]);
      expect(name.closest('[data-swiss-rank]')).not.toBeNull();
      expect(Number.parseFloat(row.style.height)).toBe(wide ? 48 : 44);
      expect(row.getAttribute('aria-label')).toContain(team.name);
      expect(row.getAttribute('aria-label')).toContain('以對戰關係分開');
    };
    checkRow(card());
    await measureList(1);
    await pressText('展開全部（5 隊）', card());
    checkRow(full()!);

    const css = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/standings/standings.module.css'), 'utf8');
    expect(css).toContain('.teamName { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }');
    expect(css).not.toMatch(/\[data-swiss-rank\][^{]*\.teamName\s*\{/);
  });

  it.each(['h2h-ratio-v1', 'h2h-diff-v1', 'diff-v1'] as const)('shows all numeric columns for %s without draws', async (tiebreakRule) => {
    const board = structuredClone(fixtureBoard());
    board.stages[0].config = { ...board.stages[0].config, tiebreakRule };
    const group = await showTable(toPublicTournamentV1(board));
    expect(headings(card())).toEqual(featured(false));
    await pressText(`展開全部（${group.rows.length} 隊）`, card());
    expect(rowsOf(full()!).map((row) => cells(row).slice(2))).toEqual(group.rows.map(({ standing: row }) => [row!.won, row!.lost, row!.pointsDiff, row!.pointsFor, row!.pointsRatio ?? '—'].map(String)));
    expect(q('[data-ratio]', card())).toBeNull();
  });
});
