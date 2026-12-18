// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { boardFixture, fixtureNow } from '@/app/style-check/board/fixture';
import { scoreFeedback, SCORE_FEEDBACK_MS } from './score-feedback';
import type { BoardData } from './model';
const mocks = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/ui/server-clock', () => ({ observeServerTime: vi.fn(), getServerNow: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/app/(app)/t/[id]/scoring/actions', () => ({ saveScore: mocks.save, setMatchStart: vi.fn(), forfeitMatch: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/actions', () => ({ applyCalls: vi.fn(), setCourtDisabled: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/CourtFire', () => ({ CourtFire: () => null }));
vi.mock('@/app/(board)/board/[id]/OpsTab', () => ({ OpsTab: () => null }));
vi.mock('@/app/(board)/board/[id]/InfoTab', () => ({ InfoTab: () => null }));
vi.mock('@/app/(board)/board/[id]/Announcements', () => ({ Announcements: () => null }));
import { Board } from '@/app/(board)/board/[id]/Board';
import styles from '@/app/(board)/board/[id]/board.module.css';
import { readFileSync } from 'node:fs';
const boardCss = readFileSync('src/app/(board)/board/[id]/board.module.css', 'utf8');
let host: HTMLDivElement; let root: Root;
const base = boardFixture(16);
const live = base.matches.find((match) => match.boardStatus === 'lv')!;
async function render(data: BoardData, feedback = false) {
  await act(async () => root.render(createElement(Board, { data, tournamentId: base.tournamentId, features: { announce: false, courtDisable: false }, previewOnly: true,
    initialUi: feedback ? { feedback: [scoreFeedback(live, 13, 7, fixtureNow, base.revision)] } : undefined,
    scoreActions: { saveScore: mocks.save, forfeitMatch: vi.fn() } })));
}
const row = () => host.querySelector(`[data-match="${live.id}"]`)!;
const paint = () => host.querySelector(`[data-court="${live.court}"] .${styles.courtSweep}`);
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  mocks.save.mockReset().mockResolvedValue({ error: null, savedAt: 1 });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });
it('only highlights the schedule on remote changes and restarts on another change to the same row', async () => {
  await render(base); expect(host.querySelector(`.${styles.pollHighlight}`)).toBeNull();
  const changed = { ...base, matches: base.matches.map((match) => match.id === live.id ? { ...match, scoreA: 4 } : match) };
  await render(changed);
  const first = row().querySelector(`.${styles.pollHighlight}`);
  expect(first).not.toBeNull(); expect(host.querySelector(`[data-court] .${styles.pollHighlight}`)).toBeNull();
  await render({ ...changed, matches: changed.matches.map((match) => match.id === live.id ? { ...match, scoreA: 5 } : match) });
  expect(row().querySelector(`.${styles.pollHighlight}`)).not.toBe(first);
  await render({ ...changed, matches: changed.matches.map((match) => match.id === live.id ? { ...match, scoreA: 5 } : match) });
  expect(host.querySelector(`.${styles.pollHighlight}`)).toBeNull();
});
it.each([false, true])('excludes a local score even when the write fails=%s', async (fails) => {
  if (fails) mocks.save.mockResolvedValue({ error: 'failed', savedAt: null });
  await render(base);
  await act(async () => (row() as HTMLElement).click());
  const groups = [...document.querySelectorAll('[data-score-keys]')];
  await act(async () => { (groups[0].querySelectorAll('button')[13] as HTMLButtonElement).click(); (groups[1].querySelectorAll('button')[7] as HTMLButtonElement).click(); });
  const save = [...document.querySelectorAll('button')].find((button) => button.textContent === '儲存比分')!;
  expect(save).toBeTruthy();
  await act(async () => save.click());
  expect(mocks.save).toHaveBeenCalledOnce();
  await render({ ...base, revision: base.revision + 1, matches: base.matches.map((match) => match.id === live.id ? { ...match, scoreA: 12 } : match) });
  expect(host.querySelector(`.${styles.pollHighlight}`)).toBeNull();
});
it('retains the same paint element through saved feedback expiry and keeps a stable countdown', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  vi.setSystemTime(fixtureNow);
  const saved = scoreFeedback(live, 13, 7, fixtureNow, base.revision);
  await render({ ...base, revision: base.revision + 1, matches: base.matches.map((match) => match.id === live.id ? saved.match : match) }, true);
  const court = host.querySelector(`[data-court="${live.court}"]`)!;
  const bar = court.querySelector(`.${styles.savedCountdown}`) as HTMLElement;
  expect(bar.style.animationDuration).toBe(`${SCORE_FEEDBACK_MS}ms`);
  const savedPaint = paint();
  const underlyingPaint = court.querySelector(`.${styles.courtPaint}`);
  expect(savedPaint).not.toBeNull();
  await act(async () => vi.advanceTimersByTime(1_000));
  expect(court.querySelector(`.${styles.savedCountdown}`)).toBe(bar);
  expect(bar.style.animationDelay).toBe('0ms');
  await act(async () => vi.advanceTimersByTime(4_000));
  expect(host.querySelector(`[data-court="${live.court}"]`)).toBe(court);
  expect(court.querySelector(`.${styles.savedCountdown}`)).toBeNull();
  expect(paint()).not.toBe(savedPaint);
  expect(court.querySelector(`.${styles.courtPaint}`)).toBe(underlyingPaint);
});

it('keeps saved feedback when a disabled court is clicked, but clears it on an enabled court', async () => {
  vi.useFakeTimers(); vi.setSystemTime(fixtureNow);
  const saved = scoreFeedback(live, 13, 7, fixtureNow, base.revision);
  await render({ ...base, matches: base.matches.map((match) => match.id === live.id ? saved.match : match),
    courts: base.courts.map((court) => ({ ...court, disabled: court.courtNo === 11 })) }, true);
  const disabled = host.querySelector<HTMLElement>('[data-court="11"]')!;
  expect(disabled.getAttribute('aria-disabled')).toBe('true');
  // Apply the real :active rule's selector without the transient pseudo-state
  // so a div cannot accidentally pass the old :not(:disabled) guard.
  const activeSelector = boardCss.match(/([^{}]+):active\s*\{\s*filter: brightness\(\.92\)/)![1]
    .replace(/\/\*[\s\S]*?\*\//g, '').trim().replace(/\.board/g, `.${styles.board}`).replace(/\.court/g, `.${styles.court}`);
  expect(disabled.matches(activeSelector)).toBe(false);
  expect(host.querySelector('[data-court="2"]')!.matches(activeSelector)).toBe(true);
  const cursorRule = boardCss.match(/\.court\[aria-disabled='true'\]\s*\{([^}]+)\}/)![1];
  const sheet = document.createElement('style');
  sheet.textContent = `.${styles.court}[aria-disabled='true'] { ${cursorRule} }`;
  document.head.append(sheet);
  try { expect(getComputedStyle(disabled).cursor).toBe('not-allowed'); }
  finally { sheet.remove(); }
  await act(async () => disabled.querySelector('b')!.click());
  await act(async () => vi.advanceTimersByTime(0));
  expect(host.querySelector('[data-feedback]')).not.toBeNull();
  expect(host.querySelector('[role=dialog]')).toBeNull();
  await act(async () => host.querySelector<HTMLElement>('[data-court="2"]')!.click());
  await act(async () => vi.advanceTimersByTime(0));
  expect(host.querySelector('[data-feedback]')).toBeNull();
});
it('B2/B3/B5 mounts menu motion, keeps a single rotating chevron and fades switched content', async () => {
  await render(base);
  const nav = host.querySelector('nav[aria-label="主控板分頁"]')!;
  expect(nav.querySelector(`.${styles.tabIndicator}`)).not.toBeNull();
  expect(nav.getAttribute('data-ready')).toBe('true');
  expect(host.querySelector('#board-entrances')?.classList.contains(styles.entrances)).toBe(true);
  const input = host.querySelector<HTMLInputElement>('input[aria-label="找隊伍"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, base.matches[0].teamA!);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  });
  expect(host.querySelector(`.${styles.searchResults}`)?.classList.contains(styles.menuEnter)).toBe(true);
  const arrow = host.querySelector(`.${styles.timeChevron}`)!;
  expect(arrow).not.toBeNull();
  const group = arrow.closest('button')!;
  expect(group.querySelectorAll('svg')).toHaveLength(1);
  const expanded = group.getAttribute('aria-expanded');
  await act(async () => group.click());
  expect(group.getAttribute('aria-expanded')).not.toBe(expanded);
  expect(group.querySelector(`.${styles.timeChevron}`)).toBe(arrow);
  await act(async () => [...nav.querySelectorAll('button')].find((b) => b.textContent === '資訊')!.click());
  // The live panel stays mounted while hidden; its entry class is enabled on switches.
  expect(host.querySelector('section[aria-label="場地"]')?.classList.contains(styles.tabContent)).toBe(true);
});
