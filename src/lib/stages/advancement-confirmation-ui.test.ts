// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const advance = vi.hoisted(() => vi.fn());
const preview = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/t/[id]/standings/actions', () => ({
  advanceToNextStage: advance, withdrawAdvancement: vi.fn(), previewSeatReuse: preview,
}));
vi.mock('@/app/(app)/t/[id]/standings/AdvancementOverrideDialog', () => ({
  AdvancementOverrideDialog: () => null, RevertOverrideDialog: () => null,
}));
import { advancementSeatMismatch } from './advancement-seat-mismatch';
import { seatMismatchFixture } from './advancement-seat-mismatch-fixture';
import feedback from '@/app/(app)/feedback.module.css';
import { AdvancePanel } from '@/app/(app)/t/[id]/standings/AdvancePanel';

const props: ComponentProps<typeof AdvancePanel> = {
  tournamentId: 'tournament', divisionId: 'division', stageId: 'source',
  stageName: '預賽', nextStageName: '決賽', advanceCount: 2,
  qualified: [], openPlaces: 0, contenders: [], blockedReason: null,
};
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  advance.mockReset();
  preview.mockReset();
  preview.mockResolvedValue({ error: null, kind: 'none', reason: null, swaps: [], seatPlanKey: null });
  advance.mockResolvedValue({ error: null, savedAt: 123, advanced: 2 });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function render(overrides: Partial<typeof props> = {}) {
  await act(async () => root.render(createElement(AdvancePanel, { ...props, ...overrides })));
}
function button(label: string) {
  return [...document.querySelectorAll('button')].find((node) => node.textContent === label);
}

describe('advancement confirmation', () => {
  it('asks before sending, cancels without sending, and submits the original form once on confirmation', async () => {
    await render();
    const trigger = button('送出晉級名單')!;
    trigger.focus();
    await act(async () => trigger.click());
    expect(document.activeElement).toBe(host.querySelector('button[aria-label="關閉"]'));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('送出晉級名單？');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('2 隊會寫入決賽籤位。');
    expect(advance).not.toHaveBeenCalled();

    await act(async () => button('取消')!.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(advance).not.toHaveBeenCalled();

    await act(async () => button('送出晉級名單')!.click());
    await act(async () => button('送出')!.click());
    expect(advance).toHaveBeenCalledOnce();
    const submitted = advance.mock.calls[0][1] as FormData;
    expect([...submitted.entries()]).toEqual([
      ['tournamentId', 'tournament'], ['divisionId', 'division'], ['stageId', 'source'],
    ]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.textContent).toContain('2 隊已寫入決賽籤位。');
  });

  it('keeps unresolved places disabled and includes the selected team in the confirmed form', async () => {
    await render({ openPlaces: 1, contenders: [{ teamId: 'team-a', label: '甲隊' }] });
    expect(button('送出晉級名單')!.disabled).toBe(true);
    await act(async () => button('送出晉級名單')!.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(advance).not.toHaveBeenCalled();

    await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(button('送出晉級名單')!.disabled).toBe(false);
    await act(async () => button('送出晉級名單')!.click());
    expect(advance).not.toHaveBeenCalled();
    await act(async () => button('送出')!.click());
    expect(advance).toHaveBeenCalledOnce();
    expect((advance.mock.calls[0][1] as FormData).getAll('pick')).toEqual(['team-a']);
  });

  it('preserves the tie blocker and never opens or submits when blocked', async () => {
    await render({ blockedReason: 'A 組第 1 名還有並列未分出，請先記錄加賽結果。' });
    expect(button('送出晉級名單')!.disabled).toBe(true);
    expect(document.body.textContent).toContain('A 組第 1 名還有並列未分出，請先記錄加賽結果。');
    await act(async () => button('送出晉級名單')!.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(advance).not.toHaveBeenCalled();
  });

  it('prevents duplicate sends while the confirmed action is pending', async () => {
    let finish!: (state: { error: null; savedAt: number; advanced: number }) => void;
    advance.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    await render();
    await act(async () => button('送出晉級名單')!.click());
    await act(async () => button('送出')!.click());
    expect(button('處理中…')!.disabled).toBe(true);
    expect(button('取消')!.disabled).toBe(true);
    await act(async () => button('處理中…')!.click());
    expect(advance).toHaveBeenCalledOnce();
    await act(async () => finish({ error: null, savedAt: 123, advanced: 2 }));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('keeps an unsuccessful confirmation open with the server error', async () => {
    advance.mockResolvedValue({ error: '賽程已變更，請重新整理。', savedAt: null, advanced: 0 });
    await render();
    await act(async () => button('送出晉級名單')!.click());
    await act(async () => button('送出')!.click());
    expect(advance).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('賽程已變更，請重新整理。');
    expect(button('送出')!.disabled).toBe(false);
    await act(async () => button('取消')!.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(advance).toHaveBeenCalledOnce();
  });
});

describe('advancement reseating reminder', () => {
  it.each([
    { seatMismatch: true, withdrawalStarted: false, reminder: true },
    { seatMismatch: true, withdrawalStarted: true, reminder: false },
    { seatMismatch: false, withdrawalStarted: false, reminder: false },
    { seatMismatch: false, withdrawalStarted: true, reminder: false },
  ])('uses the existing mismatch and started flags: %j', async ({ reminder, ...flags }) => {
    await render({ ...flags, alreadyAdvanced: true });
    expect(button('送出晉級名單')!.disabled).toBe(false);
    await act(async () => button('送出晉級名單')!.click());
    const text = document.querySelector('[role="dialog"]')?.textContent ?? '';
    expect(text.includes('下一階段的對戰會照目前名次重排，和原本排好的不同。')).toBe(reminder);
    expect(text).toContain('2 隊會寫入決賽籤位。');
  });
});

it('does not show a reseating reminder for a random draw with swapped ranks', async () => {
  const fixture = seatMismatchFixture(); fixture.swap();
  fixture.target.config.pairingRule = 'draw-v1';
  const seatMismatch = advancementSeatMismatch(fixture.input()) === 'mismatch';
  await render({ seatMismatch, withdrawalStarted: false, alreadyAdvanced: true });
  await act(async () => button('送出晉級名單')!.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('下一階段的對戰會照目前名次重排，和原本排好的不同。');
});

it('does not animate an existing advancement but fades in a successful submission', async () => {
  await render({ alreadyAdvanced: true });
  expect(host.textContent).toContain('已全部晉級');
  expect(host.querySelector(`.${feedback.advanceIn}`)).toBeNull();
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
  await act(async () => button('送出晉級名單')!.click());
  await act(async () => button('送出')!.click());
  expect(host.querySelector(`.${feedback.advanceIn}`)?.textContent).toContain('已全部晉級');
});


it('U3 shows a missing-confirmation error once while the send dialog remains open', async () => {
  const error = '還有小組沒確認名次：A 組';
  advance.mockResolvedValue({ error, savedAt: null, advanced: 0 });
  await render();
  await act(async () => button('送出晉級名單')!.click());
  await act(async () => button('送出')!.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(error);
  expect(document.body.textContent?.split(error)).toHaveLength(2);
  await act(async () => button('取消')!.click());
  expect(document.body.textContent?.split(error)).toHaveLength(2);
});

describe('withdrawn seat choices in the standings confirmation', () => {
  it('disables only confirmation until the preview returns and preserves picks', async () => {
    let done!: (value: unknown) => void;
    preview.mockImplementation(() => new Promise(resolve => { done = resolve; }));
    await render({ openPlaces: 1, contenders: [{ teamId: 'team-a', label: '甲隊' }] });
    await act(async () => document.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
    await act(async () => button('送出晉級名單')!.click());
    expect(button('送出')!.disabled).toBe(true);
    expect(button('取消')!.disabled).toBe(false);
    expect((preview.mock.calls[0][0] as FormData).getAll('pick')).toEqual(['team-a']);
    await act(async () => done({ error: null, kind: 'reuse', reason: null, swaps: [{ outTeam: '甲隊', inTeam: '乙隊' }], seatPlanKey: 'key' }));
    expect(button('送出')!.disabled).toBe(false);
    expect(document.body.textContent).toContain('甲隊 退出晉級名單，乙隊 接手原籤位');
    expect(document.querySelector<HTMLInputElement>('input[type=radio][value=reuse]')!.checked).toBe(true);
    await act(async () => button('送出')!.click());
    const form = advance.mock.calls[0][1] as FormData;
    expect(form.get('seatMode')).toBe('reuse'); expect(form.get('seatPlanKey')).toBe('key');
  });
  it('requires an explicit redraw choice after a blocked preview', async () => {
    preview.mockResolvedValue({ error: null, kind: 'blocked', reason: 'bye', swaps: [], seatPlanKey: 'blocked-key' });
    await render(); await act(async () => button('送出晉級名單')!.click());
    expect(document.querySelectorAll('input[type=radio]')).toHaveLength(1);
    expect(document.querySelector<HTMLInputElement>('input[type=radio]')!.checked).toBe(false);
    expect(button('送出')!.disabled).toBe(true);
    await act(async () => document.querySelector<HTMLInputElement>('input[type=radio]')!.click());
    expect(button('送出')!.disabled).toBe(false);
    await act(async () => button('送出')!.click());
    expect(Object.fromEntries(advance.mock.calls[0][1])).toMatchObject({ seatMode: 'redraw', seatPlanKey: 'blocked-key' });
  });
  it('shows a preview error and prevents submission while still allowing cancellation', async () => {
    preview.mockResolvedValue({ error: '預覽失敗原文', kind: 'none', reason: null, swaps: [], seatPlanKey: null });
    await render(); await act(async () => button('送出晉級名單')!.click());
    expect(button('送出')!.disabled).toBe(true); expect(button('取消')!.disabled).toBe(false);
    expect(document.querySelector('[role=dialog] [role=alert]')?.textContent).toContain('預覽失敗原文');
    await act(async () => button('送出')!.click()); expect(advance).not.toHaveBeenCalled();
  });
});
