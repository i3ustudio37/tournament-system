// @vitest-environment jsdom
import { act, createElement, type AnchorHTMLAttributes } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as flow from './organizer-flow';
import { OrganizerFlowShell } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import styles from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import { AutosaveFlowBar } from '@/components/FlowActionBar';
import { specimen } from '@/app/style-check/organizer-v2/schedule-step/fixtures';
import { GeneratePanel } from '@/app/(app)/t/[id]/GeneratePanel';
import { StagePlanEditor } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { PublishControls } from '@/app/(app)/t/[id]/publish/PublishControls';
import { LEGACY_COURT_SHARING } from '@/lib/tournaments/court-sharing';
import type { PublishOverview } from '@/lib/tournaments/publication-overview';

const location = vi.hoisted(() => ({ pathname: '/t/test', query: '', refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => location.pathname,
  useSearchParams: () => new URLSearchParams(location.query),
  useRouter: () => ({ refresh: location.refresh, replace: vi.fn(), push: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) =>
    createElement('a', props, children),
}));
vi.mock('@/app/(app)/t/[id]/schedule-draft-actions', () => ({
  saveDraftMove: vi.fn(), saveDraftSwap: vi.fn(), saveDraftLocks: vi.fn(),
  saveDraftRenumber: vi.fn(),
  applyScheduleDraft: vi.fn(), discardScheduleDraft: vi.fn(), removeDraftMatches: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/schedule-edit-actions', () => ({
  moveMatch: vi.fn(), swapMatches: vi.fn(), setMatchLocks: vi.fn(), renumberByTime: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/schedule/actions', () => ({
  adjustMatch: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/generate-v2-actions', () => ({
  generateAllDivisionsV2: vi.fn(), regenerateAllDivisionsV2: vi.fn(), generateOneDivisionV2: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  applyStagePlan: vi.fn(),
  generateDivisionSchedules: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/generate-actions', () => ({
  analyzeScheduleFit: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/resource-actions', () => ({
  replaceDivisionResources: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/publish/actions', () => ({
  publishTournament: vi.fn(),
  cancelTournament: vi.fn(),
  renameTournamentSlug: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const snapshot: flow.OrganizerFlowSnapshot = {
  tournamentId: 'test',
  isPublic: false,
  eventDayCount: 2,
  courtCount: 8,
  matchCount: 0,
  completedMatchCount: 0,
  days: [
    { date: '2026-12-12', startMinute: 480, endMinute: 1020, breaks: [{ startMinute: 720, durationMinutes: 60 }] },
  ],
  divisions: [
    {
      id: 'd1',
      divisionOrder: 1,
      name: '公開組',
      teamCount: 32,
      stageCount: 2,
      matchCount: 0,
      completedMatchCount: 0,
      resourcesReady: true,
      scheduleGenerated: false,
      stageSummary: '雙敗 8 組取 2 → 單敗 16 強',
      drawState: 'drawn',
    },
    {
      id: 'd2',
      divisionOrder: 2,
      name: '全齡女子組',
      teamCount: 0,
      stageCount: 0,
      matchCount: 0,
      completedMatchCount: 0,
      resourcesReady: true,
      scheduleGenerated: false,
      drawState: 'none',
    },
  ],
};

let host: HTMLDivElement;
let root: Root;
const nav = () => host.querySelector('nav[aria-label="籌備流程"]')!;
const items = () => [...nav().querySelectorAll('li')];
const target = (index: number) => items()[index].querySelector<HTMLElement>('a, button')!;
const dot = (index: number) => target(index).querySelector(`.${styles.dot}`)!;

async function mount(data = snapshot, child: React.ReactNode = null) {
  await act(async () => root.render(createElement(OrganizerFlowShell, { snapshot: data }, child)));
}

beforeEach(() => {
  location.pathname = '/t/test';
  location.query = '';
  window.location.hash = '';
  window.sessionStorage.clear();
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('OrganizerFlowShell stepper & overview (449, 455)', () => {
  it('renders six steps, removes top view bar, and keeps 設定總覽 visible when opened', async () => {
    await mount();
    expect(items()).toHaveLength(6);
    expect(items().map((_, i) => target(i).textContent)).not.toContain('比賽日');
    expect(host.querySelector('nav[aria-label="檢視頁"]')).toBeNull();

    const overviewBtn = host.querySelector<HTMLButtonElement>(`.${styles.overviewButton}`)!;
    expect(overviewBtn.textContent).toContain('設定總覽');
    expect(overviewBtn.getAttribute('aria-expanded')).toBe('false');

    await act(async () => overviewBtn.click());
    expect(overviewBtn.getAttribute('aria-expanded')).toBe('true');
    const dialog = document.body.querySelector('[role="dialog"]')!;
    const closeBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')!;
    expect(Number.parseInt(closeBtn.style.width, 10)).toBe(44);
    expect(Number.parseInt(closeBtn.style.height, 10)).toBe(44);
    expect(dialog.textContent).toContain('設定總覽');
    expect(dialog.textContent).toContain('尚未產生');
    expect(dialog.textContent).toContain('雙敗 8 組取 2 → 單敗 16 強');
  });

  it('colors connector lines as solid, dashed, or pending based on completion and current step', async () => {
    location.pathname = '/t/test';
    location.query = 'step=generate';
    await mount();

    // resources(done) -> divisions(done) -> teams(1/2) -> stages(1/2) -> generate(cur) -> publish
    const lines = items().slice(1).map((item) => item.firstElementChild as HTMLElement);
    expect(lines[0].classList.contains(styles.lineDone)).toBe(true);
    expect(lines[1].classList.contains(styles.lineDone)).toBe(true);
    expect(lines[2].classList.contains(styles.lineDashed)).toBe(true);
    expect(lines[3].classList.contains(styles.lineDashed)).toBe(true);
    expect(lines[4].classList.contains(styles.lineDone)).toBe(false);
    expect(lines[4].classList.contains(styles.lineDashed)).toBe(false);
  });

  it('blocks steps after divisions when zero divisions exist and announces for 5s', async () => {
    vi.useFakeTimers();
    await mount({ ...snapshot, divisions: [] });
    for (const idx of [2, 3, 4, 5]) {
      const btn = target(idx) as HTMLButtonElement;
      expect(btn.tagName).toBe('BUTTON');
      expect(btn.getAttribute('aria-disabled')).toBe('true');
      expect(btn.querySelector(`.${styles.stepState}`)?.textContent).toBe('尚未新增組別');
    }
    await act(async () => (host.querySelector<HTMLButtonElement>(`.${styles.overviewButton}`)!).click());
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('尚無組別，請先到「組別」新增。');
    await act(async () => (target(2) as HTMLButtonElement).click());
    const announcement = host.querySelector('p[aria-live="polite"]')!;
    expect(announcement.textContent).toContain('請先新增組別');
    await act(async () => vi.advanceTimersByTime(5000));
    expect(announcement.textContent).toBe('');
  });

  it('uses the invalid-division reason in the step, accessible name, and announcement', async () => {
    location.pathname = '/t/test';
    location.query = 'step=divisions&d=999';
    await mount();
    const teams = target(2) as HTMLButtonElement;
    const reason = '請選擇有效的組別。';
    expect(teams.querySelector(`.${styles.stepState}`)?.textContent).toBe(reason);
    expect(teams.getAttribute('aria-label')).toBe(`隊伍：${reason}`);
    await act(async () => teams.click());
    expect(host.querySelector('p[aria-live="polite"]')?.textContent).toBe(reason);
  });

  it('renders check icon inside done dot and progress ring inside partial dot', async () => {
    await mount();
    expect(dot(0).classList.contains(styles.dotDone)).toBe(true);
    expect(dot(0).querySelector('svg.lucide-check')).not.toBeNull();
    expect(dot(2).classList.contains(styles.dotPartial)).toBe(true);
    expect(target(2).querySelector(`.${styles.stepState}`)?.textContent).toBe('1／2 組');
  });
});

describe('DivisionRail, collapse, tooltip, and sessionStorage (450, 456, 505)', () => {
  it('replaces horizontal DivisionTabs with left DivisionRail on teams, stages, bracket, standings, generate, and schedule', async () => {
    for (const route of [
      { pathname: '/t/test/d/d1/teams', query: '', hasAll: false },
      { pathname: '/t/test/d/d1/stages', query: '', hasAll: false },
      { pathname: '/t/test/d/d1/bracket', query: '', hasAll: false },
      { pathname: '/t/test/d/d1/standings', query: '', hasAll: false },
      { pathname: '/t/test', query: 'step=generate', hasAll: true },
      { pathname: '/t/test/schedule', query: 'd=1', hasAll: true },
    ]) {
      location.pathname = route.pathname;
      location.query = route.query;
      await mount();
      const rail = host.querySelector(`nav.${styles.divisionRail}`)!;
      expect(rail).not.toBeNull();
      expect(rail.textContent).toContain('公開組');
      expect(rail.textContent).toContain('全齡女子組');
      if (route.hasAll) {
        expect(rail.textContent).toContain('全部組別');
        const row = [...rail.querySelectorAll('a')].find((a) => a.textContent?.includes('公開組'))!;
        expect(row.getAttribute('href')).toBe(route.query === 'step=generate'
          ? '/t/test?step=generate&d=1' : '/t/test?step=generate&d=1&view=table');
      }
    }

    location.pathname = '/t/test';
    location.query = 'step=generate';
    await mount({
      ...snapshot,
      divisions: [{ ...snapshot.divisions[0], resourcesReady: false, scheduleGenerated: false }],
    });
    expect(host.querySelector(`nav.${styles.divisionRail}`)?.textContent).toContain('缺比賽日或場地');

    location.pathname = '/t/test';
    location.query = 'step=resources';
    await mount();
    expect(host.querySelector(`nav.${styles.divisionRail}`)).toBeNull();
  });

  it('collapses to 3-char names, shows S01 Tooltip on hover, remembers across steps, and handles storage errors', async () => {
    location.pathname = '/t/test/d/d2/teams';
    await mount();
    const toggle = host.querySelector<HTMLButtonElement>(`.${styles.railToggle}`)!;
    await act(async () => toggle.click());

    const rail = host.querySelector(`nav.${styles.divisionRail}`)!;
    expect(rail.classList.contains(styles.divisionRailCollapsed)).toBe(true);
    expect(rail.textContent).toContain('全齡女');
    expect(rail.textContent).not.toContain('全齡女子組');

    const firstRow = rail.querySelector('a')!;
    await act(async () => {
      firstRow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(rail.querySelector('[role="tooltip"]')?.textContent).toContain('公開組');

    // Cross-step memory in sessionStorage
    location.pathname = '/t/test/d/d2/standings';
    await mount();
    const standingsRail = host.querySelector(`nav.${styles.divisionRail}`)!;
    expect(standingsRail.classList.contains(styles.divisionRailCollapsed)).toBe(true);
    expect(standingsRail.querySelector('[aria-current="page"]')?.getAttribute('href')).toBe('/t/test/d/d2/standings');

    // Graceful when sessionStorage throws
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    await expect(mount()).resolves.toBeUndefined();
  });

  it('auto-collapses on schedule and bracket below 1280 width while staying expanded on teams at 1024 (456)', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1024 });

    location.pathname = '/t/test/d/d1/teams';
    await mount();
    expect(host.querySelector(`nav.${styles.divisionRail}`)?.classList.contains(styles.divisionRailCollapsed)).toBe(false);

    location.pathname = '/t/test/schedule';
    await mount();
    expect(host.querySelector(`nav.${styles.divisionRail}`)?.classList.contains(styles.divisionRailCollapsed)).toBe(true);

    location.pathname = '/t/test/d/d1/bracket';
    await mount();
    expect(host.querySelector(`nav.${styles.divisionRail}`)?.classList.contains(styles.divisionRailCollapsed)).toBe(true);
  });

  it('collapses generate inspection at 1024 while keeping summary and 1440 expanded', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1024 });
    location.pathname = '/t/test';
    location.query = 'step=generate&d=1&view=bracket';
    await mount();
    expect(host.querySelector('nav[aria-label="組別"]')?.getAttribute('data-collapsed')).toBe('true');
    const destination = [...host.querySelectorAll('nav[aria-label="組別"] a')].map(a => a.getAttribute('href'));
    expect(destination).toContain('/t/test?step=generate&view=table');
    expect(destination).toContain('/t/test?step=generate&d=2&view=bracket');
    location.query = 'step=generate&view=table';
    await mount();
    expect(host.querySelector('nav[aria-label="組別"]')?.getAttribute('data-collapsed')).toBe('true');
    location.query = 'step=generate';
    await mount();
    expect(host.querySelector('nav[aria-label="組別"]')?.getAttribute('data-collapsed')).toBeNull();
    window.innerWidth = 1440;
    location.query = 'step=generate&view=table';
    await mount();
    expect(host.querySelector('nav[aria-label="組別"]')?.getAttribute('data-collapsed')).toBeNull();
  });

  it('splits teams, stages and standings into rows and keeps the schedule workspace classes', async () => {
    for (const route of [
      { pathname: '/t/test/d/d1/bracket', query: '' },
      { pathname: '/t/test', query: 'step=generate' },
      { pathname: '/t/test/schedule', query: 'd=1' },
    ]) {
      location.pathname = route.pathname;
      location.query = route.query;
      await mount();
      const rail = host.querySelector(`nav.${styles.divisionRail}`)!;
      const wrapper = rail.parentElement as HTMLElement;
      expect(wrapper.className).toBe(`${styles.workspace} ${styles.workspaceSplit}`);
    }

    for (const route of [
      { pathname: '/t/test/d/d1/teams', query: '' },
      { pathname: '/t/test/d/d1/stages', query: '' },
    ]) {
      location.pathname = route.pathname;
      location.query = route.query;
      await mount();
      const rowRail = host.querySelector(`nav.${styles.divisionRail}`)!;
      const rowWrapper = rowRail.parentElement as HTMLElement;
      expect(rowWrapper.className).toBe(`${styles.workspace} ${styles.workspaceSplit} ${styles.workspaceSplitRow}`);
    }
    location.pathname = '/t/test/d/d1/standings';
    location.query = '';
    await mount();
    const standingsRail = host.querySelector(`nav.${styles.divisionRail}`)!;
    expect(standingsRail.parentElement?.className).toBe(`${styles.workspace} ${styles.workspaceSplit} ${styles.standingsSplitRow}`);
  });
});

describe('relocated view entry points & zero-division guard (A4, C2)', () => {
  it('disables next button and hints when zero divisions exist on divisions step', async () => {
    await act(async () => root.render(
      createElement(AutosaveFlowBar, {
        fingerprint: 'fp',
        next: null,
        disabledNext: { label: '隊伍', hint: '請先新增組別' },
      }),
    ));
    expect(host.textContent).toContain('請先新增組別');
    const btn = host.querySelector<HTMLButtonElement>('button')!;
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toContain('下一步：隊伍');
  });

  it('places 賽程表 and 對戰圖 inside GeneratePanel', async () => {
    await act(async () => root.render(
      createElement(GeneratePanel, {
        tournamentId: 'test',
        blockedReason: null,
        overview: specimen('one').overview,
        selectedId: '1',
        totalMatchCount: 129,
        editCounts: { all: { lockedMatchCount: 0, adjustedMatchCount: 0, adjustedUnlockedCount: 0 }, byDivision: {} },
        revision: 1,
        isPublished: false,
        readiness: {
          divisions: [{
            id: 'd1',
            name: '公開組',
            ready: true,
            teamCount: 4,
            stageCount: 1,
            stageSummary: '單敗',
            courtNos: [1],
            checks: [],
            fit: { state: 'waiting' },
            generation: { state: 'ready', partial: false, checksFailed: false },
          }],
          readyCount: 1,
          total: 1,
          temporaryDraw: false,
          courtSharing: {
            policy: LEGACY_COURT_SHARING,
            sharesCourts: false,
            comparison: null,
            fillFallback: null,
          },
        },
      }),
    ));
    const hrefs = [...host.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/t/test?step=generate&d=1&view=table');
    expect(hrefs).toContain('/t/test?step=generate&d=1&view=bracket');
  });

  it('switches between 設定 and 摘要 tabs inside StagePlanEditor (FMT2 / 481)', async () => {
    await act(async () => root.render(
      createElement(StagePlanEditor, {
        tournamentId: 'test',
        divisionId: 'd1',
        divisionName: '公開組',
        rosterCount: 8,
        expectedRevision: 1,
        initialStages: [],
        locked: false,
        previewOnly: false,
      }),
    ));
    const tablist = host.querySelector('[role="tablist"]')!;
    expect(tablist).not.toBeNull();
    const tabs = [...tablist.querySelectorAll('button')];
    expect(tabs.map((b) => b.textContent)).toEqual(['設定', '摘要']);
    expect(host.textContent).not.toContain('公開組怎麼打');

    const summaryTab = tabs.find((b) => b.textContent === '摘要')!;
    await act(async () => {
      summaryTab.click();
    });
    expect(host.textContent).toContain('公開組怎麼打');
    expect(host.textContent).toContain('列印');
  });

  it('shows 排名 link in PublishControls only after publishing', async () => {
    const baseOverview: PublishOverview = {
      bracketHref: '/t/test?step=generate&d=1&view=bracket',
      isPublished: false,
      publishedAt: null,
      publicSlug: 'moon',
      divisionCount: 1,
      matchCount: 1,
      playableMatchCount: 1,
      eventDateLabel: '',
      conflictCount: 0,
      unplacedMatchCount: 0,
      scoredMatchCount: 0,
      progress: { total: 1, done: 0, playing: 0, donePercent: 0, playingPercent: 0 },
      divisionMatchCounts: [],
      divisions: [{ id: 'd1', name: '公開組', teamCount: 4 }],
      checklist: { ready: true, passed: 0, total: 0, items: [] },
    };
    const actions = { publish: vi.fn(), cancel: vi.fn(), renameSlug: vi.fn(), saveDirectory: vi.fn() };

    await act(async () => root.render(
      createElement(PublishControls, {
        tournamentId: 'test',
        tournamentName: '2026 星芽盃',
        overview: baseOverview,
        listedInDirectory: null,
        ...actions,
      }),
    ));
    let hrefs = [...host.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/t/test/public');
    expect(hrefs.some((href) => href?.includes('/standings'))).toBe(false);

    await act(async () => root.render(
      createElement(PublishControls, {
        tournamentId: 'test',
        tournamentName: '2026 星芽盃',
        overview: { ...baseOverview, isPublished: true },
        listedInDirectory: null,
        ...actions,
      }),
    ));
    hrefs = [...host.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/t/test/d/d1/standings');
    expect(hrefs).toContain('/board/test');
  });
});

it('keeps print footer and S02 visual polish rules in OrganizerFlowShell.module.css', () => {
  const css = readFileSync('src/app/(app)/t/[id]/OrganizerFlowShell.module.css', 'utf8');
  expect(css).toContain('.siteFooter');
  expect(css).toMatch(/@media print[\s\S]*\.siteFooter[\s\S]*display:\s*none/);
  expect(css).toMatch(/\.incompleteHint\s*\{[^}]*color:\s*var\(--text\)/);
  expect(css).toMatch(/@media\s*\(max-width:\s*1120px\)[\s\S]*\.divisionRail:not\(\.divisionRailCollapsed\)\s*\{\s*width:\s*248px/);
  expect(css).toMatch(/\.divisionRailCollapsed\s+\.railHeader\s*\{[^}]*justify-content:\s*center/);
  expect(css).toMatch(/\.divisionRailCollapsed\s+\.railRow\s*\{[^}]*align-items:\s*center[^}]*text-align:\s*center/);
  expect(css).toMatch(/\.divisionRailCollapsed\s+\.railRow\s+\.dot\s*\{[^}]*align-self:\s*center/);
  expect(css).toMatch(/\.divisionRailCollapsed\s+\.railName\s*\{[^}]*text-align:\s*center/);
});
