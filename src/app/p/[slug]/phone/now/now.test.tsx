// @vitest-environment jsdom
import { completeSheetClose } from '../test-helpers';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicTournamentV1 } from '@contract/v1';
import { clone, match, twoDivisions } from '@participant/__fixtures__/snapshots';
import { selectNowRounds } from '@participant/model/now';
import { buildLookup, buildOverall, buildRoster, matchRow } from '@participant/model/view';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { toPublicTournamentV1 } from '@/lib/public/contract/to-v1';
import { encodeFollows, FOLLOWS_STORAGE_KEY, followTeam, joinTournament, emptyFollows } from '@/lib/public/follows';
import type { PublicBoardView } from '@/lib/public/board';
import { PhoneLiveProvider } from '../live-context';
import { PhoneBoard } from '../PhoneBoard';
import { isoAt, msOf, nowIso } from '../test-helpers';
import { MatchLine } from './MatchLine';
import { NowTab } from './NowTab';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/p/2026-open-k3m9px',
}));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CODE = '2026-open-k3m9px';
const STANDINGS = `/p/${CODE}?view=standings`;
const HREFS: Record<PublicBoardView, string> = {
  now: `/p/${CODE}`, schedule: `/p/${CODE}?view=schedule`, bracket: `/p/${CODE}?view=bracket`,
  standings: STANDINGS, info: `/p/${CODE}?view=info`,
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function mount(node: ReactNode) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => { root!.render(node); });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  vi.useRealTimers();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const headings = () => all('h2, h3').map((el) => el.textContent);
const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);

describe('NowTab (App NowTab.test.tsx scenarios)', () => {
  const render = (s: PublicTournamentV1, followed: ReadonlySet<string> = new Set()) =>
    mount(<NowTab rounds={selectNowRounds(s, undefined, followed)} followed={followed} />);

  it('shows only 接下來已排定的場次 when no match is playing, with time in the heading only', async () => {
    const s = clone();
    s.matches = [match({ id: 'next', matchNo: 7, exactTime: false, scoreA: 5, scoreB: 3 })];
    await render(s);
    expect(headings()).toEqual(['接下來已排定的場次']);
    expect(document.body.textContent?.split('約 09:00').length).toBe(2);
    expect(document.body.textContent).not.toContain('5 : 3');
    expect(document.body.textContent).toContain('場次 7');
    expect(document.body.textContent).toContain('中央球場');
  });

  it('shows only 進行中 when the last round is playing, hiding row times and scores', async () => {
    const s = clone();
    s.matches = [match({ id: 'playing', matchNo: 7, status: 'playing', scoreA: 11, scoreB: 7 })];
    await render(s);
    expect(headings()).toEqual(['進行中']);
    expect(document.body.textContent).not.toContain('09:00');
    expect(document.body.textContent).not.toContain('11 : 7');
  });

  it('shows live then next sections, group metadata and followed matches first', async () => {
    const s = twoDivisions();
    s.results.standings.push({ ...s.results.standings[0], stageId: 'stage-w', groupNo: 1, groupLabel: 'A' });
    s.matches = [
      match({ id: 'ordinary', matchNo: 8, status: 'playing', courtNo: 1 }),
      match({ id: 'followed', matchNo: 7, stageId: 'stage-w', groupNo: 1, status: 'playing', courtNo: 3, teamAId: 'team-5', teamBId: 'team-6' }),
      match({ id: 'next', matchNo: 13, scheduledAt: '2026-08-02T01:00:00.000Z' }),
    ];
    await render(s, new Set(['team-6']));
    expect(headings()).toEqual(['進行中', '接下來已排定的場次']);
    expect(all('[class*="meta"]').map((el) => el.textContent)).toEqual(['場次 7 · 女子組 · 女子循環', '場次 8 · 公開組 · 預賽', '場次 13 · 公開組 · 預賽']);
    expect(all('[data-kind="follow"]')).toHaveLength(1);
    expect(all('[data-followed]')).toHaveLength(1);
    expect(q('[class*="when"]')?.textContent).toBe('公開組 · 第 2 天 · 8/2（日） · 09:00');
  });

  it('MatchLine defaults to no time, score or result styles; later slices can opt into scores and results', async () => {
    const s = clone();
    const row = matchRow(buildLookup(s), match({ id: 'done', matchNo: 7, status: 'done', scoreA: 13, scoreB: 7 }), s.timeZone);
    await mount(<MatchLine row={row} context="A 組" />);
    expect(document.body.textContent).not.toContain(row.time);
    expect(document.body.textContent).not.toContain('13 : 7');
    expect(document.body.textContent).toContain('vs');
    expect(all('[data-state]')).toHaveLength(0);
    await act(async () => { root!.render(<MatchLine row={row} context="A 組" showScore showResult />); });
    expect(document.body.textContent).toContain('13 : 7');
    expect(all('[data-state="winner"]').map((el) => el.textContent)).toEqual([row.a.name]);
    expect(all('[data-state="loser"]').map((el) => el.textContent)).toEqual([row.b.name]);
    expect(document.body.textContent).not.toContain('完成');
  });
});

describe('complete overall summary (App S3 scenarios)', () => {
  function completed() {
    const s = twoDivisions();
    s.matches = [match({ id: 'done', status: 'done', scoreA: 13, scoreB: 2 })];
    s.results.standings.forEach((table) => { table.provisional = false; table.outstanding = 0; });
    s.results.overallPlacements = [
      { divisionId: 'div-1', rule: 'bands-v1', complete: true, awardPlaces: 2, places: [
        { place: 1, bandEnd: null, teamId: 'team-2' },
        { place: 2, bandEnd: null, teamId: 'team-1' },
        { place: 3, bandEnd: null, teamId: 'team-3' },
      ] },
      { divisionId: 'div-2', rule: 'bands-v1', complete: true, places: [
        { place: 1, bandEnd: null, teamId: 'team-5' },
        { place: 2, bandEnd: null, teamId: 'team-6' },
      ] },
    ];
    return s;
  }
  const render = (s: PublicTournamentV1, followed: ReadonlySet<string> = new Set(), href: string | undefined = undefined) =>
    mount(<NowTab rounds={selectNowRounds(s)} overall={buildOverall(s)} followed={followed} fullRankingsHref={href} />);

  it('shows each division, one team per row, award limit and followed steel blue row', async () => {
    await render(completed(), new Set(['team-1']));
    expect(headings()).toEqual(['總名次', '公開組', '女子組']);
    expect(byLabel('第 1 名 乙隊')).not.toBeNull();
    const followed = byLabel('第 2 名 甲隊（追蹤）');
    expect(followed).not.toBeNull();
    expect(followed!.hasAttribute('data-followed')).toBe(true);
    expect(followed!.querySelector('[data-kind="follow"]')?.textContent).toBe('追蹤');
    expect(document.body.textContent).not.toContain('丙隊');
    expect(byLabel('第 1 名 戊隊')).not.toBeNull();
    expect(byLabel('第 2 名 己隊')).not.toBeNull();
    expect(document.body.textContent).not.toContain('全部比賽已結束');
  });

  it('opens the team sheet from a final placement and restores focus after following', async () => {
    const s = completed();
    const toggle = vi.fn(() => null);
    await mount(<NowTab snapshot={s} rounds={selectNowRounds(s)} overall={buildOverall(s)}
      roster={buildRoster(s).flatMap((division) => division.teams)} onToggleTeam={toggle} />);
    const row = byLabel('第 1 名 乙隊')!;
    expect(row.tagName).toBe('BUTTON');
    await act(async () => row.click());
    expect(q('dialog')?.textContent).toContain('2. 乙隊');
    await act(async () => byLabel('追蹤 乙隊')!.click());
    expect(toggle).toHaveBeenCalledWith('team-2');
    await act(async () => all('dialog button').find((button) => button.textContent === '完成')!.click());
    await completeSheetClose();
    expect(q('dialog')).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it.each([undefined, 9])('limits by server rank with awardPlaces=%s, keeping tied teams at the cutoff', async (awardPlaces) => {
    const s = completed();
    s.teams = Array.from({ length: 11 }, (_, i) => ({ ...s.teams[0], id: `rank-${i}`, name: `隊伍 ${i}` }));
    s.results.overallPlacements = [{
      divisionId: 'div-1', rule: 'bands-v1', complete: true, awardPlaces,
      places: s.teams.map((team, i) => ({ place: i < 8 ? i + 1 : i, bandEnd: null, teamId: team.id })),
    }];
    await render(s);
    const lastRank = awardPlaces ?? 8;
    expect(document.body.textContent).toContain(`隊伍 ${lastRank}`);
    expect(document.body.textContent).not.toContain(`隊伍 ${lastRank + 1}`);
    expect(all('li[aria-label^="第 "]')).toHaveLength(lastRank + 1);
  });

  it('preserves server band labels and does not infer places', async () => {
    const s = completed();
    s.results.overallPlacements![0].awardPlaces = 3;
    s.results.overallPlacements![0].places = [
      { place: 3, bandEnd: 4, teamId: 'team-3' },
      { place: 3, bandEnd: 4, teamId: 'team-4' },
    ];
    await render(s);
    expect(byLabel('第 3–4 名（並列） 丙隊')).not.toBeNull();
    expect(byLabel('第 3–4 名（並列） 丁隊')).not.toBeNull();
    expect(all('[class*="place"]').filter((el) => el.textContent === '3–4（並列）')).toHaveLength(2);
  });

  it('keeps a single division heading', async () => {
    const s = completed();
    s.schedule.divisions = s.schedule.divisions.slice(0, 1);
    s.results.overallPlacements = s.results.overallPlacements!.slice(0, 1);
    await render(s);
    expect(headings()).toEqual(['總名次', '公開組']);
  });

  it('links 完整名次 to the standings tab', async () => {
    await render(completed(), new Set(), STANDINGS);
    const link = all('a').find((a) => a.textContent === '完整名次');
    expect(link?.getAttribute('href')).toBe(STANDINGS);
  });

  it.each([false, true])('falls back to the original text without any overall rows (empty entry=%s)', async (emptyEntry) => {
    const s = completed();
    s.results.overallPlacements = emptyEntry ? [{ ...s.results.overallPlacements![0], places: [] }] : [];
    await render(s, new Set(), STANDINGS);
    expect(document.body.textContent).toBe('全部比賽已結束。到「排名」分頁查看排名與最終名次。');
    expect(all('a')).toHaveLength(0);
  });

  it('shows live rounds instead of overall results before completion', async () => {
    const s = completed();
    s.matches = [match({ id: 'playing', status: 'playing' })];
    await render(s);
    expect(headings()).toEqual(['進行中']);
  });
});

describe('empty states', () => {
  it('prints the waiting and empty texts', async () => {
    const waiting = clone();
    waiting.matches = [match({ id: 'later', teamAId: null })];
    await mount(<NowTab rounds={selectNowRounds(waiting)} />);
    expect(document.body.textContent).toBe('目前沒有進行中或已就緒的場次。主辦單位更新賽程或前一場結束後，這裡會顯示最新場次。');
    const empty = clone();
    empty.matches = [];
    await act(async () => { root!.render(<NowTab rounds={selectNowRounds(empty)} />); });
    expect(document.body.textContent).toBe('賽程尚未公布。');
  });
});

describe('phone now tab in the board', () => {
  const NOW = msOf('2026-10-30T02:00:00Z');
  const withAnnouncement = (createdAt: number) => toPublicTournamentV1({
    ...fixtureBoard(),
    readAt: nowIso(),
    announcements: [{ id: 'a', body: '最新公告', createdAt: isoAt(createdAt) }],
  });

  const board = (snapshot: PublicTournamentV1, view: PublicBoardView = 'now') =>
    <PhoneLiveProvider><PhoneBoard snapshot={snapshot} view={view} hrefs={HREFS} /></PhoneLiveProvider>;

  it('shows the latest announcement card even before joining (preview), and opens settings', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    await mount(board(withAnnouncement(NOW - 3600_000)));
    const card = byLabel('查看公告');
    expect(card).not.toBeNull();
    expect(card!.textContent).toBe('公告 · 09:00最新公告');
    expect(q('button[aria-label="加入我的賽況"]')).not.toBeNull();
    await act(async () => { card!.click(); });
    expect(window.location.hash).toBe('#settings');
  });

  it('keeps every announcement in settings after closing the Now card', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const snapshot = withAnnouncement(NOW);
    snapshot.announcements = [
      { id: 'latest', body: '新公告', createdAt: isoAt(NOW) },
      { id: 'older', body: '較早公告', createdAt: isoAt(NOW - 60000) },
    ];
    await mount(board(snapshot));
    await act(async () => { byLabel('關閉公告')!.click(); });
    expect(byLabel('查看公告')).toBeNull();
    expect(window.location.hash).toBe('');

    await act(async () => { byLabel('設定')!.click(); });
    const showAll = all('[data-phone-layer="設定"] button').find((button) => button.textContent?.startsWith('全部公告'));
    await act(async () => { showAll!.click(); });
    expect(all('[data-phone-layer="全部公告"] li p').map((body) => body.textContent)).toEqual(['新公告', '較早公告']);
  });

  it('hides the card after 24 hours', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    await mount(board(withAnnouncement(NOW - 86400_000 - 1000)));
    expect(byLabel('查看公告')).toBeNull();
  });

  it('judges a new snapshot by the clock at the time it arrives, with no timer', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const timers = vi.spyOn(globalThis, 'setInterval');
    await mount(board(withAnnouncement(NOW - 86400_000 + 60_000)));
    expect(byLabel('查看公告')).not.toBeNull();
    vi.setSystemTime(NOW + 120_000);
    expect(byLabel('查看公告')).not.toBeNull();
    await act(async () => { root!.render(board(withAnnouncement(NOW - 86400_000 + 60_000))); });
    expect(byLabel('查看公告')).toBeNull();
    await act(async () => { root!.render(board(withAnnouncement(NOW + 90_000))); });
    expect(byLabel('查看公告')).not.toBeNull();
    expect(timers).not.toHaveBeenCalled();
  });

  it('draws no 我的隊伍 card of its own, and other tabs draw nothing of their own', async () => {
    await mount(board(withAnnouncement(NOW)));
    expect(q('[data-phone-now]')).not.toBeNull();
    expect(q('[data-phone-now]')!.textContent).not.toMatch(/追蹤隊伍|我的隊伍|搜尋/);
    await act(async () => { root!.render(board(withAnnouncement(NOW), 'schedule')); });
    expect(q('[data-phone-now]')).toBeNull();
  });

  it('puts followed matches first from the stored follows', async () => {
    const id = '5f1d6b2a-0000-4000-8000-0000000000a1';
    const base = fixtureBoard();
    const swapped = JSON.parse(JSON.stringify({ ...base, readAt: nowIso() }).replaceAll('"team-2"', `"${id}"`));
    swapped.matches = [
      { ...base.matches[0], id: 'm-1', matchNo: 1, status: 'playing', courtNo: 1, teamAId: 'team-1', teamBId: 'team-3' },
      { ...base.matches[0], id: 'm-2', matchNo: 2, status: 'playing', courtNo: 2, teamAId: 'team-4', teamBId: id },
    ];
    const joined = joinTournament(emptyFollows(), CODE, swapped.tournament.name).state;
    const state = followTeam(joined, CODE, swapped.tournament.name, id, [id]).state;
    localStorage.setItem(FOLLOWS_STORAGE_KEY, encodeFollows(state));
    await mount(board(toPublicTournamentV1(swapped)));
    expect(all('[data-phone-now] [class*="meta"]').map((el) => el.textContent?.slice(0, 4))).toEqual(['場次 2', '場次 1']);
    expect(all('[data-phone-now] [data-followed]')).toHaveLength(1);
  });

  it('changes Swiss reservations without highlighting matches and still highlights a real moved match', async () => {
    const s = clone();
    s.stages[0].format = 'swiss';
    s.matches = [
      match({ id: 'ready', courtNo: 1 }),
      match({ id: 'hold', reserved: true, roundNo: 2, teamAId: null, teamBId: null }),
    ];
    await mount(board(s));
    const pendingChanged = structuredClone(s);
    pendingChanged.matches[1].scheduledAt = '2026-08-01T04:00:00Z';
    await act(async () => { root!.render(board(pendingChanged)); });
    expect(q('[data-phone-now]')?.textContent).toContain('8/1（六） · 預留時段 12:00');
    expect(all('[data-phone-now] [data-match-id]').map((el) => el.dataset.matchId)).toEqual(['ready']);
    expect(all('[data-match-feedback]')).toHaveLength(0);

    const moved = structuredClone(pendingChanged);
    moved.matches[0].courtNo = 2;
    await act(async () => { root!.render(board(moved)); });
    expect(q('[data-match-id="ready"] [data-match-feedback]')).not.toBeNull();
  });
});

describe('hiding the old now content on phones', () => {
  const css = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/phone.module.css'), 'utf8');

  it('hides the whole old panel (the old 我的隊伍 card goes too), only when the phone body exists, inside the screen media query', () => {
    const phoneQuery = css.indexOf('@media screen');
    const rule = css.indexOf(".on:has([data-phone-now]) [id='public-panel-now'] { display: none; }");
    expect(phoneQuery).toBeGreaterThan(-1);
    expect(rule).toBeGreaterThan(phoneQuery);
    expect(css).not.toContain(':not(:has([id=\'public-my-team\']))');
  });
});

it('opens either team sheet only from names, closes it and shows follow feedback', async () => {
  const s = clone();
  s.matches = [match({ id: 'next', matchNo: 7 })];
  const toggle = vi.fn(() => '已達追蹤上限');
  await mount(<NowTab rounds={selectNowRounds(s)} roster={buildRoster(s).flatMap((d) => d.teams)} onToggleTeam={toggle} />);
  await act(async () => { q('[class*="meta"]')!.click(); q('[class*="muted"]')!.click(); });
  expect(q('dialog')).toBeNull();
  await act(async () => byLabel('查看 甲隊 隊伍資料')!.click());
  expect(q('dialog')?.textContent).toContain('1. 甲隊');
  await act(async () => byLabel('追蹤 甲隊')!.click());
  expect(toggle).toHaveBeenCalledWith('team-1');
  expect(q('[role="status"]')?.textContent).toBe('已達追蹤上限');
  await act(async () => all('dialog button').find((el) => el.textContent === '完成')!.click());
  await completeSheetClose();
  expect(q('dialog')).toBeNull();
  await act(async () => byLabel('查看 乙隊 隊伍資料')!.click());
  expect(q('dialog')?.textContent).toContain('2. 乙隊');
  expect(q('[role="status"]')?.textContent).toBe('');
});

it.each([
  { teamAId: null, slotALabel: '預賽第 1 名' },
  { bye: true, teamBId: null },
])('leaves pending and bye names as plain text: %o', async (patch) => {
  const s = clone();
  const row = matchRow(buildLookup(s), match({ id: 'plain', ...patch }), s.timeZone);
  const onTeam = vi.fn();
  await mount(<MatchLine row={row} context="預賽" onTeam={onTeam} />);
  expect(byLabel(`查看 ${row.a.name} 隊伍資料`)).toBeNull();
  await act(async () => all('span').find((el) => el.textContent === row.a.name)!.click());
  expect(onTeam).not.toHaveBeenCalled();
});
