// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('@/app/(app)/t/[id]/publish/actions', () => ({ postAnnouncement: vi.fn(), deleteAnnouncement: vi.fn() }));
import { Announcements, type AnnouncementActions } from '@/app/(board)/board/[id]/Announcements';
import { StageFinished, useFinishedPrompts } from '@/app/(board)/board/[id]/StageFinished';
import { noticeDraft, noticeFixture } from '@/app/style-check/board/notice-fixture';
import type { StageList } from './ops-model';
import { ANNOUNCEMENT_DAILY_LIMIT } from './announcements';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement; let root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); sessionStorage.clear(); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });
const label = (button: HTMLButtonElement) => button.getAttribute('aria-label') ?? button.textContent;
const click = async (text: string) => { const buttons = [...host.querySelectorAll('button')]; const button = buttons.reverse().find((b) => label(b) === text)!; expect(button).toBeTruthy(); await act(async () => button.click()); };
const actions = (): AnnouncementActions => ({ postAnnouncement: vi.fn(async () => ({ error: null, savedAt: 1 })), deleteAnnouncement: vi.fn(async () => ({ error: null, savedAt: 1 })) });
async function mount(calls: AnnouncementActions, board = '193', offline = false, now = Date.parse('2026-11-12T10:42:00+08:00')) {
  const fixture = noticeFixture(board)!; const refresh = vi.fn(); const close = vi.fn();
  await act(async () => root.render(createElement(Announcements, { tournamentId: 'test', items: fixture.ops!.announcements!, now, offline, actions: calls, initialUi: fixture.initialUi?.announcement, onClose: close, onRefresh: refresh })));
  return { refresh, close };
}
it('confirms post with tournament/body/UUID; locks all buttons and fields while posting', async () => {
  const calls = actions(); let finish!: (r: { error: null; savedAt: number }) => void;
  calls.postAnnouncement = vi.fn(() => new Promise<{ error: null; savedAt: number }>((resolve) => { finish = resolve; }));
  const { refresh } = await mount(calls); await click('發布');
  expect(calls.postAnnouncement).not.toHaveBeenCalled(); await click('確定發布');
  const form = vi.mocked(calls.postAnnouncement).mock.calls[0][1];
  expect(Object.fromEntries(form)).toMatchObject({ tournamentId: 'test', body: noticeDraft });
  expect(form.get('clientKey')).toMatch(/^[\da-f-]{36}$/);
  expect([...host.querySelectorAll('button')].every((b) => b.disabled)).toBe(true);
  expect(host.querySelector('textarea')?.disabled).toBe(true);
  await act(async () => finish({ error: null, savedAt: 1 }));
  expect(host.querySelector('[role=alertdialog]')).toBeNull(); expect(host.querySelector('textarea')?.value).toBe(''); expect(refresh).toHaveBeenCalledOnce();
});
it('deletes only the confirmed ID and preserves the draft', async () => {
  const calls = actions(); const { refresh } = await mount(calls, '195'); await click('刪除');
  expect(Object.fromEntries(vi.mocked(calls.deleteAnnouncement).mock.calls[0][1])).toEqual({ tournamentId: 'test', announcementId: 'notice-2' });
  expect(host.querySelector('textarea')?.value).toBe(noticeDraft); expect(refresh).toHaveBeenCalledOnce();
});
it('opens confirmation from the named trash icon and returns focus on cancellation', async () => {
  const calls = actions();
  await mount(calls);
  const trigger = host.querySelector<HTMLButtonElement>('li button[aria-label="刪除"]')!;
  expect(trigger.textContent).toBe('');
  expect(trigger.querySelector('svg.lucide-trash-2')?.getAttribute('width')).toBe('18');
  trigger.focus();
  await act(async () => trigger.click());
  expect(host.querySelector('[role=alertdialog]')?.getAttribute('aria-label')).toBe('刪除這則公告？');
  expect(calls.deleteAnnouncement).not.toHaveBeenCalled();
  await click('返回');
  expect(document.activeElement).toBe(trigger);
});
it('shows exact errors, retains clientKey on retry, and does not refresh failures', async () => {
  const calls = actions(); calls.postAnnouncement = vi.fn(async () => ({ error: '測試原文', savedAt: null }));
  const { refresh } = await mount(calls); await click('發布'); await click('確定發布');
  expect(host.querySelector('[role=alert]')?.textContent).toBe('測試原文'); await click('確定發布');
  expect(vi.mocked(calls.postAnnouncement).mock.calls[0][1].get('clientKey')).toBe(vi.mocked(calls.postAnnouncement).mock.calls[1][1].get('clientKey'));
  expect(refresh).not.toHaveBeenCalled();
});
it('persists daily_limit across close/reopen and clears at Taipei midnight', async () => {
  const calls = actions(); calls.postAnnouncement = vi.fn(async () => ({ error: ANNOUNCEMENT_DAILY_LIMIT, savedAt: null }));
  await mount(calls); await click('發布'); await click('確定發布');
  expect(host.textContent).toContain('今天的 10 則已用完'); expect(host.querySelector('textarea')?.disabled).toBe(true);
  await act(async () => root.render(null)); await mount(actions()); expect(host.querySelector('textarea')?.disabled).toBe(true);
  await act(async () => root.render(null)); await mount(actions(), '193', false, Date.parse('2026-11-13T00:00:00+08:00'));
  expect(host.querySelector('textarea')?.disabled).toBe(false); expect(sessionStorage.getItem('board-announcement-limit:test')).toBeNull();
});
it('clears daily_limit after a successful delete (state and sessionStorage)', async () => {
  const calls = actions(); calls.postAnnouncement = vi.fn(async () => ({ error: ANNOUNCEMENT_DAILY_LIMIT, savedAt: null }));
  await mount(calls); await click('發布'); await click('確定發布');
  expect(sessionStorage.getItem('board-announcement-limit:test')).toBe('2026-11-12');
  expect(host.querySelector('textarea')?.disabled).toBe(true);
  expect(host.querySelector('[role=alertdialog] [role=alert]')?.textContent).toBe(ANNOUNCEMENT_DAILY_LIMIT);
  await click('返回');
  await click('刪除'); await click('刪除');
  expect(calls.deleteAnnouncement).toHaveBeenCalledOnce();
  expect(host.querySelector('textarea')?.disabled).toBe(false);
  expect(sessionStorage.getItem('board-announcement-limit:test')).toBeNull();
  await act(async () => root.render(null)); await mount(actions());
  expect(host.querySelector('textarea')?.disabled).toBe(false);
});
it('disables publish and delete offline, including a previously open confirmation', async () => {
  const calls = actions(); await mount(calls, '194', true); await click('確定發布');
  expect(calls.postAnnouncement).not.toHaveBeenCalled();
  expect([...host.querySelectorAll('button')].filter((b) => ['發布', '刪除', '確定發布'].includes(label(b)!)).every((b) => b.disabled)).toBe(true);
});
it('dismisses confirmation without dispatch, and full quota still permits deleting', async () => {
  const calls = actions(); await mount(calls, '194'); await click('返回'); expect(calls.postAnnouncement).not.toHaveBeenCalled();
  await act(async () => root.render(null)); await mount(calls, '196');
  expect([...host.querySelectorAll('button')].find((b) => b.textContent === '發布')?.disabled).toBe(true);
  expect([...host.querySelectorAll('button')].filter((b) => label(b) === '刪除').every((b) => !b.disabled)).toBe(true);
});
function PromptHarness({ list, blocked }: { list: StageList; blocked: boolean }) {
  const { prompt, dismiss } = useFinishedPrompts(list, 'test', blocked);
  return prompt ? createElement(StageFinished, { prompt, onClose: dismiss, onGo: dismiss }) : null;
}
it('queues multiple transitions while blocked, shows once per stage/round, never prompts initial done data', async () => {
  const fixture = noticeFixture('261')!.ops!.list;
  const base = { ...fixture, stages: fixture.stages.slice(0, 2).map((row) => ({ ...row, state: 'playing' as const, submitted: false, nextStageId: 'next', nextRound: null })) };
  const done = { ...base, stages: base.stages.map((row) => ({ ...row, state: 'done' as const })) };
  const render = async (list: StageList, blocked: boolean) => act(async () => root.render(createElement(PromptHarness, { list, blocked })));
  await render(done, false); expect(host.querySelector('[role=dialog]')).toBeNull();
  await render(base, true); await render(done, true); expect(host.querySelector('[role=dialog]')).toBeNull();
  await render(done, false); expect(host.querySelector('[role=dialog]')).not.toBeNull(); await click('前往晉級處理');
  expect(host.querySelector('[role=dialog]')).not.toBeNull(); await click('前往晉級處理'); expect(host.querySelector('[role=dialog]')).toBeNull();
  await render(base, false); await render(done, false); expect(host.querySelector('[role=dialog]')).toBeNull();
});
it('Swiss prompt navigates via callback only and never draws directly', async () => {
  const go = vi.fn(); const close = vi.fn(); const prompt = noticeFixture('268')!.initialUi!.finished!;
  await act(async () => root.render(createElement(StageFinished, { prompt, onGo: go, onClose: close })));
  await click('抽第 4 輪'); expect(go).toHaveBeenCalledOnce(); expect(close).not.toHaveBeenCalled();
});
it('deduplicates a Swiss round across remounts but permits the next completed round', async () => {
  const fixture = noticeFixture('268')!.ops!.list;
  const row = fixture.stages.find((entry) => entry.stageId === 'swiss')!;
  const list = (round: number | null): StageList => ({ today: fixture.today, stages: [{ ...row, state: 'playing', submitted: false, nextStageId: null, nextRound: round === null ? null : round + 1, finishedRound: round }] });
  const render = async (state: StageList) => act(async () => root.render(createElement(PromptHarness, { list: state, blocked: false })));
  await render(list(null)); await render(list(3)); await click('抽第 4 輪');
  await act(async () => root.render(null)); await render(list(null)); await render(list(3)); expect(host.querySelector('[role=dialog]')).toBeNull();
  await render(list(4)); expect(host.textContent).toContain('第 4 輪打完'); await click('抽第 5 輪');
});
it('reports transport loss through the existing board offline state and unlocks after settling', async () => {
  const calls = actions(); calls.postAnnouncement = vi.fn(async () => { throw new Error('transport'); });
  const offline = vi.fn(); const fixture = noticeFixture('194')!;
  await act(async () => root.render(createElement(Announcements, { tournamentId: 'test', items: fixture.ops!.announcements!, now: fixture.data!.renderedAt, offline: false, actions: calls, initialUi: fixture.initialUi?.announcement, onClose: vi.fn(), onRefresh: vi.fn(), onOffline: offline })));
  await click('確定發布'); expect(offline).toHaveBeenCalledOnce(); expect(host.querySelector('[aria-busy=true]')).toBeNull();
});
it('closes the top dialog by backdrop or Escape and traps keyboard focus', async () => {
  const { close } = await mount(actions());
  const dialog = host.querySelector('[role=dialog]')!;
  await act(async () => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(host.querySelector('button'));
  await act(async () => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(close).toHaveBeenCalledOnce();
  await act(async () => host.querySelector('[class*=host]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  expect(close).toHaveBeenCalledTimes(2);
});

it('undo closes a finished prompt and permits the same stage to finish again', async () => {
  const fixture = noticeFixture('261')!.ops!.list;
  const base = { ...fixture, stages: fixture.stages.slice(0, 1).map((row) => ({ ...row, state: 'playing' as const, submitted: false, nextStageId: 'next', nextRound: null })) };
  const done = { ...base, stages: base.stages.map((row) => ({ ...row, state: 'done' as const })) };
  function Harness({ list }: { list: StageList }) {
    const finished = useFinishedPrompts(list, 'undo-test', false);
    return createElement('div', null, createElement('button', { onClick: () => finished.reopened(base.stages[0].stageId) }, 'undo'), finished.prompt ? createElement(StageFinished, { prompt: finished.prompt, onClose: finished.dismiss, onGo: finished.dismiss }) : null);
  }
  const render = async (list: StageList) => act(async () => root.render(createElement(Harness, { list })));
  await render(base); await render(done); expect(host.querySelector('[role=dialog]')).not.toBeNull();
  await click('undo'); expect(host.querySelector('[role=dialog]')).toBeNull();
  await render(base); await render(done); expect(host.querySelector('[role=dialog]')).not.toBeNull();
});

it.each(['194', '195'])('keeps confirmation button styling owned by notices CSS (%s)', async (board) => {
  await mount(actions(), board, true);
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('[role=alertdialog] button')];
  const submit = buttons.at(-1)!;
  expect(submit.disabled).toBe(true);
  // DS inline font/background/opacity used to override the original normal
  // weight and opaque n-200 disabled treatment from notices.module.css.
  expect(submit.getAttribute('style')).toBeNull();
  expect(buttons[0].getAttribute('style')).toBeNull();
});
it('delays the publish spinner by 150ms and keeps it for at least 300ms on failure', async () => {
  vi.useFakeTimers();
  let finish!: (result: { error: string; savedAt: null }) => void;
  const calls = actions();
  calls.postAnnouncement = vi.fn(() => new Promise<{ error: string; savedAt: null }>((resolve) => { finish = resolve; }));
  await mount(calls, '194'); await click('確定發布');
  const submit = [...host.querySelectorAll<HTMLButtonElement>('[role=alertdialog] button')].at(-1)!;
  expect(submit.querySelector('svg')).toBeNull();
  await act(async () => vi.advanceTimersByTime(149));
  expect(submit.querySelector('svg')).toBeNull();
  await act(async () => vi.advanceTimersByTime(1));
  expect(submit.getAttribute('aria-busy')).toBe('true');
  expect(submit.querySelector('svg')).not.toBeNull();
  expect(submit.textContent).toBe('確定發布');
  await act(async () => finish({ error: '測試失敗', savedAt: null }));
  await act(async () => vi.advanceTimersByTime(299));
  expect(submit.querySelector('svg')).not.toBeNull();
  await act(async () => vi.advanceTimersByTime(1));
  expect(submit.querySelector('svg')).toBeNull();
});
it('B4 highlights only new announcements and dims the confirmed row until refresh', async () => {
  const styles = await import('@/app/(board)/board/[id]/notices.module.css');
  const fixture = noticeFixture('195')!;
  const initial = fixture.ops!.announcements!;
  let finish!: (result: { error: null; savedAt: number }) => void;
  const calls = actions();
  calls.deleteAnnouncement = vi.fn(() => new Promise<{ error: null; savedAt: number }>((resolve) => { finish = resolve; }));
  const props = { tournamentId: 'test', now: Date.parse('2026-11-12T10:42:00+08:00'), offline: false, actions: calls, onClose: vi.fn(), onRefresh: vi.fn() };
  await act(async () => root.render(createElement(Announcements, { ...props, items: initial })));
  expect(host.querySelector(`.${styles.default.newAnnouncement}`)).toBeNull();
  const items = [...initial, { ...initial[0], id: 'new', body: 'New announcement' }];
  await act(async () => root.render(createElement(Announcements, { ...props, items })));
  const row = [...host.querySelectorAll('li')].find((li) => li.textContent?.includes('New announcement'))!;
  expect(row.classList.contains(styles.default.newAnnouncement)).toBe(true);
  await act(async () => row.querySelector('button')!.click());
  await click('刪除');
  expect(row.classList.contains(styles.default.deleting)).toBe(true);
  await act(async () => finish({ error: null, savedAt: 1 }));
  expect(props.onRefresh).toHaveBeenCalledOnce();
});

it.each([false, true])('waits for the announcement list to render before closing (delete=%s)', async (deleting) => {
  const { delayedBoardRefresh } = await import('./mutation-interaction-harness');
  vi.useFakeTimers();
  const calls = actions();
  const fixture = noticeFixture(deleting ? '195' : '194')!;
  const initial = fixture.ops!.announcements!;
  const freshItems = deleting ? initial.filter((item) => item.id !== 'notice-2') : [...initial, { id: 'new', body: '新公告', createdAt: new Date(fixture.data!.renderedAt).toISOString() }];
  const route = delayedBoardRefresh((fresh) => createElement(Announcements, {
    tournamentId: 'test', items: fresh ? freshItems : initial, now: fixture.data!.renderedAt, offline: false, actions: calls,
    initialUi: fixture.initialUi?.announcement, onClose: vi.fn(), onRefresh: () => route.refresh(),
  }));
  await act(async () => root.render(createElement(route.BoardUnderTest)));
  await click(deleting ? '刪除' : '確定發布');
  await act(async () => vi.advanceTimersByTime(150));
  const confirm = host.querySelector<HTMLElement>('[role=alertdialog]')!;
  expect(confirm.getAttribute('aria-busy')).toBe('true');
  const submit = [...confirm.querySelectorAll<HTMLButtonElement>('button')].at(-1)!;
  expect(submit.disabled).toBe(true);
  expect(submit.querySelector('.lucide-loader-circle')).not.toBeNull();
  await act(async () => confirm.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })));
  expect(host.querySelector('[role=alertdialog]')).toBe(confirm);
  await act(async () => route.finish());
  expect(host.querySelector('[role=alertdialog]')).toBeNull();
  expect(host.textContent).toContain(deleting ? freshItems[0].body : '新公告');
  if (deleting) expect(host.textContent).not.toContain(initial.find((item) => item.id === 'notice-2')?.body);
});

it('dismisses the successful confirmation and retries the refresh after 10 seconds', async () => {
  const { delayedBoardRefresh } = await import('./mutation-interaction-harness');
  vi.useFakeTimers();
  const fixture = noticeFixture('194')!;
  const refresh = vi.fn(() => route.refresh());
  const route = delayedBoardRefresh(() => createElement(Announcements, {
    tournamentId: 'test', items: fixture.ops!.announcements!, now: fixture.data!.renderedAt, offline: false, actions: actions(),
    initialUi: fixture.initialUi?.announcement, onClose: vi.fn(), onRefresh: refresh,
  }));
  await act(async () => root.render(createElement(route.BoardUnderTest)));
  await click('確定發布');
  await act(async () => vi.advanceTimersByTime(9_999));
  expect(host.querySelector('[role=alertdialog]')).not.toBeNull();
  expect(refresh).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTime(1));
  expect(host.querySelector('[role=alertdialog]')).toBeNull();
  expect(refresh).toHaveBeenCalledTimes(2);
  await act(async () => route.finish());
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('disables confirmation header close while posting and closes via close button when idle', async () => {
  const calls = actions(); let finish!: (r: { error: null; savedAt: number }) => void;
  calls.postAnnouncement = vi.fn(() => new Promise<{ error: null; savedAt: number }>((resolve) => { finish = resolve; }));
  await mount(calls, '194');
  const confirmClose = () => host.querySelector<HTMLButtonElement>('[role=alertdialog] button[aria-label="關閉"]')!;
  expect(confirmClose().disabled).toBe(false);
  await act(async () => confirmClose().click());
  expect(host.querySelector('[role=alertdialog]')).toBeNull();
  await click('發布');
  expect(confirmClose().disabled).toBe(false);
  await click('確定發布');
  expect(confirmClose().disabled).toBe(true);
  await act(async () => finish({ error: null, savedAt: 1 }));
});

it('restores focus to an external trigger button after BoardDialog unmounts (inert cleared first)', async () => {
  const outer = document.createElement('button');
  outer.textContent = '外部按鈕';
  document.body.append(outer);
  const origFocus = outer.focus.bind(outer);
  vi.spyOn(outer, 'focus').mockImplementation(() => { if (!outer.inert) origFocus(); });
  origFocus();
  expect(document.activeElement).toBe(outer);
  const calls = actions();
  await mount(calls, '193');
  expect(outer.inert).toBe(true);
  await act(async () => root.render(null));
  expect(Boolean(outer.inert)).toBe(false);
  expect(document.activeElement).toBe(outer);
  outer.remove();
});
