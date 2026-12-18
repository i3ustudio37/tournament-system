// @vitest-environment jsdom
import { completeSheetClose } from '../test-helpers';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { glyphs } from '@/ds/icons/glyphs';
import type { PublicTournamentV1 } from '@contract/v1';
import { clone, match, twoDivisions } from '@participant/__fixtures__/snapshots';
import { DEFAULT_SCHEDULE_FILTER, scheduleSummary } from '@participant/model/schedule-filter';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { toPublicTournamentV1 } from '@/lib/public/contract/to-v1';
import { emptyFollows, encodeFollows, FOLLOWS_STORAGE_KEY, followTeam, joinTournament } from '@/lib/public/follows';
import { parsePublicBoardSelection, type PublicBoardView } from '@/lib/public/board';
import { PhoneLiveProvider } from '../live-context';
import { PhoneBoard } from '../PhoneBoard';
import { PhoneChrome } from '../PhoneChrome';
import { dateOf, nowIso } from '../test-helpers';
import { ScheduleBody } from './ScheduleBody';
import { PublicSchedule, buildPublicScheduleData } from '../../PublicSchedule';
import { legacyScheduleFilterKey, scheduleFilterKey } from './schedule-store';

const replace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => '/p/2026-open-k3m9px',
}));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: ({ href, onNavigate, ...props }: { href: string; onNavigate?: () => void }) => createElement('a', {
    href, ...props, ...(onNavigate === undefined ? {} : { onClick: (event: { preventDefault: () => void }) => {
      event.preventDefault();
      onNavigate();
    } }),
  }) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const withChrome = (node: ReactNode) => <PhoneChrome code="schedule-test" announcements={[]} view="schedule">{node}</PhoneChrome>;

async function mount(node: ReactNode) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => { root!.render(withChrome(node)); });
}

async function unmount() {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
}

afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  replace.mockClear();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const byLabel = (label: string) => q(`[aria-label="${label}"]`);
const searchInput = () => document.querySelector<HTMLInputElement>('input[aria-label="搜尋場次"]')!;
const search = (value: string) => act(async () => {
  const input = searchInput();
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setValue.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const bar = () => byLabel('篩選賽程');
const sheet = () => q('dialog') ?? q('[role="dialog"]');
const matchNos = () => all('[data-phone-schedule] section [class*="meta"]').map((el) => el.textContent!.split(' · ')[0]);
const headings = () => all('[data-phone-schedule] h2').map((el) => el.textContent);
const rowLabels = () => all('[role="dialog"] [class*="meta"]').map((el) => el.textContent);
const chipsOf = (container: ParentNode = document) => [...container.querySelectorAll<HTMLElement>('[role="dialog"] button[aria-pressed]')];
const chip = (name: string) => {
  const found = name === '只看追蹤' ? byLabel(name) : chipsOf().find((el) => el.textContent === name);

  if (!found) throw new Error(`no chip ${name}`);

  return found;
};
const press = async (el: Element | null) => { await act(async () => { (el as HTMLElement).click(); }); await completeSheetClose(); };
const openFilters = () => { if (sheet()) return Promise.resolve(); bar()?.focus(); return press(bar()); };
const done = () => q('dialog') ? press(all('dialog button').find((el) => el.textContent === '完成')!)
  : sheet() ? press(byLabel('關閉篩選')) : Promise.resolve();
const choose = async (name: string) => {
  if (name === '只看追蹤') { if (sheet()) await done(); await press(byLabel(name)); return; }
  if (!sheet()) await openFilters();
  await press(chip(name));
  expect(sheet()).not.toBeNull();
};
const selected = (name: string) => chip(name).getAttribute('aria-pressed') === 'true';
const stored = (code: string) => JSON.parse(localStorage.getItem(scheduleFilterKey(code))!);
const show = (snapshot: PublicTournamentV1, divisionId: string | null = null) =>
  mount(<ScheduleBody snapshot={snapshot} divisionId={divisionId} />);

const uuid = (n: number) => `5f1d6b2a-0000-4000-8000-00000000000${n}`;
/** The followed-team store only trusts UUID team ids, so the fixture's `team-N` ids become UUIDs. */
function withUuidTeams(snapshot: PublicTournamentV1): PublicTournamentV1 {
  let text = JSON.stringify(snapshot);

  for (let n = 1; n <= 6; n++) text = text.replaceAll(`"team-${n}"`, `"${uuid(n)}"`);

  return JSON.parse(text) as PublicTournamentV1;
}
function follow(snapshot: PublicTournamentV1, ...teams: number[]) {
  const { code, name } = snapshot.tournament;
  let state = joinTournament(emptyFollows(), code, name).state;

  for (const n of teams) state = followTeam(state, code, name, uuid(n), snapshot.teams.map((team) => team.id)).state;
  localStorage.setItem(FOLLOWS_STORAGE_KEY, encodeFollows(state));
}
const seed = (snapshot: PublicTournamentV1, value: Record<string, unknown>) => {
  localStorage.removeItem(scheduleFilterKey(snapshot.tournament.code));
  localStorage.setItem(legacyScheduleFilterKey(snapshot.tournament.code), JSON.stringify(value));
};
const withCode = (snapshot: PublicTournamentV1, code: string) => {
  snapshot.tournament.code = code;

  return snapshot;
};

it.each([
  ['中央球場', '中央球場'],
  [null, '場地 1'],
  ['場地 1', '場地 1'],
])('shows court name %s in the schedule summary and rendered capsule', async (name, expected) => {
  const snapshot = twoDivisions();
  snapshot.schedule.courts = [{ id: 'selected', courtNo: 1, name }, { id: 'other', courtNo: 2, name: '北側球場' }];
  snapshot.matches = [
    match({ id: 'day-one', courtNo: 1, scheduledAt: '2026-08-01T01:00:00Z' }),
    match({ id: 'day-two', courtNo: 2, scheduledAt: '2026-08-02T01:00:00Z' }),
  ];
  const pref = { ...DEFAULT_SCHEDULE_FILTER, divisionId: null, courtNo: 1 };
  seed(snapshot, pref);
  await show(snapshot);
  expect(scheduleSummary(snapshot, pref, '2026-08-01')).toBe(`8/1（六） · ${expected}`);
  expect(bar()?.textContent).toBe(`8/1・${expected}`);
});

describe('F22: schedule team search', () => {
  function searchableSchedule() {
    const snapshot = clone();
    snapshot.matches = [
      match({ id: 'first', matchNo: 1 }),
      match({ id: 'second', matchNo: 2, teamAId: 'team-3', teamBId: 'team-4', scheduledAt: '2026-08-01T02:00:00Z', courtNo: 2 }),
    ];
    return snapshot;
  }

  it('searches after the capsule and before the first time, and clears back to the original list', async () => {
    await show(searchableSchedule());
    const input = searchInput();
    const firstTime = q('[data-schedule-section] h2')!;
    expect(input.placeholder).toBe('搜尋隊名或單位');
    expect(bar()!.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(input.compareDocumentPosition(firstTime) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const summary = bar()!.textContent;
    await search('甲隊');
    expect(matchNos()).toEqual(['場次 1']);
    expect(headings()).toEqual(['09:00']);
    expect(bar()!.textContent).toBe(summary);
    await press(byLabel('清除搜尋'));
    expect(input.value).toBe('');
    expect(matchNos()).toEqual(['場次 1', '場次 2']);

    await search('  未知隊  ');
    expect(matchNos()).toEqual([]);
    expect(q('[data-phone-schedule]')!.textContent).toContain('找不到符合「未知隊」的場次。');
  });

  it('shows the 5071 close glyph when the schedule search can be cleared', async () => {
    await show(searchableSchedule());
    expect(byLabel('清除搜尋')).toBeNull();
    await search('甲隊');
    const button = byLabel('清除搜尋');
    const icon = button?.querySelector('svg');
    expect(icon?.getAttribute('width')).toBe('20');
    expect(icon?.querySelector('path')?.getAttribute('d')).toBe(glyphs.close.elements[0].attrs.d);
    await press(button);
    expect(searchInput().value).toBe('');
    expect(byLabel('清除搜尋')).toBeNull();
  });

  it('shows the search as the first row even without filters', async () => {
    const snapshot = searchableSchedule();
    snapshot.stages = snapshot.stages.slice(0, 1);
    snapshot.matches = snapshot.matches.slice(0, 1);
    await show(snapshot);
    expect(q('[data-schedule-controls]')).toBeNull();
    expect(searchInput().parentElement?.nextElementSibling).toBe(q('[data-schedule-section]'));
  });

  it('clears on return to the tab without saving the query to the URL or localStorage', async () => {
    const snapshot = searchableSchedule();
    const path = `/p/${snapshot.tournament.code}`;
    const hrefs = { now: `${path}?view=now`, schedule: `${path}?view=schedule`, bracket: `${path}?view=bracket`, standings: `${path}?view=standings`, info: `${path}?view=info` };
    const board = (view: PublicBoardView) => (
      <PhoneLiveProvider><PhoneBoard snapshot={snapshot} view={view} hrefs={hrefs} /></PhoneLiveProvider>
    );
    window.history.replaceState(null, '', hrefs.schedule);
    await mount(board('schedule'));
    const storageBeforeSearch = Object.entries(localStorage);
    const input = searchInput();
    await search('甲隊');
    expect(matchNos()).toEqual(['場次 1']);
    expect(`${window.location.pathname}${window.location.search}`).toBe(hrefs.schedule);
    expect(Object.entries(localStorage)).toEqual(storageBeforeSearch);
    expect(replace).not.toHaveBeenCalled();
    await choose('1');
    expect(stored(snapshot.tournament.code)).toEqual({ divisionIds: [], linkedD: null, stageId: null, groupNo: null, courtNo: 1, followedOnly: false });
    expect(`${window.location.pathname}${window.location.search}`).toBe(hrefs.schedule);
    await choose('全部場地');
    await done();

    await act(async () => {
      window.history.replaceState(null, '', hrefs.info);
      root!.render(withChrome(board('info')));
    });
    expect(searchInput()).toBeNull();
    await act(async () => {
      window.history.replaceState(null, '', hrefs.schedule);
      root!.render(withChrome(board('schedule')));
    });
    expect(searchInput()).not.toBe(input);
    expect(searchInput().value).toBe('');
    expect(matchNos()).toEqual(['場次 1', '場次 2']);
  });
});

describe('App ScheduleTab.test.tsx scenarios', () => {
  it('G1: falls back to all courts when a selected court disappears', async () => {
    const snapshot = clone();
    snapshot.matches = [match({ id: 'one', courtNo: 1, matchNo: 1 }), match({ id: 'three', courtNo: 3, matchNo: 3 })];
    await show(snapshot);
    await openFilters();
    await choose('3');
    await done();
    expect(matchNos()).toEqual(['場次 3']);
    const next = clone(snapshot);
    next.matches[1] = match({ id: 'two', courtNo: 2, matchNo: 2 });
    await act(async () => { root!.render(withChrome(<ScheduleBody snapshot={next} />)); });
    expect(matchNos()).toEqual(['場次 1', '場次 2']);
    await openFilters();
    expect(selected('全部場地')).toBe(true);
  });

  it('hides stage without a division, single-stage/group/day rows and follow without teams', async () => {
    await show(twoDivisions());
    await openFilters();
    expect(rowLabels()).toEqual(['日期', '場地']);
    expect(chipsOf().some((el) => el.textContent === '只看追蹤')).toBe(false);
  });

  it('hides single-stage and single-day rows for a selected division', async () => {
    const snapshot = withUuidTeams(twoDivisions());
    follow(snapshot, 5);
    await show(snapshot, 'div-2');
    expect(bar()).toBeNull();
    expect(rowLabels()).toEqual([]);
    expect(byLabel('只看追蹤')).not.toBeNull();
  });

  it('omits the summary bar when there are no filter rows', async () => {
    const s = clone();
    s.stages = s.stages.slice(0, 1);
    s.matches = [match({ id: 'one' })];
    await show(s);
    expect(bar()).toBeNull();
  });

  it('omits fixed division/group metadata, shows right-hand results and no match count', async () => {
    const s = twoDivisions();
    s.results.standings = [1, 2].map((groupNo) => ({ ...s.results.standings[0], stageId: 'stage-rr', groupNo, groupLabel: groupNo === 1 ? 'C' : 'D' }));
    s.matches = [
      match({ id: 'done', matchNo: 1, groupNo: 1, status: 'done', scoreA: 13, scoreB: 7 }),
      match({ id: 'playing', matchNo: 2, groupNo: 1, status: 'playing', scheduledAt: '2026-08-01T02:00:00Z', scoreA: 3, scoreB: 2 }),
      match({ id: 'other', groupNo: 2 }),
    ];
    seed(s, { divisionId: 'div-1', stageId: 'stage-rr', groupNo: 1, courtNo: null, followedOnly: false });
    await show(s, 'div-1');
    const text = document.body.textContent!;
    expect(matchNos()).toEqual(['場次 1', '場次 2']);
    expect(q('[class*="meta"]')?.textContent).toBe('場次 1 · 預賽');
    expect(all('[class*="meta"]').map((el) => el.textContent)).toEqual(['場次 1 · 預賽', '場次 2 · 預賽']);
    expect(text).toContain('13 : 7');
    expect(text).toContain('已完賽');
    expect(text).toContain('進行中');
    expect(text).not.toContain('3 : 2');
    expect(text).not.toMatch(/\d+ 場/);
  });

  it('hides the group row for a selected stage with only one group', async () => {
    const s = twoDivisions();
    s.matches = [match({ id: 'one', groupNo: 1 })];
    s.results.standings = [{ ...s.results.standings[0], stageId: 'stage-rr', groupNo: 1, groupLabel: 'A' }];
    seed(s, { divisionId: 'div-1', stageId: 'stage-rr', groupNo: null, courtNo: null, followedOnly: false });
    await show(s, 'div-1');
    await openFilters();
    expect(rowLabels()).toEqual(['階段']);
  });

  it('changes stage to its first day and keeps follow filtering when byes are hidden', async () => {
    const s = twoDivisions();
    s.matches = [
      match({ id: 'one', matchNo: 1, teamAId: 'team-3', teamBId: 'team-4' }),
      match({ id: 'two', matchNo: 2, stageId: 'stage-ko', scheduledAt: '2026-08-02T01:00:00Z' }),
      match({ id: 'bye', stageId: 'stage-ko', bye: true, courtNo: null, scheduledAt: null }),
    ];
    const snapshot = withUuidTeams(s);
    follow(snapshot, 1);
    await show(snapshot, 'div-1');
    await openFilters();
    await choose('決賽');
    expect(rowLabels()).not.toContain('日期');
    await choose('只看追蹤');
    await done();
    expect(matchNos()).toEqual(['場次 2']);
    expect(bar()!.textContent).toBe('決賽');
    expect(headings()).not.toContain('輪空');
    expect(matchNos()).not.toContain('場次 1');
  });
});

describe('sections', () => {
  it('groups playable matches by time and shows one call note per time heading', async () => {
    const s = twoDivisions();
    s.matches = [
      match({ id: 'a', matchNo: 1 }),
      match({ id: 'b', matchNo: 2, courtNo: 2 }),
      match({ id: 'c', matchNo: 3, scheduledAt: '2026-08-01T02:00:00Z', exactTime: false }),
      match({ id: 'bye', matchNo: 4, bye: true, courtNo: null, scheduledAt: null }),
    ];
    await show(s);
    expect(headings()).toEqual(['09:00', '約 10:00']);
    const sections = all('[data-phone-schedule] [data-schedule-section]');
    expect(sections.map((section) => section.querySelector('h2 + span')?.textContent)).toEqual(['以現場叫場為準', '以現場叫場為準']);
    expect(sections.map((section) => section.textContent?.match(/以現場叫場為準/g)?.length)).toEqual([1, 1]);
    expect(sections.map((section) => section.querySelectorAll('[data-first]').length)).toEqual([1, 1]);
    expect(matchNos()).toEqual(['場次 1', '場次 2', '場次 3']);
  });

  it('omits the call note when there is no scheduled time', async () => {
    const s = clone();
    s.matches = [match({ id: 'unscheduled', scheduledAt: null })];
    await show(s);
    expect(headings()).toEqual(['時間待定']);
    expect(q('[data-phone-schedule]')!.textContent).not.toContain('以現場叫場為準');
  });

  it('prints the empty texts', async () => {
    const none = clone();
    none.matches = [];
    none.stages = [];
    await show(none);
    expect(q('[data-phone-schedule]')!.textContent).toBe('賽程尚未公布。');
    const s = withUuidTeams(clone());
    s.stages = s.stages.slice(0, 1);
    s.matches = [match({ id: 'one', teamAId: uuid(1), teamBId: uuid(2) })];
    follow(s, 3);
    seed(s, { divisionId: null, stageId: null, groupNo: null, courtNo: null, followedOnly: true });
    await act(async () => { root!.render(withChrome(<ScheduleBody snapshot={s} />)); });
    expect(bar()).toBeNull();
    expect(byLabel('只看追蹤')!.getAttribute('aria-pressed')).toBe('true');
    expect(q('[data-phone-schedule]')!.textContent).toBe('只看追蹤沒有符合篩選的場次。');
    expect(headings()).toEqual([]);
  });
});

describe('filter panel', () => {
  const twoCourts = () => {
    const s = clone();
    s.matches = [match({ id: 'one', courtNo: 1, matchNo: 1 }), match({ id: 'two', courtNo: 2, matchNo: 2 })];

    return s;
  };

  it('shows the short capsule label and opens a capsule with its title and no grab handle', async () => {
    await show(twoCourts());
    expect(bar()!.textContent).toBe('全部');
    expect(sheet()).toBeNull();
    await openFilters();
    const dialog = sheet()!;
    expect(dialog.getAttribute('aria-label')).toBe('全部');
    expect([...dialog.querySelectorAll('button')].map((el) => el.textContent).slice(0, 1)).toEqual(['全部']);
    expect(dialog.querySelector('[class*="grab"]')).toBeNull();
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('closes with the header, scrim or Esc, and puts the focus back on the bar', async () => {
    await show(twoCourts());
    await openFilters();
    await press(byLabel('收合全部'));
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(bar());
    await openFilters();
    await press(byLabel('關閉篩選'));
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(bar());
    await openFilters();
    await act(async () => { sheet()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    await completeSheetClose();
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(bar());
  });

  it('a click inside the panel does not close it', async () => {
    await show(twoCourts());
    await openFilters();
    await press(q('[role="dialog"] [class*="meta"]'));
    expect(sheet()).not.toBeNull();
  });

  it('lists the rows in the App order and shows the court row only with more than one court', async () => {
    const s = withUuidTeams(twoDivisions());
    s.matches = [
      match({ id: 'one', matchNo: 1, groupNo: 1, courtNo: 1, teamAId: uuid(1), teamBId: uuid(2) }),
      match({ id: 'two', matchNo: 2, groupNo: 2, courtNo: 2, teamAId: uuid(3), teamBId: uuid(4) }),
      match({ id: 'three', matchNo: 3, stageId: 'stage-ko', scheduledAt: '2026-08-02T01:00:00Z' }),
    ];
    s.results.standings = [1, 2].map((groupNo) => ({ ...s.results.standings[0], stageId: 'stage-rr', groupNo, groupLabel: groupNo === 1 ? 'C' : 'D' }));
    follow(s, 1);
    seed(s, { divisionId: 'div-1', stageId: 'stage-rr', groupNo: null, courtNo: null, followedOnly: false });
    await show(s, 'div-1');
    await openFilters();
    expect(rowLabels()).toEqual(['階段', '小組', '場地']);
    expect(all('[role="dialog"] [class*="chips"]').map((el) => [...el.querySelectorAll('button')].map((b) => b.textContent))).toEqual([
      ['全部', '預賽', '決賽'],
      ['全部小組', 'C 組', 'D 組'],
      ['全部場地', '1', '2'],
    ]);
    expect(all('[role="dialog"] [aria-label="階段"] > *').map((el) => el.textContent)).toEqual(['全部', '預賽', '›', '決賽']);

    const single = withUuidTeams(twoDivisions());
    single.matches = [match({ id: 'one', courtNo: 1 }), match({ id: 'two', courtNo: 1 }), match({ id: 'three', courtNo: 1, scheduledAt: '2026-08-02T01:00:00Z' })];
    await unmount();
    await show(withCode(single, 'one-court'), null);
    await openFilters();
    expect(rowLabels()).toEqual(['日期']);
  });

  it('shows the date row with 日期待定 when a match has no day', async () => {
    const s = clone();
    s.matches = [match({ id: 'one', matchNo: 1 }), match({ id: 'tbd', matchNo: 2, scheduledAt: null })];
    await show(s);
    await openFilters();
    expect(all('[role="dialog"] [aria-label="日期"] button').map((el) => el.textContent)).toEqual(['8/1（六）', '日期待定']);
    await choose('日期待定');
    expect(bar()!.textContent).toBe('日期待定・全部');
    expect(matchNos()).toEqual(['場次 2']);
  });

  it('changing the stage clears the group and a chosen group stays selected', async () => {
    const s = twoDivisions();
    s.results.standings = [1, 2].map((groupNo) => ({ ...s.results.standings[0], stageId: 'stage-rr', groupNo, groupLabel: groupNo === 1 ? 'C' : 'D' }));
    s.matches = [
      match({ id: 'one', matchNo: 1, groupNo: 1 }),
      match({ id: 'two', matchNo: 2, groupNo: 2 }),
      match({ id: 'three', matchNo: 3, stageId: 'stage-ko' }),
    ];
    await show(s, 'div-1');
    await openFilters();
    await choose('預賽');
    await choose('D 組');
    await openFilters();
    expect(selected('D 組')).toBe(true);
    await done();
    expect(bar()!.textContent).toBe('預賽・D 組');
    await choose('決賽');
    expect(stored(s.tournament.code)).toMatchObject({ stageId: 'stage-ko', groupNo: null });
    await choose('全部');
    expect(stored(s.tournament.code)).toMatchObject({ stageId: null });
  });

  it('draws no 只看追蹤 row without a followed team', async () => {
    const s = twoDivisions();
    await show(s, 'div-2');
    expect(bar()).toBeNull();
  });
});

describe('remembering the filter (useSchedulePreference.test.tsx scenarios)', () => {
  const pref = { divisionId: 'div-1', stageId: 'stage-rr', groupNo: null, courtNo: 1, followedOnly: true };
  const base = () => {
    const s = withUuidTeams(twoDivisions());
    s.matches = [
      match({ id: 'one', matchNo: 1, courtNo: 1, teamAId: uuid(1), teamBId: uuid(2) }),
      match({ id: 'two', matchNo: 2, courtNo: 2, teamAId: uuid(3), teamBId: uuid(4) }),
      match({ id: 'three', matchNo: 3, stageId: 'stage-ko', scheduledAt: '2026-08-02T01:00:00Z' }),
    ];
    follow(s, 1);

    return s;
  };

  it('restores the saved filter without restoring a stored date', async () => {
    const s = base();
    seed(s, { ...pref, day: '2026-08-02' });
    await show(s, 'div-1');
    expect(bar()!.textContent).toBe('預賽・中央球場');
    expect(matchNos()).toEqual(['場次 1']);
  });

  it('saves edits in the App key format and reloads them after a remount (page refresh)', async () => {
    const s = base();
    await show(s, 'div-1');
    expect(stored(s.tournament.code)).toMatchObject({ divisionIds: ['div-1'], linkedD: '1' });
    await openFilters();
    await choose('2');
    await choose('只看追蹤');
    expect(stored(s.tournament.code)).toEqual({ divisionIds: ['div-1'], linkedD: '1', stageId: null, groupNo: null, courtNo: 2, followedOnly: true });
    expect(scheduleFilterKey(s.tournament.code)).toBe(`participant.scheduleFilter.v2:${s.tournament.code}`);
    await unmount();
    await show(s, 'div-1');
    expect(bar()!.textContent).toBe('8/1・場地 2');
    await openFilters();
    expect(selected('2')).toBe(true);
    expect(byLabel('只看追蹤')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('does not remember the day', async () => {
    const s = base();
    await show(s, 'div-1');
    await openFilters();
    await choose('8/2（日）');
    expect(bar()!.textContent).toBe('8/2・全部');
    expect(matchNos()).toEqual(['場次 3']);
    expect(JSON.stringify(stored(s.tournament.code) ?? {})).not.toContain('2026-08');
    await unmount();
    window.history.replaceState(null, '', '/');
    await show(s, 'div-1');
    expect(bar()!.textContent).toBe('8/1・全部');
  });

  it('keeps 只看追蹤 and a still-valid court when the division changes, like the App', async () => {
    const s = base();
    s.matches.push(match({ id: 'w', matchNo: 8, stageId: 'stage-w', courtNo: 2, scheduledAt: '2026-08-02T01:00:00Z' }));
    seed(s, pref);
    await show(s, 'div-2');
    expect(byLabel('只看追蹤')!.getAttribute('aria-pressed')).toBe('true');
    expect(stored(s.tournament.code)).toEqual({ divisionIds: ['div-2'], linkedD: '2', stageId: null, groupNo: null, courtNo: null, followedOnly: true });
    await unmount();
    seed(s, { ...pref, courtNo: 2 });
    await show(s, 'div-2');
    expect(stored(s.tournament.code)).toEqual({ divisionIds: ['div-2'], linkedD: '2', stageId: null, groupNo: null, courtNo: 2, followedOnly: true });
    await unmount();
    seed(s, pref);
    await show(s, null);
    expect(matchNos()).toEqual(['場次 1']);
  });

  it('clears a saved court that no longer exists, on screen and in storage', async () => {
    const s = base();
    seed(s, { ...pref, courtNo: 9, followedOnly: false });
    await show(s, 'div-1');
    expect(bar()!.textContent).toBe('預賽');
    expect(matchNos()).toEqual(['場次 1', '場次 2']);
    expect(stored(s.tournament.code)).toMatchObject({ courtNo: null });
  });

  it('ignores a stored filter that is not valid JSON or has the wrong shape', async () => {
    const s = base();
    localStorage.setItem(scheduleFilterKey(s.tournament.code), '{oops');
    await show(s, 'div-1');
    expect(matchNos()).toEqual(['場次 1', '場次 2']);
    await unmount();
    localStorage.setItem(scheduleFilterKey(s.tournament.code), JSON.stringify({ courtNo: 'x', stageId: 3, followedOnly: 'yes' }));
    await show(s, 'div-1');
    expect(matchNos()).toEqual(['場次 1', '場次 2']);
  });

  it('forces 只看追蹤 off when no team is followed, and keeps the saved choice for later', async () => {
    const s = base();
    localStorage.removeItem(FOLLOWS_STORAGE_KEY);
    seed(s, { ...pref, courtNo: null });
    await show(s, 'div-1');
    expect(matchNos()).toEqual(['場次 1', '場次 2']);
    await openFilters();
    expect(chipsOf().some((el) => el.textContent === '只看追蹤')).toBe(false);
    expect(selected('全部場地')).toBe(true);
  });

  it('server render and the first client render use the default filter', async () => {
    const { renderToString } = await import('react-dom/server');
    const s = base();
    seed(s, pref);
    const html = renderToString(withChrome(<ScheduleBody snapshot={s} divisionId="div-1" />));
    expect(html).toContain('8/1・全部');
    expect(html).not.toContain('只看追蹤');
  });

  it('uses the default filter without an error when reading storage throws', async () => {
    const s = withCode(base(), 'read-throws');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    await show(s, 'div-1');
    expect(matchNos()).toEqual(['場次 1', '場次 2']);
    await openFilters();
    await choose('2');
    await done();
    expect(matchNos()).toEqual(['場次 1', '場次 2']);
    expect(errors).not.toHaveBeenCalled();
  });

  it('keeps working for this visit without an error when writing storage throws', async () => {
    const s = withCode(base(), 'write-throws');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    await show(s, 'div-1');
    await openFilters();
    await choose('2');
    await done();
    expect(matchNos()).toEqual(['場次 2']);
    expect(bar()!.textContent).toBe('8/1・場地 2');
    expect(errors).not.toHaveBeenCalled();
  });
});

describe('the phone board', () => {
  const CODE = '2026-open-k3m9px';
  const HREFS: Record<PublicBoardView, string> = {
    now: `/p/${CODE}`, schedule: `/p/${CODE}?view=schedule`, bracket: `/p/${CODE}?view=bracket`,
    standings: `/p/${CODE}?view=standings`, info: `/p/${CODE}?view=info`,
  };
  const board = (snapshot: PublicTournamentV1, view: PublicBoardView, divisionId: string | null = null) =>
    <PhoneLiveProvider><PhoneBoard snapshot={snapshot} view={view} hrefs={HREFS} divisionId={divisionId} /></PhoneLiveProvider>;
  const snapshot = () => toPublicTournamentV1({ ...fixtureBoard(), readAt: nowIso() });

  it('draws the schedule body on the schedule tab only, with the division from the URL', async () => {
    await mount(board(snapshot(), 'schedule'));
    expect(q('[data-phone-schedule]')).not.toBeNull();
    expect(q('[data-phone-now]')).toBeNull();
    await act(async () => { root!.render(board(snapshot(), 'now')); });
    expect(q('[data-phone-schedule]')).toBeNull();
    expect(q('[data-phone-now]')).not.toBeNull();
    await act(async () => { root!.render(board(snapshot(), 'bracket')); });
    expect(q('[data-phone-schedule]')).toBeNull();
  });

  it('passes the URL division to the schedule', async () => {
    const s = twoDivisions();
    s.matches = [match({ id: 'one', matchNo: 1 }), match({ id: 'w', matchNo: 8, stageId: 'stage-w', courtNo: 2, scheduledAt: '2026-08-02T01:00:00Z' })];
    await mount(board(s, 'schedule', 'div-2'));
    expect(matchNos()).toEqual(['場次 8']);
  });

  it('starts no timer', async () => {
    const interval = vi.spyOn(globalThis, 'setInterval');
    const s = twoDivisions();
    s.matches = [match({ id: 'one', courtNo: 1 }), match({ id: 'two', courtNo: 2 })];
    await mount(board(s, 'schedule'));
    await openFilters();
    await choose('2');
    await done();
    expect(interval).not.toHaveBeenCalled();
  });
});

describe('hiding the old schedule content on phones', () => {
  const css = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/phone.module.css'), 'utf8');
  const phoneQuery = css.indexOf('@media screen');

  it('hides the old panel only when the phone body exists, inside the screen media query', () => {
    const rule = css.indexOf(".on:has([data-phone-schedule]) [id='public-panel-schedule'] { display: none; }");
    expect(phoneQuery).toBeGreaterThan(-1);
    expect(rule).toBeGreaterThan(phoneQuery);
  });

  it('hides the whole old filter row, division menu included, only when the phone body exists', () => {
    const rule = css.indexOf(".on:has([data-phone-schedule]) [aria-label='賽程篩選'] { display: none; }");
    expect(rule).toBeGreaterThan(phoneQuery);
    expect(css).not.toContain("select[aria-label='組別']");
  });

  it('shows the body at every screen width', () => {
    const cssText = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/schedule/schedule.module.css'), 'utf8');
    expect(cssText.indexOf('.body { display: none; }')).toBeLessThan(cssText.indexOf('@media screen'));
    expect(cssText).toMatch(/@media screen \{\s*\.body \{ display: block;/);
  });
});

describe('division chips (App ChipRow)', () => {
  const CODE = '2026-open-k3m9px';
  const HREFS = {
    now: `/p/${CODE}`, schedule: `/p/${CODE}?view=schedule`, bracket: `/p/${CODE}?view=bracket`,
    standings: `/p/${CODE}?view=standings`, info: `/p/${CODE}?view=info`,
  } satisfies Record<PublicBoardView, string>;
  const DIVISION_HREFS = {
    all: `/p/${CODE}?view=schedule`,
    divisions: { 'div-1': `/p/${CODE}?view=schedule&d=1`, 'div-2': `/p/${CODE}?view=schedule&d=2` },
  };
  const board = (snapshot: PublicTournamentV1, view: PublicBoardView, divisionId: string | null = null) =>
    <PhoneLiveProvider><PhoneBoard snapshot={snapshot} view={view} hrefs={HREFS} divisionId={divisionId} divisionHrefs={DIVISION_HREFS} /></PhoneLiveProvider>;
  const chips = () => all('[role="group"][aria-label="組別"] a');
  const oldMenu = () => q('select[aria-label="組別"]');

  it('lists 全部組別 and the divisions in order as checkboxes with schedule links', async () => {
    await mount(board(twoDivisions(), 'schedule'));
    expect(chips().map((el) => el.textContent)).toEqual(['全部組別', ...twoDivisions().schedule.divisions.sort((a, b) => a.divisionOrder - b.divisionOrder).map((d) => d.name)]);
    expect(chips().map((el) => el.getAttribute('href'))).toEqual([
      '?view=schedule&sd=all', '?view=schedule&d=1', '?view=schedule&d=2',
    ]);
    expect(oldMenu()).toBeNull();
  });

  it('marks 全部組別 when the URL has no division, and the URL division otherwise', async () => {
    await mount(board(twoDivisions(), 'schedule'));
    expect(chips().map((el) => el.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    window.history.replaceState(null, '', '/?d=2');
    await act(async () => { root!.render(board(twoDivisions(), 'schedule', 'div-1')); });
    expect(chips().map((el) => el.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true']);
    window.history.replaceState(null, '', '/?sd=all');
    await act(async () => { root!.render(board(twoDivisions(), 'schedule', 'gone')); });
    expect(chips().map((el) => el.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
  });

  it('draws nothing with a single division, and only on the schedule tab', async () => {
    await mount(board(clone(), 'schedule'));
    expect(chips()).toEqual([]);
    expect(q('[role="group"][aria-label="組別"]')).toBeNull();
    await act(async () => { root!.render(board(twoDivisions(), 'now')); });
    expect(q('[role="group"][aria-label="組別"]')).toBeNull();
    await act(async () => { root!.render(board(twoDivisions(), 'bracket')); });
    expect(q('[role="group"][aria-label="組別"]')).toBeNull();
    await act(async () => { root!.render(board(twoDivisions(), 'info')); });
    expect(q('[role="group"][aria-label="組別"]')).toBeNull();
  });

  it('keeps the day from the address bar on the chip links and the tab bar', async () => {
    window.history.replaceState(null, '', `/p/${CODE}?view=schedule&day=2`);
    const snapshot = twoDivisions();
    snapshot.matches.push(match({ id: 'day2-open', scheduledAt: '2026-08-02T01:00:00Z' }));
    await mount(board(snapshot, 'schedule'));
    expect(chips().map((el) => el.getAttribute('href'))).toEqual([
      '?view=schedule&day=2&sd=all', '?view=schedule&day=2&d=1', '?view=schedule&day=2&d=2',
    ]);
    expect(all('[role="tab"]').map((el) => el.getAttribute('href'))[0]).toBe(`/p/${CODE}?day=2`);
  });

  it('puts the chips before the filter bar, and the chip row has no wrap or select', async () => {
    const s = twoDivisions();
    s.matches = [match({ id: 'one', courtNo: 1 }), match({ id: 'two', courtNo: 2 })];
    await mount(board(s, 'schedule'));
    const body = q('[data-phone-schedule]')!;
    expect(body.firstElementChild!.getAttribute('aria-label')).toBe('組別');
  });

  function threeDivisions() {
    const snapshot = twoDivisions();
    snapshot.schedule.divisions.push({ ...snapshot.schedule.divisions[0], id: 'div-3', name: '青年組', divisionOrder: 3 });
    snapshot.stages.push({ ...snapshot.stages[0], id: 'stage-u', divisionId: 'div-3', name: '青年循環' });
    snapshot.matches.push(
      match({ id: 'u1', stageId: 'stage-u', matchNo: 9 }),
      match({ id: 'u2', stageId: 'stage-u', matchNo: 10, scheduledAt: '2026-08-02T01:00:00Z' }),
      match({ id: 'open2', matchNo: 11, scheduledAt: '2026-08-02T01:00:00Z' }),
    );
    return snapshot;
  }

  const checked = () => chips().filter(el => el.getAttribute('aria-checked') === 'true').map(el => el.textContent);
  const division = (name: string) => chips().find(el => el.textContent === name)!;
  async function navigate(snapshot: PublicTournamentV1, href: string) {
    window.history.pushState(null, '', href);
    const params = new URLSearchParams(window.location.search);
    const selection = parsePublicBoardSelection(Object.fromEntries(params), snapshot.schedule);
    const node = board(snapshot, selection.view, selection.divisionId);
    if (root !== null) await act(async () => { root!.render(withChrome(node)); });
    else await mount(node);
  }

  it('uses explicit sd, then persists the single-division click before navigating away from sd', async () => {
    const s = threeDivisions();
    await navigate(s, `/p/${CODE}?view=schedule&d=2&sd=3,1&day=2&info=roster`);
    expect(checked()).toEqual(['公開組', '青年組']);
    expect(bar()?.textContent).toBe('8/2・已選 2 組別');
    await openFilters();
    expect(byLabel('階段')).toBeNull();
    expect(byLabel('小組')).toBeNull();
    await done();
    const third = division('青年組');
    const href = new URL((third as HTMLAnchorElement).href);
    expect(Object.fromEntries(href.searchParams)).toEqual({ view: 'schedule', d: '1', day: '2', info: 'roster' });
    await press(third);
    expect(stored(s.tournament.code)).toMatchObject({ divisionIds: ['div-1'], linkedD: '1' });
    await navigate(s, href.search);
    expect(checked()).toEqual(['公開組']);
    await unmount();
    await navigate(s, href.search);
    expect(checked()).toEqual(['公開組']);
    await navigate(s, '?view=schedule&d=2&sd=3,1&day=2');
    expect(checked()).toEqual(['公開組', '青年組']);
  });

  it('adopts valid sd entries and treats sd=all or no valid entries as all', async () => {
    const s = threeDivisions();
    await navigate(s, `/p/${CODE}?view=schedule&d=2&sd=3,0,01,99,3,1`);
    expect(checked()).toEqual(['公開組', '青年組']);
    await navigate(s, '?view=schedule&d=2&sd=0,01,99,div-1');
    expect(checked()).toEqual(['全部組別']);
    await navigate(s, '?view=schedule&d=2&sd=1,3');
    expect(checked()).toEqual(['公開組', '青年組']);
    await navigate(s, '?view=schedule&d=2&sd=all');
    expect(checked()).toEqual(['全部組別']);
    await navigate(s, '?view=schedule&d=2');
    expect(checked()).toEqual(['全部組別']);
  });

  it('remembers multiple divisions across new d and follows a new d when single', async () => {
    const s = threeDivisions();
    await navigate(s, `/p/${CODE}?view=schedule&d=1&sd=1,3`);
    const multi = stored(s.tournament.code);
    await unmount();
    await navigate(s, '?view=schedule&d=2');
    expect(checked()).toEqual(['公開組', '青年組']);
    expect(stored(s.tournament.code)).toEqual({ ...multi, linkedD: '2' });
    const third = division('青年組') as HTMLAnchorElement;
    const single = third.search;
    await press(third);
    await navigate(s, single);
    await unmount();
    await navigate(s, '?view=schedule&d=2');
    expect(checked()).toEqual(['女子組']);
    expect(stored(s.tournament.code)).toMatchObject({ divisionIds: ['div-2'], linkedD: '2' });
  });

  it('uses replace to link a restored local single division into the URL', async () => {
    const s = threeDivisions();
    const v1 = JSON.stringify({ divisionId: 'div-2', followedOnly: true });
    localStorage.setItem(legacyScheduleFilterKey(s.tournament.code), v1);
    await navigate(s, `/p/${CODE}?view=schedule`);
    expect(checked()).toEqual(['女子組']);
    expect(replace).toHaveBeenCalledExactlyOnceWith(`/p/${CODE}?view=schedule&d=2`, { scroll: false });
    expect(stored(s.tournament.code)).toMatchObject({ divisionIds: ['div-2'], followedOnly: true, linkedD: '2' });
    expect(localStorage.getItem(legacyScheduleFilterKey(s.tournament.code))).toBe(v1);
  });
});

describe('the match day lives in the address bar (?day=)', () => {
  const search = () => new URLSearchParams(window.location.search);
  const multiDay = () => {
    const s = twoDivisions();
    s.matches = [
      match({ id: 'a', matchNo: 1 }),
      match({ id: 'b', matchNo: 2, scheduledAt: '2026-08-02T01:00:00Z' }),
    ];

    return s;
  };

  it('reads a valid ?day= when the page opens', async () => {
    window.history.replaceState(null, '', '/?day=2');
    await show(multiDay());
    expect(bar()!.textContent).toContain('8/2');
    expect(matchNos()).toEqual(['場次 2']);
  });

  it('uses the default day for a day the schedule does not have', async () => {
    for (const bad of ['9', '0', 'abc', '2.5', '-1', '']) {
      window.history.replaceState(null, '', `/?day=${bad}`);
      await show(multiDay());
      expect(bar()!.textContent).toContain('8/1');
      await unmount();
    }
  });

  it('writes the chosen day to the address bar (replace, first day too) and keeps other parameters', async () => {
    window.history.replaceState(null, '', '/p/x?view=schedule&d=1#top');
    const length = window.history.length;
    await show(multiDay());
    await openFilters();
    await choose('8/2（日）');
    expect(search().get('day')).toBe('2');
    expect(search().get('view')).toBe('schedule');
    expect(search().get('d')).toBe('1');
    expect(window.location.hash).toBe('#top');
    await choose('8/1（六）');
    expect(search().get('day')).toBe('1');
    expect(window.history.length).toBe(length);
  });

  it('writes the stage first day when the stage changes', async () => {
    const s = twoDivisions();
    s.matches = [match({ id: 'one', matchNo: 1 }), match({ id: 'two', matchNo: 2, stageId: 'stage-ko', scheduledAt: '2026-08-02T01:00:00Z' })];
    await show(s, 'div-1');
    await openFilters();
    await choose('決賽');
    expect(search().get('day')).toBe('2');
    expect(bar()!.textContent).toBe('決賽');
  });

  it('shows the day again after leaving the schedule tab and coming back', async () => {
    const board = (view: PublicBoardView) => (
      <PhoneLiveProvider><PhoneBoard snapshot={multiDay()} view={view} hrefs={{ now: '/x', schedule: '/x?view=schedule', bracket: '/x', standings: '/x', info: '/x' }} /></PhoneLiveProvider>
    );
    await mount(board('schedule'));
    await openFilters();
    await choose('8/2（日）');
    await done();
    await act(async () => { root!.render(board('now')); });
    expect(q('[data-phone-schedule]')).toBeNull();
    await act(async () => { root!.render(board('schedule')); });
    expect(bar()!.textContent).toContain('8/2');
  });

  it('writes ?day=tbd for 日期待定 and reads it back like the App keeps it', async () => {
    const s = clone();
    s.matches = [match({ id: 'one', matchNo: 1 }), match({ id: 'tbd', matchNo: 2, scheduledAt: null })];
    window.history.replaceState(null, '', '/?day=1');
    await show(s);
    await openFilters();
    await choose('日期待定');
    expect(search().get('day')).toBe('tbd');
    expect(matchNos()).toEqual(['場次 2']);
    await unmount();
    await show(s);
    expect(bar()!.textContent).toBe('日期待定・全部');
    expect(matchNos()).toEqual(['場次 2']);
  });

  it('never writes the day to localStorage', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    await show(multiDay());
    await openFilters();
    await choose('8/2（日）');
    expect(search().get('day')).toBe('2');
    for (const [, value] of setItem.mock.calls) expect(value).not.toContain('2026-08');
    expect(JSON.stringify({ ...localStorage })).not.toContain('2026-08-02');
  });

  it('starts no timer when the day changes', async () => {
    const interval = vi.spyOn(globalThis, 'setInterval');
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    await show(multiDay());
    const before = timeout.mock.calls.length;
    await openFilters();
    await choose('8/2（日）');
    expect(interval).not.toHaveBeenCalled();
    expect(timeout.mock.calls.length).toBe(before);
  });
});

it('opens both schedule team sheets, persists following, and leaves metadata and pending sides inert', async () => {
  const s = withUuidTeams(clone());
  const base = { teamAId: uuid(1), teamBId: uuid(2) };
  s.matches = [match({ id: 'one', matchNo: 7, ...base }), match({ id: 'pending', ...base, teamAId: null, slotALabel: '預賽第 1 名' }), match({ id: 'bye', ...base, bye: true, teamBId: null })];
  await show(s);
  expect(all('button[aria-label^="查看 "]')).toHaveLength(3);
  for (const button of all('button[aria-label^="查看 "]')) {
    expect(button.className).toContain('teamButton');
    expect(button.firstElementChild?.className).toContain('teamName');
    expect(button.firstElementChild?.textContent).toBe(button.textContent);
  }
  await press(q('[class*="meta"]'));
  expect(sheet()).toBeNull();
  for (const [name, title] of [['甲隊', '1. 甲隊'], ['乙隊', '2. 乙隊']]) {
    await press(byLabel(`查看 ${name} 隊伍資料`));
    expect(sheet()?.textContent).toContain(title);
    await done();
    expect(sheet()).toBeNull();
  }
  await press(byLabel('查看 甲隊 隊伍資料'));
  await press(byLabel('追蹤 甲隊'));
  expect(byLabel('取消追蹤 甲隊')?.getAttribute('aria-pressed')).toBe('true');
  await done();
  expect(q('[data-followed]')).not.toBeNull();
});

it('shows a sole stage, orders division · stage · group, and keeps the stage while hiding fixed division/group metadata', async () => {
  const s = twoDivisions();
  s.matches = [match({ id: 'one', matchNo: 7, groupNo: 1 }), match({ id: 'two', matchNo: 8, groupNo: 2 })];
  s.results.standings = [1, 2].map((groupNo) => ({ ...s.results.standings[0], groupNo, groupLabel: groupNo === 1 ? 'A' : 'B' }));
  await show(s);
  expect(q('[class*="meta"]')?.textContent).toBe('場次 7 · 公開組 · 預賽 · A 組');
  await unmount();
  seed(s, { divisionId: 'div-1', stageId: 'stage-rr', groupNo: null, courtNo: null, followedOnly: false });
  await show(s, 'div-1');
  expect(q('[class*="meta"]')?.textContent).toBe('場次 7 · 預賽 · A 組');
  await openFilters();
  await choose('A 組');
  await done();
  expect(q('[class*="meta"]')?.textContent).toBe('場次 7 · 預賽');
  await unmount();
  localStorage.clear();
  s.stages = s.stages.filter((stage) => stage.id === 'stage-rr');
  await show(s, 'div-1');
  expect(q('[class*="meta"]')?.textContent).toBe('場次 7 · 預賽 · A 組');
});


describe('wide schedule (W2)', () => {
  function viewport(initial: number) {
    let pixels = initial;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() { return pixels >= (query.includes('64rem') ? 1024 : 640); },
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    }));
    return async (next: number) => act(async () => { pixels = next; listeners.forEach((listener) => listener()); });
  }
  afterEach(() => vi.unstubAllGlobals());

  it.each([390, 834])('shows known teams, raw source labels and the pending fallback at %ipx', async (width) => {
    viewport(width);
    const longSource = '最佳第三名（第 1 順位）';
    const s = clone();
    s.matches = [
      match({ id: 'known', slotALabel: 'A 組冠軍' }),
      match({ id: 'sources', teamAId: null, teamBId: null, slotALabel: longSource, slotBLabel: '場次 12 勝隊' }),
      match({ id: 'unsourced', teamAId: null }),
    ];
    await show(s);
    const row = (id: string) => q(`[${width === 390 ? 'data-match-id' : 'data-wide-match'}="${id}"]`)!;
    expect(row('known').querySelector('button[aria-label="查看 甲隊 隊伍資料"]')?.textContent).toBe('甲隊');
    expect(row('known').textContent).not.toContain('A 組冠軍');
    const plainSide = (id: string, label: string) => [...row(id).querySelectorAll('span')].find((span) => span.textContent === label);
    expect(plainSide('sources', longSource)).toBeDefined();
    expect(plainSide('sources', '#12勝隊')).toBeDefined();
    expect(plainSide('sources', '待定')).toBeUndefined();
    expect(plainSide('unsourced', '待定')).toBeDefined();
    expect(row('sources').querySelector('button')).toBeNull();
  });

  function printFixture() {
    const board = fixtureBoard();
    const divisions = board.schedule!.divisions;
    const props = {
      stages: board.stages.filter((stage) => stage.divisionId === 'div-1'),
      matches: board.matches.filter((match) => match.stageId !== 'stage-orphan'),
      teams: board.teams, divisions, selectedDivisionId: 'div-1', selectedDayDate: '2026-08-01',
      courtCount: 2, eventDate: '2026-08-01', now: dateOf(board.readAt),
    };
    return { snapshot: toPublicTournamentV1(board), props };
  }

  it('replaces inline filters with follow-only and a capsule whose four rows stay open after selection', async () => {
    viewport(834);
    const s = withUuidTeams(twoDivisions());
    s.matches[0].groupNo = 1;
    s.matches.push(match({ id: 'g2', groupNo: 2, courtNo: 2 }), match({ id: 'next-day', groupNo: 1, scheduledAt: '2026-08-02T01:00:00Z' }));
    s.results.standings = [1, 2].map((groupNo) => ({ ...s.results.standings[0], stageId: 'stage-rr', groupNo, groupLabel: groupNo === 1 ? 'A' : 'B' }));
    follow(s, 1);
    seed(s, { divisionId: 'div-1', stageId: 'stage-rr' });
    await show(s, 'div-1');
    expect(bar()).not.toBeNull();
    expect(sheet()).toBeNull();
    expect(byLabel('賽程篩選條件')).toBeNull();
    expect(all('[data-schedule-controls] button').map((el) => el.textContent)).toEqual(['只看追蹤', '8/1・預賽']);
    await openFilters();
    expect(all('[role="dialog"] [role="group"]').map((el) => el.getAttribute('aria-label'))).toEqual(['日期', '階段', '小組', '場地']);
    expect(Number.parseFloat(sheet()!.style.width)).toBe(520);
    expect(sheet()!.style.transformOrigin).toBe('top right');
    await choose('B 組');
    expect(sheet()).not.toBeNull();
    expect(all('[data-wide-match]').map((row) => row.dataset.wideMatch)).toEqual(['g2']);
    const css = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/schedule/schedule.module.css'), 'utf8');
    expect(css).toContain('.mobileSchedule[data-wide]');
  });

  it('orders each wide row as match, court, context, A, score, B, status, and opens team details', async () => {
    viewport(640);
    const s = clone();
    s.matches = [match({ id: 'done', matchNo: 7, courtNo: 2, status: 'done', scoreA: 13, scoreB: 7 })];
    await show(s);
    const row = q('[data-wide-match]')!;
    expect([...row.children].map((cell) => cell.textContent)).toEqual(['場次 7', '場地 2', expect.any(String), '甲隊', '13 : 7', '乙隊', '已完賽']);
    expect(row.children[3].getAttribute('data-state')).toBe('winner');
    await press(row.children[3]);
    expect(sheet()?.textContent).toContain('甲隊');
  });

  it.each([390, 639, 640, 834, 1023])('%ipx has no wall-chart switch; compact keeps its original sheet', async (pixels) => {
    viewport(pixels);
    await show(twoDivisions(), 'div-1');
    expect(byLabel('賽程檢視方式')).toBeNull();
    if (pixels < 640) {
      expect(q('[data-wide-match]')).toBeNull();
      await openFilters();
      expect(sheet()).not.toBeNull();
      expect(rowLabels()).toContain('階段');
    } else {
      expect(bar()).not.toBeNull();
      expect(q('[data-wide-match]')).not.toBeNull();
    }
  });

  it('preserves exact print grid data while the screen stays a list at 64rem', async () => {
    viewport(1024);
    const { snapshot, props } = printFixture();
    const { grid, gridRows } = buildPublicScheduleData(props);
    const old = PublicSchedule(props);
    const oldView = old.props.children[0];
    expect(oldView.props.grid).toEqual({ courts: [...grid.courts], rows: gridRows });
    await mount(<ScheduleBody snapshot={snapshot} divisionId="div-1" />);
    expect(q('.schedule-grid')).toBeNull();
    expect(byLabel('賽程檢視方式')).toBeNull();
    expect(q('[data-wide-match]')).not.toBeNull();
  });

  it('remounts the capsule on a width transition and preserves filters between wide orientations', async () => {
    const resize = viewport(390);
    const { snapshot } = printFixture();
    await mount(<ScheduleBody snapshot={snapshot} divisionId="div-1" />);
    await openFilters();
    await resize(1194);
    expect(sheet()).toBeNull();
    await openFilters();
    await choose('2');
    expect(sheet()).not.toBeNull();
    await resize(834);
    expect(q('.schedule-grid')).toBeNull();
    expect(q('[data-wide-match]')).not.toBeNull();
    expect(sheet()).not.toBeNull();
    expect(selected('2')).toBe(true);
    await resize(1873);
    expect(q('.schedule-grid')).toBeNull();
    expect(selected('2')).toBe(true);
  });

  it('only-followed filters wide match rows and date choices update the list immediately', async () => {
    viewport(1873);
    const snapshot = withUuidTeams(twoDivisions());
    snapshot.matches = [match({ id: 'one', teamAId: uuid(1), teamBId: uuid(2) }), match({ id: 'other', teamAId: uuid(3), teamBId: uuid(4) }), match({ id: 'next', teamAId: uuid(1), teamBId: uuid(2), scheduledAt: '2026-08-02T01:00:00Z' })];
    follow(snapshot, 1);
    await mount(<ScheduleBody snapshot={snapshot} divisionId="div-1" />);
    expect(all('[data-wide-match]')).toHaveLength(2);
    await press(byLabel('只看追蹤'));
    expect(byLabel('只看追蹤')!.getAttribute('aria-pressed')).toBe('true');
    expect(all('[data-wide-match]').map((row) => row.dataset.wideMatch)).toEqual(['one']);
    await choose('8/2（日）');
    expect(sheet()).not.toBeNull();
    expect(all('[data-wide-match]').map((row) => row.dataset.wideMatch)).toEqual(['next']);
  });
});


describe('App 1.17 schedule parity', () => {
  it('offers four double-elimination groups without standings and persists a null sole stage', async () => {
    const s = clone();
    s.stages = [{ ...s.stages[0], id: 'stage-rr', format: 'group_double_elim' }];
    s.results.standings = [];
    s.matches = [1, 2, 3, 4].map((groupNo) => match({ id: `g${groupNo}`, matchNo: groupNo, groupNo, label: `${String.fromCharCode(64 + groupNo)} 組 第 1 輪` }));
    await show(s);
    await openFilters();
    expect(chipsOf().map((el) => el.textContent)).toEqual(expect.arrayContaining(['A 組', 'B 組', 'C 組', 'D 組']));
    expect(sheet()!.textContent).not.toContain('組 組');
    expect(rowLabels()).not.toContain('階段');
    await choose('A 組');
    expect(stored(s.tournament.code)).toMatchObject({ stageId: null, groupNo: 1 });
    await done();
    expect(bar()!.textContent).toBe('A 組');
    expect(matchNos()).toEqual(['場次 1']);
  });

  it('offers stages for a sole division with two stages', async () => {
    await show(clone());
    await openFilters();
    expect(rowLabels()).toContain('階段');
    await choose('預賽');
    expect(selected('預賽')).toBe(true);
  });

  it('hides stage and group choices for all divisions', async () => {
    const s = twoDivisions();
    s.matches = [1, 2].map((groupNo) => match({ id: `g${groupNo}`, groupNo }));
    s.matches.push(match({ id: 'court2', courtNo: 2 }));
    await show(s);
    await openFilters();
    expect(rowLabels()).not.toContain('階段');
    expect(rowLabels()).not.toContain('小組');
  });
});
