// @vitest-environment jsdom
import { completeSheetClose } from '../test-helpers';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { glyphs } from '@/ds/icons/glyphs';
import type { PublicTournamentV1 } from '@contract/v1';
import { clone, swissFixture, twoDivisions } from '@participant/__fixtures__/snapshots';
import { effectiveInfoSection } from '@participant/model/filter';
import { buildInfo, buildLookup } from '@participant/model/view';
import { emptyFollows, encodeFollows, FOLLOWS_STORAGE_KEY, followTeam, joinTournament, MAX_TEAMS_PER_TOURNAMENT } from '@/lib/public/follows';
import type { PublicBoardView } from '@/lib/public/board';
import { PhoneLiveProvider } from '../live-context';
import { PhoneBoard } from '../PhoneBoard';
import { INFO_SECTIONS, parseInfoParam, withInfoParam } from './info-param';
import { alignmentFixture } from '@/app/style-check/web-align/fixture';
import { stageInfo } from '@participant/ui/stageInfo';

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
const RULES_HREF = `/p/${CODE}/rules`;

/** `twoDivisions()` 的組別 chip 網址（和 `PublicBoard` 用 `canonicalPublicBoardHref` 算的一樣）。 */
const INFO_CHIPS = {
  all: `/p/${CODE}?view=info`,
  divisions: { 'div-1': `/p/${CODE}?view=info&d=1`, 'div-2': `/p/${CODE}?view=info&d=2` },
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

function board(snapshot: PublicTournamentV1, options: { view?: PublicBoardView; divisionId?: string | null; chips?: boolean; rulesHref?: string | null } = {}) {
  const { view = 'info', divisionId = null, chips = snapshot.schedule.divisions.length > 1, rulesHref = RULES_HREF } = options;

  return (
    <PhoneLiveProvider>
      <PhoneBoard
        snapshot={snapshot}
        view={view}
        hrefs={HREFS}
        divisionId={divisionId}
        infoDivisionHrefs={chips ? INFO_CHIPS : null}
        rulesHref={rulesHref}
      />
    </PhoneLiveProvider>
  );
}
const show = (snapshot: PublicTournamentV1, options?: Parameters<typeof board>[1]) => mount(board(snapshot, options));

it('matches the App card and shows the full time item before the shared details', async () => {
  const snapshot = alignmentFixture();
  const summary = snapshot.summary.find(item => item.divisionId === 'align-div-5')!;
  const stage = summary.stages[0];
  const expected = stageInfo(stage, snapshot);
  expect(expected.facts.find(item => item.label === '晉級')?.value).toBe('每組取 2 名晉級下一階段');
  await show(snapshot, { divisionId: 'align-div-5', chips: false });
  const card = q('[data-info-stage="align-stage-5"]')!;
  expect(all('[data-stage-metric]', card).map(el => el.textContent)).toEqual(expected.metrics.map(item => item.label + item.value));
  expect(all('[data-stage-fact]', card).map(el => el.textContent)).toEqual(expected.facts.map(item => item.label + item.value));
  await press(q('button[aria-label$="更多"]', card));
  const time = stage.items.find(({ label }) => label === '時間')!;
  expect(all('[data-stage-detail]', sheet()!).map(el => el.textContent)).toEqual([time, ...expected.details].map(item => item.label + item.value));
});

it('shows four important metrics, numbered tiebreakers and opens ordinary details from More', async () => {
  const snapshot = clone();
  await show(snapshot);
  const card = document.querySelector('[data-info-stage="stage-rr"]')!;
  expect(card.querySelectorAll('[data-stage-metric]')).toHaveLength(4);
  expect(card.querySelector('ol')?.textContent).toContain(snapshot.summary[0].stages[0].tiebreakers![0]);
  expect(card.textContent).not.toContain(snapshot.summary[0].stages[0].formatLine);
  const more = q('button[aria-label$="更多"]', card);
  expect(more?.textContent).toBe('更多');
  expect(more?.querySelector('svg[width="18"][stroke-linecap="butt"]')).not.toBeNull();
  await press(q('h3', card));
  await press(q('[data-stage-metric]', card));
  await press(card);
  expect(sheet()).toBeNull();
  await press(more);
  expect(sheet()?.textContent).toContain(snapshot.summary[0].stages[0].formatLine);
  await pressText('完成', sheet()!);
  expect(sheet()).toBeNull();
  expect(document.activeElement).toBe(more);
});

it('opens the full Swiss tiebreak order and its note from below the 比序 label', async () => {
  const snapshot = clone(swissFixture);
  const stage = snapshot.summary[0].stages[0];
  expect(stage.tiebreakers!.length).toBeGreaterThan(1);
  await show(snapshot);
  const card = q(`[data-info-stage="${stage.stageId}"]`)!;
  const help = byLabel('比序說明', card)!;
  expect(help.previousElementSibling?.textContent).toBe('比序');
  const list = help.parentElement!.nextElementSibling!;
  expect(list.tagName).toBe('OL');
  expect(all('li', list).map(el => el.textContent)).toEqual(stage.tiebreakers);
  await press(help);
  const rankingSheet = sheet()!;
  expect(rankingSheet.getAttribute('aria-label')).toBe('比序說明');
  expect(q('h2', rankingSheet)?.textContent).toBe('比序說明');
  expect(all('ol li', rankingSheet).map(el => el.textContent)).toEqual(stage.tiebreakers);
  expect(rankingSheet.textContent).toContain(stage.tiebreakNote!);
  await pressText('完成', rankingSheet);
  expect(sheet()).toBeNull();
  expect(document.activeElement).toBe(help);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  vi.restoreAllMocks();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

const q = (selector: string, from: ParentNode = document) => from.querySelector<HTMLElement>(selector);
const all = (selector: string, from: ParentNode = document) => [...from.querySelectorAll<HTMLElement>(selector)];
const byLabel = (label: string, from: ParentNode = document) => q(`[aria-label="${label}"]`, from);
const press = async (el: Element | null) => { await act(async () => { (el as HTMLElement).click(); }); await completeSheetClose(); };
const pressText = (text: string, from: ParentNode = document) =>
  press(all('button, a', from).find((el) => el.textContent === text) ?? null);
const info = () => q('[data-phone-info]')!;
const tab = (name: string) => all('[role="tab"]', byLabel('資訊內容')!).find((el) => el.textContent === name)!;
const selectedTab = () => all('[role="tab"]', byLabel('資訊內容')!).find((el) => el.getAttribute('aria-selected') === 'true')?.textContent;
const chipLabels = () => all('a', byLabel('組別', info())!).map((el) => el.textContent);
const currentChip = () => all('a', byLabel('組別', info())!).find((el) => el.getAttribute('aria-current') === 'true')?.textContent;
const stageIds = () => all('[data-info-stage]', info()).map((el) => el.dataset.infoStage);
const sheet = () => q('dialog[open]');
const rows = () => all('[data-roster-row]', info());
const rowTitles = () => rows().map((row) => q('[class*="rowTitle"]', row)!.textContent);
const search = (text: string) => act(async () => {
  const input = byLabel('搜尋隊伍') as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;

  set.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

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
const storedTeamIds = () => (JSON.parse(localStorage.getItem(FOLLOWS_STORAGE_KEY) ?? '{"tournaments":[]}').tournaments[0]?.teamIds ?? []) as string[];

describe('sub-tab param', () => {
  it('defaults to format and maps legacy and unknown values like the App', () => {
    expect(['roster', 'rules', 'event', 'other', 'format', 'unknown', null, undefined].map(parseInfoParam))
      .toEqual(['roster', 'other', 'other', 'other', 'format', 'format', 'format', 'format']);
    expect(['roster', 'rules', 'event', 'other', 'format', 'unknown', undefined].map((value) => effectiveInfoSection(value)))
      .toEqual(['roster', 'other', 'other', 'other', 'format', 'format', 'format']);
  });

  it('writes the param without losing the others, and leaves the default out', () => {
    expect(withInfoParam(`/p/${CODE}?view=info&d=2&day=2`, 'roster')).toBe(`/p/${CODE}?view=info&d=2&day=2&info=roster`);
    expect(withInfoParam(`/p/${CODE}?view=info&d=2&info=roster#x`, 'other')).toBe(`/p/${CODE}?view=info&d=2&info=other#x`);
    expect(withInfoParam(`/p/${CODE}?view=info&d=2&info=other`, 'format')).toBe(`/p/${CODE}?view=info&d=2`);
    expect(withInfoParam(`/p/${CODE}?info=other`, 'format')).toBe(`/p/${CODE}`);
  });
});

describe('segmented control', () => {
  it('lists 賽制／隊職員名單／其他資訊 in order, selects the first, and only the info tab draws it', async () => {
    await show(twoDivisions());
    expect(INFO_SECTIONS.map((section) => section.label)).toEqual(['賽制', '隊職員名單', '其他資訊']);
    const list = byLabel('資訊內容')!;
    expect(list.getAttribute('role')).toBe('tablist');
    expect(all('[role="tab"]', list).map((el) => [el.textContent, el.getAttribute('aria-selected')]))
      .toEqual([['賽制', 'true'], ['隊職員名單', 'false'], ['其他資訊', 'false']]);
    expect(q('[data-info-stage]')).not.toBeNull();
    await rerender(board(twoDivisions(), { view: 'schedule' }));
    expect(q('[data-phone-info]')).toBeNull();
    expect(byLabel('資訊內容')).toBeNull();
    await rerender(board(twoDivisions(), { view: 'now' }));
    expect(q('[data-phone-info]')).toBeNull();
  });

  it.each([['roster', '隊職員名單'], ['rules', '其他資訊'], ['event', '其他資訊'], ['other', '其他資訊'], ['unknown', '賽制'], ['format', '賽制']] as const)(
    'shows ?info=%s as %s',
    async (param, label) => {
      window.history.replaceState(null, '', `/p/${CODE}?view=info&info=${param}`);
      await show(twoDivisions());
      expect(selectedTab()).toBe(label);
      if (label === '其他資訊') {
        expect(info().textContent).toContain('雲月運動推廣處');
        expect(q('[data-info-stage]')).toBeNull();
      }
    },
  );

  it('switches by writing ?info= without a page request and keeps d and day', async () => {
    window.history.replaceState(null, '', `/p/${CODE}?view=info&d=2&day=2`);
    await show(twoDivisions());
    const replace = vi.spyOn(window.history, 'replaceState');
    const push = vi.spyOn(window.history, 'pushState');
    await press(tab('隊職員名單'));
    expect(selectedTab()).toBe('隊職員名單');
    expect(window.location.search).toBe('?view=info&d=2&day=2&info=roster');
    await press(tab('其他資訊'));
    expect(window.location.search).toBe('?view=info&d=2&day=2&info=other');
    await press(tab('賽制'));
    expect(selectedTab()).toBe('賽制');
    expect(window.location.search).toBe('?view=info&d=2&day=2');
    expect(replace).toHaveBeenCalledTimes(3);
    expect(push).not.toHaveBeenCalled();
  });

  it('keeps the section after a reload (the URL is the only memory) and when the tab bar leaves and returns', async () => {
    await show(twoDivisions());
    await press(tab('隊職員名單'));
    await act(async () => root?.unmount());
    container?.remove();
    await show(twoDivisions());
    expect(selectedTab()).toBe('隊職員名單');
    // 換到別的分頁，分頁列連結帶著 info；回到資訊還是同一段。
    expect(all('[role="tab"]', byLabel('賽事分頁')!).map((el) => el.getAttribute('href')))
      .toEqual([`/p/${CODE}?info=roster`, `/p/${CODE}?view=schedule&info=roster`, `/p/${CODE}?view=bracket&info=roster`, `/p/${CODE}?view=standings&info=roster`, `/p/${CODE}?view=info&info=roster`]);
  });

  it('moves with the arrow keys', async () => {
    await show(twoDivisions());
    await act(async () => { tab('賽制').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); });
    expect(selectedTab()).toBe('隊職員名單');
    expect(document.activeElement).toBe(tab('隊職員名單'));
    await act(async () => { tab('隊職員名單').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })); });
    await act(async () => { tab('賽制').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })); });
    expect(selectedTab()).toBe('其他資訊');
  });
});

describe('division chips (App divisionChipMode)', () => {
  it('shows division chips (no 全部組別) on 賽制 and 隊職員名單, first division by default, and none on 其他資訊', async () => {
    await show(twoDivisions());
    expect(chipLabels()).toEqual(['公開組', '女子組']);
    expect(currentChip()).toBe('公開組');
    expect(all('a', info()).some((el) => el.textContent === '全部組別')).toBe(false);
    await press(tab('隊職員名單'));
    expect(chipLabels()).toEqual(['公開組', '女子組']);
    expect(currentChip()).toBe('公開組');
    await press(tab('其他資訊'));
    expect(byLabel('組別', info())).toBeNull();
  });

  it('follows ?d= and falls back to the first division when it is gone', async () => {
    await show(twoDivisions(), { divisionId: 'div-2' });
    expect(currentChip()).toBe('女子組');
    await rerender(board(twoDivisions(), { divisionId: 'missing' }));
    expect(currentChip()).toBe('公開組');
  });

  it('links every chip to ?d= and keeps ?info= and ?day=', async () => {
    window.history.replaceState(null, '', `/p/${CODE}?view=info&info=roster&day=2`);
    await show(twoDivisions());
    expect(all('a', byLabel('組別', info())!).map((el) => el.getAttribute('href')))
      .toEqual([`/p/${CODE}?view=info&d=1&day=2&info=roster`, `/p/${CODE}?view=info&d=2&day=2&info=roster`]);
  });

  it('shows no chips for a single division, and none without chip links', async () => {
    await show(clone(), { chips: true });
    expect(byLabel('組別', info())).toBeNull();
    await rerender(board(twoDivisions(), { chips: false }));
    expect(byLabel('組別', info())).toBeNull();
  });

  it('shows only the chosen division on 賽制 and 隊職員名單', async () => {
    const s = twoDivisions();
    s.summary[1].stages = [{ ...s.summary[0].stages[0], stageId: 'stage-w', stageOrder: 1, name: '女子循環' }];
    await show(s);
    expect(all('h2', info())).toHaveLength(0);
    expect(stageIds()).toEqual(['stage-rr', 'stage-ko']);
    await rerender(board(s, { divisionId: 'div-2' }));
    expect(all('h2', info())).toHaveLength(0);
    expect(stageIds()).toEqual(['stage-w']);
  });
});

describe('App InfoTab.test.tsx scenarios', () => {
  it('orders stage cards and puts stage-specific tiebreakers only inside round-robin cards', async () => {
    const s = clone();
    s.summary[0].stages.reverse();
    s.summary[0].tiebreakers = ['不應使用組別比序'];
    s.summary[0].stages.find((stage) => stage.stageId === 'stage-rr')!.tiebreakers = ['循環專用比序'];
    s.summary[0].stages.find((stage) => stage.stageId === 'stage-ko')!.tiebreakers = ['淘汰不顯示比序'];
    await show(s);
    expect(stageIds()).toEqual(['stage-rr', 'stage-ko']);
    expect(q('[data-info-stage="stage-rr"]')!.textContent).toContain('比序循環專用比序');
    expect(q('[data-info-stage="stage-ko"]')!.textContent).not.toMatch(/比序/);
    expect(byLabel('比序說明', q('[data-info-stage="stage-ko"]')!)).toBeNull();
    expect(info().textContent).not.toContain('不應使用組別比序');
    expect(info().textContent).not.toMatch(/進行中|未開始/);
  });

  it('draws each stage card as the App does: order and name, format pill, format line, labelled lines, then the tiebreak note under a rule', async () => {
    const s = clone();
    s.summary[0].stages[0].estimateNote = '時間為預估';
    await show(s);
    const card = q('[data-info-stage="stage-rr"]')!;
    const summary = s.summary[0].stages[0];
    expect(q('h3', card)!.textContent).toBe('1. 預賽');
    expect(q('h3', card)!.nextElementSibling!.textContent).toBe(summary.formatLabel);
    expect(all('[data-stage-metric]', card).map(el => el.textContent)).toEqual(['分數13 分', '時間30 分鐘', '時間到得分高者勝', '同分加賽一局']);
    expect(all('ol li', card).map(el => el.textContent)).toEqual(summary.tiebreakers);
    expect(card.textContent).not.toContain(summary.formatLine);
    await press(q('button[aria-label$="更多"]', card));
    expect(sheet()!.textContent).toContain(summary.formatLine);
    expect(sheet()!.textContent).toContain('時間為預估');
    expect(sheet()!.textContent).toContain(summary.tiebreakNote!);

  });

  it('uses the Swiss stage tiebreakers without a status line in the card', async () => {
    const s = clone(swissFixture);
    s.stages[0].progress = 'complete';
    s.summary[0].stages[0].tiebreakers = ['瑞士專用比序'];
    await show(s);
    const card = q(`[data-info-stage="${s.stages[0].id}"]`)!;
    expect(card.textContent).toContain('比序瑞士專用比序');
    expect(all('*', card).some((el) => el.textContent === '已完成')).toBe(false);
  });

  it('other information is one card of date, venue, daily hours and units without stage rows', async () => {
    const s = clone();
    const data = buildInfo(s, buildLookup(s));
    window.history.replaceState(null, '', `/p/${CODE}?view=info&info=other`);
    await show(s);
    const labels = (from: ParentNode) => all('[class*="label"]', from).map((el) => el.textContent);
    const card = all('section', info()).find((el) => labels(el).includes('日期'))!;
    expect(labels(card)).toEqual(['日期', '場地', ...data.hours.map(() => '時間'), ...data.units.map((unit) => unit.label)]);
    expect(card.textContent).toContain('8/1');
    expect(card.textContent).toContain(data.venue!);
    for (const hours of data.hours) expect(card.textContent).toContain(hours);
    for (const unit of data.units) expect(card.textContent).toContain(unit.names.join('、'));
    expect(labels(card)).not.toContain('地點');
    expect(labels(card)).not.toContain('賽事單位');
    expect(info().textContent).not.toMatch(/進行中|未開始/);
    expect(q('[data-info-stage]')).toBeNull();
  });

  it.each([
    ['2026-12-13', '12/12–12/13'],
    ['2026-12-20', '12/12、12/20'],
  ])('shows the actual calendar date range or list when the second date is %s', async (secondDate, expected) => {
    const snapshot = twoDivisions();
    snapshot.schedule.days[0].date = '2026-12-12';
    snapshot.schedule.days[1].date = secondDate;
    window.history.replaceState(null, '', `/p/${CODE}?view=info&info=other`);
    await show(snapshot);
    const dateLine = all('[class*="line"]', info())
      .find((element) => element.firstElementChild?.textContent === '日期');
    expect(dateLine?.lastElementChild?.textContent).toBe(expected);
  });

  it('other information renders a row only when it has data', async () => {
    const s = clone();
    s.tournament.venue = null;
    s.tournament.units = {};
    s.schedule.days = [];
    window.history.replaceState(null, '', `/p/${CODE}?view=info&info=other`);
    await show(s);
    const labels = all('[class*="label"]', info()).map((el) => el.textContent);
    expect(labels).toEqual(['日期']);
  });
});

describe('App TeamsTab / team search scenarios', () => {
  const open = (extra = '') => window.history.replaceState(null, '', `/p/${CODE}?view=info&info=roster${extra}`);

  it('says 尚無隊伍 when the chosen division is empty but other divisions have teams, and searching still finds them', async () => {
    const s = twoDivisions();
    s.teams = s.teams.filter((team) => team.divisionId === 'div-2');
    open();
    await show(s, { divisionId: 'div-1' });
    expect(info().textContent).toContain('尚無隊伍');
    expect(byLabel('搜尋隊伍')).not.toBeNull();
    await search('戊');
    expect(info().textContent).not.toContain('尚無隊伍');
    expect(rowTitles()).toEqual(['1. 戊隊']);
  });

  it('says 尚無隊伍名單。 and draws no search box when there are no teams at all', async () => {
    const s = clone();
    s.teams = [];
    open();
    await show(s);
    expect(info().textContent).toContain('尚無隊伍名單。');
    expect(byLabel('搜尋隊伍')).toBeNull();
  });

  it('lists each team as one button named for the team with a decorative chevron and truncated members', async () => {
    const s = twoDivisions();
    s.teams[0].staff = { leader: '測試領隊', manager: null, coach: null, members: ['隊員甲', '隊員乙', '隊員丙'] };
    open();
    await show(s);
    expect(all('h2', info())).toHaveLength(0);
    expect(rowTitles()).toEqual(['1. 甲隊', '2. 乙隊', '3. 丙隊', '4. 丁隊']);
    const first = rows()[0];
    expect(first.getAttribute('aria-label')).toBe('1. 甲隊');
    expect(first.textContent).toBe('1. 甲隊隊員甲、隊員乙、隊員丙');
    expect(q('[class*="ellipsis"]', first)!.textContent).toBe('隊員甲、隊員乙、隊員丙');
    expect(rows()[1].textContent).toBe('2. 乙隊');
    for (const row of rows()) {
      expect(row.tagName).toBe('BUTTON');
      expect(q('button', row)).toBeNull();
      expect(q('svg[aria-hidden="true"][width="16"][stroke-linecap="butt"]', row)).not.toBeNull();
    }
    for (const text of ['測試領隊']) expect(info().textContent).not.toContain(text);
    expect(rows().every((row) => row.getAttribute('data-followed') === null)).toBe(true);
    expect(sheet()).toBeNull();
  });

  it('searches every division once typed, names the division on each result, and restores the chosen division when cleared', async () => {
    open();
    await show(twoDivisions(), { divisionId: 'div-1' });
    expect(q('[data-roster-row]', info())).not.toBeNull();
    expect(rowTitles()).not.toContain('1. 戊隊');
    await search('kaohsiung');
    expect(rowTitles()).toEqual(['1. 戊隊']);
    expect(rows()[0].textContent).toBe('1. 戊隊女子組Kaohsiung Club');
    // 搜尋時不顯示組別標題。
    expect(q('h2', info())).toBeNull();
    await search('');
    expect(rowTitles()).toEqual(['1. 甲隊', '2. 乙隊', '3. 丙隊', '4. 丁隊']);
    expect(all('h2', info())).toHaveLength(0);
  });

  it('does not label results with a division name when the tournament has one division', async () => {
    open();
    await show(clone());
    await search('甲');
    expect(rowTitles()).toEqual(['1. 甲隊']);
    expect(all('span[class*="members"]', rows()[0])).toHaveLength(1);
  });

  it('says 找不到符合「q」的隊伍。 for an empty result', async () => {
    open();
    await show(twoDivisions());
    await search(' zzz ');
    expect(rows()).toHaveLength(0);
    expect(info().textContent).toContain('找不到符合「zzz」的隊伍。');
  });

  it('shows the 5071 close glyph when the roster search can be cleared', async () => {
    open();
    await show(twoDivisions());
    const input = byLabel('搜尋隊伍') as HTMLInputElement;
    expect(input.placeholder).toBe('搜尋隊名或單位');
    expect(byLabel('清除搜尋')).toBeNull();
    await search('戊');
    const button = byLabel('清除搜尋');
    const icon = button?.querySelector('svg');
    expect(icon?.getAttribute('width')).toBe('20');
    expect(icon?.querySelector('path')?.getAttribute('d')).toBe(glyphs.close.elements[0].attrs.d);
    await press(button);
    expect(input.value).toBe('');
    expect(byLabel('清除搜尋')).toBeNull();
    expect(rowTitles()).toContain('1. 甲隊');
  });

  it('keeps the search text while the section is not left (switching division keeps the query too, as the search spans divisions)', async () => {
    open();
    await show(twoDivisions());
    await search('戊');
    await rerender(board(twoDivisions(), { divisionId: 'div-2' }));
    expect((byLabel('搜尋隊伍') as HTMLInputElement).value).toBe('戊');
    expect(rowTitles()).toEqual(['1. 戊隊']);
  });

  it('opens the full staff in a sheet, shows division and group under the title, and returns focus to the row on close', async () => {
    const s = twoDivisions();
    s.teams[0].org = '測試單位';
    s.teams[0].staff = { leader: '測試領隊', manager: '測試管理', coach: '測試教練', members: ['隊員甲', '隊員乙', '隊員丙'] };
    s.results.standings[0].groupNo = 1;
    s.results.standings[0].groupLabel = 'A';
    open();
    await show(s);
    for (const text of ['測試單位', '測試領隊', '測試管理', '測試教練']) expect(info().textContent).not.toContain(text);
    await act(async () => {
      rows()[0].querySelector('svg[aria-hidden="true"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const dialog = sheet()!;
    expect(dialog.getAttribute('aria-label')).toBe('1. 甲隊');
    expect(q('h2', dialog)!.textContent).toBe('1. 甲隊');
    expect(dialog.textContent).toContain('公開組 · A 組');
    for (const text of ['測試單位', '測試領隊', '測試管理', '測試教練', '隊員甲、隊員乙、隊員丙']) expect(dialog.textContent).toContain(text);
    expect(all('[class*="label"]', dialog).map((el) => el.textContent)).toEqual(['單位', '領隊', '管理', '教練', '隊員']);
    expect(byLabel('追蹤 甲隊')).not.toBeNull();
    await pressText('完成', dialog);
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(rows()[0]);
    for (const text of ['測試單位', '測試領隊']) expect(info().textContent).not.toContain(text);
  });

  it('says 未登記隊職員 for a team without staff, names the division on a search result sheet, and closes with Esc', async () => {
    open();
    await show(twoDivisions());
    await search('戊');
    await press(rows()[0]);
    expect(sheet()!.textContent).toContain('女子組');
    expect(sheet()!.textContent).toContain('Kaohsiung Club');
    expect(sheet()!.textContent).toContain('未登記隊職員');
    await act(async () => { sheet()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    await completeSheetClose();
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(rows()[0]);
  });

  it('follows from the sheet, tints the row, and unfollows; the store is the same one the 現在 and 賽程 tabs read', async () => {
    const s = withUuidTeams(twoDivisions());
    open();
    await show(s);
    await press(rows()[0]);
    const toggle = byLabel('追蹤 甲隊')!;
    expect(toggle.textContent).toBe('追蹤');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    await press(toggle);
    expect(storedTeamIds()).toEqual([uuid(1)]);
    const followed = byLabel('取消追蹤 甲隊')!;
    expect(followed.textContent).toBe('已追蹤');
    expect(followed.getAttribute('aria-pressed')).toBe('true');
    expect(followed.hasAttribute('data-followed')).toBe(true);
    await pressText('完成', sheet()!);
    expect(rows().map((row) => row.hasAttribute('data-followed'))).toEqual([true, false, false, false]);
    // 隨即在「現在」分頁也看得到：同一個瀏覽器儲存。
    await press(rows()[0]);
    await press(byLabel('取消追蹤 甲隊'));
    expect(storedTeamIds()).toEqual([]);
    expect(byLabel('追蹤 甲隊')!.textContent).toBe('追蹤');
    await pressText('完成', sheet()!);
    expect(rows().some((row) => row.hasAttribute('data-followed'))).toBe(false);
  });

  it('shows an already followed team tinted with a solid 已追蹤 button', async () => {
    const s = withUuidTeams(twoDivisions());
    follow(s, uuid(2));
    open();
    await show(s);
    expect(rows().map((row) => row.hasAttribute('data-followed'))).toEqual([false, true, false, false]);
    await press(rows()[1]);
    expect(byLabel('取消追蹤 乙隊')!.textContent).toBe('已追蹤');
  });

  it('shows the limit message in the list and in the sheet, and clears it on unfollow', async () => {
    const s = twoDivisions();
    s.teams = Array.from({ length: MAX_TEAMS_PER_TOURNAMENT + 1 }, (_, i) => ({
      ...s.teams[0], id: `5f1d6b2a-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`, name: `隊${i + 1}`, teamNo: i + 1,
    }));
    follow(s, ...s.teams.slice(0, MAX_TEAMS_PER_TOURNAMENT).map((team) => team.id));
    open();
    await show(s);
    await press(rows()[MAX_TEAMS_PER_TOURNAMENT]);
    await press(byLabel(`追蹤 隊${MAX_TEAMS_PER_TOURNAMENT + 1}`));
    const message = `每場賽事最多追蹤 ${MAX_TEAMS_PER_TOURNAMENT} 支隊伍`;
    expect(storedTeamIds()).toHaveLength(MAX_TEAMS_PER_TOURNAMENT);
    const live = all('[aria-live="polite"]', sheet()!);
    expect(live).toHaveLength(1);
    expect(live[0].textContent).toBe(message);
    await pressText('完成', sheet()!);
    expect(info().textContent).toContain(message);
  });

  it('leaves the live region in the sheet empty without a message', async () => {
    open();
    await show(withUuidTeams(twoDivisions()));
    await press(rows()[0]);
    expect(all('[aria-live="polite"]', sheet()!).map((el) => el.textContent)).toEqual(['']);
  });
});

describe('App RulesSection scenarios (其他資訊)', () => {
  const open = () => window.history.replaceState(null, '', `/p/${CODE}?view=info&info=other`);

  it('is offered only when the rules are public', async () => {
    const s = clone();
    s.rules = null;
    open();
    await show(s);
    expect(info().textContent).not.toContain('競賽規程');
    expect(q('[data-info-rules]')).toBeNull();
    expect(all('a', info()).some((el) => el.textContent === '列印／PDF')).toBe(false);
  });

  it('opens the first chapter, expands all, links, prints through the existing rules page, and collapses all', async () => {
    open();
    await show(clone());
    const rules = q('[data-info-rules]')!;
    const header = q('h2', rules)!;
    expect(header.textContent).toBe('競賽規程');
    expect(rules.textContent).toContain('最後更新：2026 年 7 月 1 日');
    expect(rules.textContent).toContain('推廣法式滾球運動。');
    expect(rules.textContent).not.toContain('逾期不受理。');
    const buttons = all('button[aria-expanded]', rules);
    expect(buttons[0].getAttribute('aria-expanded')).toBe('true');
    expect(buttons[0].textContent).toContain('▴');
    expect(buttons[1].getAttribute('aria-expanded')).toBe('false');
    expect(buttons[1].textContent).toContain('▾');

    // 動作列在章節上方，不在最下方。
    const actionsAt = all('a, button', rules).findIndex((el) => el.textContent === '全部展開');
    expect(actionsAt).toBeLessThan(all('a, button', rules).findIndex((el) => el.hasAttribute('aria-expanded')));
    const print = all('a', rules).find((el) => el.textContent === '列印／PDF')!;
    expect(print.getAttribute('href')).toBe(RULES_HREF);
    expect(print.getAttribute('target')).toBeNull();

    await pressText('全部展開', rules);
    expect(rules.textContent).toContain('逾期不受理。');
    expect(rules.textContent).toContain('8 隊以上');
    expect(rules.textContent).toContain('取 3 名');
    expect(rules.textContent).toContain('參賽隊數');
    expect(rules.textContent).toContain('頒獎名額');
    const link = all('a', rules).find((el) => el.textContent === 'https://forms.example.com/summer-open')!;
    expect(link.getAttribute('href')).toBe('https://forms.example.com/summer-open');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(all('button[aria-expanded]', rules).every((el) => el.getAttribute('aria-expanded') === 'true')).toBe(true);
    expect(all('a, button', rules).some((el) => el.textContent === '全部收合')).toBe(true);

    await pressText('全部收合', rules);
    expect(rules.textContent).not.toContain('推廣法式滾球運動。');
    expect(all('button[aria-expanded]', rules).every((el) => el.getAttribute('aria-expanded') === 'false')).toBe(true);
  });

  it('toggles a single chapter from its title', async () => {
    open();
    await show(clone());
    const rules = q('[data-info-rules]')!;
    const second = all('button[aria-expanded]', rules)[1];
    await press(second);
    expect(all('button[aria-expanded]', rules)[1].getAttribute('aria-expanded')).toBe('true');
    expect(rules.textContent).toContain('指導單位：雲月運動推廣處');
    await press(all('button[aria-expanded]', rules)[0]);
    expect(rules.textContent).not.toContain('推廣法式滾球運動。');
  });

  it('shows no print link without a rules page, and says so when the organizer has published no chapters', async () => {
    const s = clone();
    s.rules!.chapters = [];
    open();
    await show(s, { rulesHref: null });
    const rules = q('[data-info-rules]')!;
    expect(rules.textContent).toContain('主辦單位尚未公布規程內容。');
    expect(all('a, button', rules).map((el) => el.textContent)).toEqual([]);
  });

  it('shows 全部展開 only with more than one chapter', async () => {
    const s = clone();
    s.rules!.chapters = s.rules!.chapters.slice(0, 1);
    open();
    await show(s);
    expect(all('button', q('[data-info-rules]')!).map((el) => el.textContent)).toEqual(['一、目的▴']);
  });

  it('shows rules only under 其他資訊', async () => {
    await show(clone());
    expect(q('[data-info-rules]')).toBeNull();
    await press(tab('隊職員名單'));
    expect(q('[data-info-rules]')).toBeNull();
    await press(tab('其他資訊'));
    expect(q('[data-info-rules]')).not.toBeNull();
  });
});

describe('announcements (App: removed from every info subsection)', () => {
  it('shows no announcement in any sub-tab', async () => {
    const s = clone();
    s.announcements = [{ id: 'a', body: '重要公告內容', createdAt: '2026-08-01T01:02:00Z' }];
    await show(s);
    for (const name of ['賽制', '隊職員名單', '其他資訊']) {
      await press(tab(name));
      expect(info().textContent).not.toContain('重要公告內容');
    }
  });
});

describe('hiding the old info content on phones', () => {
  const css = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/phone.module.css'), 'utf8');

  it('hides the whole old panel, only when the phone body exists, inside the screen media query', () => {
    const phoneQuery = css.indexOf('@media screen');
    const rule = css.indexOf(".on:has([data-phone-info]) [id='public-panel-info'] { display: none; }");
    expect(phoneQuery).toBeGreaterThan(-1);
    expect(rule).toBeGreaterThan(phoneQuery);
    expect(rule).toBeLessThan(css.indexOf('@keyframes'));
  });

  it('draws the phone body only on the info tab, so other tabs keep the old panel visible', async () => {
    await show(twoDivisions(), { view: 'standings' });
    expect(q('[data-phone-info]')).toBeNull();
  });

  it('shows the info body on all screens and keeps it hidden in print', () => {
    const own = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/info/info.module.css'), 'utf8');
    const query = own.indexOf('@media screen');
    expect(own.indexOf('.body { display: none; }')).toBeGreaterThan(-1);
    expect(own.indexOf('.body { display: none; }')).toBeLessThan(query);
    expect(own.indexOf('.body { display: grid')).toBeGreaterThan(query);
  });
});
