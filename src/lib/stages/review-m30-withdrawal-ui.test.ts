import { ADVANCEMENT_SEAT_MISMATCH_PENDING, ADVANCEMENT_SEAT_MISMATCH_STARTED } from './advancement-seat-mismatch';
// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const withdrawal = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/t/[id]/standings/actions', () => ({
  advanceToNextStage: vi.fn(), withdrawAdvancement: withdrawal, previewSeatReuse: vi.fn(async () => ({ error: null, kind: 'none', reason: null, swaps: [], seatPlanKey: null })),
}));
vi.mock('@/app/(app)/t/[id]/standings/AdvancementOverrideDialog', () => ({
  AdvancementOverrideDialog: () => null, RevertOverrideDialog: () => null,
}));
import { AdvancePanel } from '@/app/(app)/t/[id]/standings/AdvancePanel';
import { withdrawalHasStarted, WITHDRAW_UNSUPPORTED } from './withdrawal-availability';
import type { StageRecord } from './types';
import { defaultStageConfig } from './config';

const props: ComponentProps<typeof AdvancePanel> = {
  tournamentId: 'tournament', divisionId: 'division', stageId: 'source',
  stageName: '預賽', nextStageName: '決賽', nextStageId: 'target',
  nextStageFormat: 'single_elim', scheduleRevision: 41, withdrawalStarted: false, alreadyAdvanced: true,
  advanceCount: 2, qualified: [], openPlaces: 0, contenders: [], blockedReason: null,
};
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  withdrawal.mockReset();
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
function stage(id: string, stageOrder: number, divisionId = 'division'): StageRecord {
  return { id, stageOrder, divisionId, name: id, format: 'single_elim',
    config: defaultStageConfig('single_elim'), status: 'draft' };
}
const stages = [stage('source', 1), stage('target', 2), stage('later', 3), stage('other', 3, 'other-division')];
const pendingMatch = { stageId: 'target', status: 'pending' as const, scoreA: null, scoreB: null,
  endScores: null, actualStartedAt: null };

describe('M30 withdrawal UI', () => {
  it.each([
    [true, false, true], [true, true, false], [false, false, false], [false, true, false],
  ])('submitted=%s started=%s shows button=%s', async (alreadyAdvanced, withdrawalStarted, visible) => {
    await render({ alreadyAdvanced, withdrawalStarted });
    expect(Boolean(button('撤回晉級'))).toBe(visible);
  });
  it.each(['round_robin', 'swiss', 'group_double_elim'] as const)('disables withdrawal for %s with the shared reason', async (nextStageFormat) => {
    await render({ nextStageFormat });
    expect(button('撤回晉級')?.disabled).toBe(true);
    expect(document.body.textContent).toContain(WITHDRAW_UNSUPPORTED);
    await act(async () => button('撤回晉級')!.click());
    expect(button('撤回')).toBeUndefined();
    expect(withdrawal).not.toHaveBeenCalled();
  });
  it.each(['single_elim', 'double_elim'] as const)('enables withdrawal for %s without a draw prop', async (nextStageFormat) => {
    await render({ nextStageFormat });
    expect(button('撤回晉級')?.disabled).toBe(false);
    expect(document.body.textContent).not.toContain(WITHDRAW_UNSUPPORTED);
  });
  it('opens the existing confirmation, carries the rendered revision and cancels', async () => {
    await render();
    await act(async () => button('撤回晉級')!.click());
    expect(document.body.textContent).toContain('撤回晉級？');
    expect(document.body.textContent).toContain('下一階段的名單與抽籤會清空，改完比分後需重新送出。');
    expect(document.body.textContent).not.toContain('強度 1 · 一般確認');
    const confirm = button('撤回')!;
    expect(confirm.type).toBe('submit');
    expect(confirm.form?.querySelector<HTMLInputElement>('[name="schedule_revision"]')?.value).toBe('41');
    expect(confirm.form?.querySelector<HTMLInputElement>('[name="stageId"]')?.value).toBe('target');
    await act(async () => button('取消')!.click());
    expect(button('撤回')).toBeUndefined();
    expect(button('撤回晉級')).toBeDefined();
  });
  it('submits the confirmed form revision and closes on success', async () => {
    withdrawal.mockResolvedValue({ error: null, savedAt: 123, advanced: 0 });
    await render();
    await act(async () => button('撤回晉級')!.click());
    await act(async () => button('撤回')!.click());
    expect(withdrawal).toHaveBeenCalledOnce();
    const submitted = withdrawal.mock.calls[0][1] as FormData;
    expect(submitted.get('schedule_revision')).toBe('41');
    expect(submitted.get('stageId')).toBe('target');
    expect(button('撤回')).toBeUndefined();
  });
  it('keeps the dialog open and displays an action error', async () => {
    withdrawal.mockResolvedValue({ error: '賽程已變更，請重新整理。', savedAt: null, advanced: 0 });
    await render();
    await act(async () => button('撤回晉級')!.click());
    await act(async () => button('撤回')!.click());
    expect(button('撤回')).toBeDefined();
    expect(document.body.textContent).toContain('賽程已變更，請重新整理。');
  });
  it.each([
    { status: 'playing' as const }, { status: 'done' as const },
    { scoreA: 0 }, { scoreB: 0 }, { endScores: [] },
    { actualStartedAt: '2026-10-29T01:00:00Z' },
  ])('one started match hides withdrawal: %j', async (changed) => {
    const started = withdrawalHasStarted(stages, [pendingMatch, { ...pendingMatch, ...changed }], stages[1]);
    expect(started).toBe(true);
    await render({ withdrawalStarted: started });
    expect(button('撤回晉級')).toBeUndefined();
  });
  it('allows an empty or all-pending schedule', () => {
    expect(withdrawalHasStarted(stages, [], stages[1])).toBe(false);
    expect(withdrawalHasStarted(stages, [pendingMatch], stages[1])).toBe(false);
  });
  it('includes later stages, excludes source stages and other divisions', () => {
    const played = { ...pendingMatch, scoreA: 0 };
    expect(withdrawalHasStarted(stages, [{ ...played, stageId: 'later' }], stages[1])).toBe(true);
    expect(withdrawalHasStarted(stages, [
      { ...played, stageId: 'source' }, { ...played, stageId: 'other' },
    ], stages[1])).toBe(false);
  });
});

it.each([false, true])('shows the shared mismatch note beside existing actions: started=%s', async (withdrawalStarted) => {
  await render({ seatMismatch: true, withdrawalStarted });
  expect(document.body.textContent).toContain(withdrawalStarted ? ADVANCEMENT_SEAT_MISMATCH_STARTED : ADVANCEMENT_SEAT_MISMATCH_PENDING);
  expect(document.body.textContent).not.toContain(withdrawalStarted ? ADVANCEMENT_SEAT_MISMATCH_PENDING : ADVANCEMENT_SEAT_MISMATCH_STARTED);
  expect(document.body.textContent).not.toContain('接收階段已有比賽開打，不能撤回。');
  expect(Boolean(button('撤回晉級'))).toBe(!withdrawalStarted);
});
it('does not show a mismatch note before submission or when seats agree', async () => {
  await render({ seatMismatch: true, alreadyAdvanced: false });
  expect(document.body.textContent).not.toContain(ADVANCEMENT_SEAT_MISMATCH_PENDING);
  await render({ seatMismatch: false });
  expect(document.body.textContent).not.toContain(ADVANCEMENT_SEAT_MISMATCH_PENDING);
});
