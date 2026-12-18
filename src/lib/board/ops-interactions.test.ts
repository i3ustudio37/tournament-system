// @vitest-environment jsdom
vi.mock('@/app/(board)/board/[id]/manual-ranking-actions', () => ({ setGroupManualRanking: vi.fn(), clearGroupManualRanking: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/confirmation-actions', () => ({ confirmGroup: vi.fn(), unconfirmGroup: vi.fn() }));
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/app/(app)/t/[id]/standings/actions', () => ({ advanceToNextStage: vi.fn(), withdrawAdvancement: vi.fn(), redrawAdvancement: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/override-actions', () => ({ recordAdvancementOverride: vi.fn(), revertAdvancementOverride: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/tie-actions', () => ({ recordTieResolution: vi.fn(), deleteTieResolution: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({ drawSwissRound: vi.fn(), withdrawSwissRound: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/preview-actions', () => ({ previewAdvancement: vi.fn() }));
import { OpsTab } from '@/app/(board)/board/[id]/OpsTab';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import { seedingTieFixture } from '@/lib/stages/tie-seeding-fixture';
import { organizerFixture } from './ops-fixture';
import { buildOpsView } from './ops-model';
import { OpsTieRecords } from '@/app/(board)/board/[id]/OpsTieRecords';
import { Advancement, DrawRoundDialog, opsScope, type OpsActions } from '@/app/(board)/board/[id]/OpsActions';
import { ADVANCEMENT_SEAT_MISMATCH_PENDING, ADVANCEMENT_SEAT_MISMATCH_STARTED } from '@/lib/stages/advancement-seat-mismatch';
import type { PreviewResult } from '@/lib/board/advancement-preview';
import { advancementFixture } from '@/app/style-check/board/adv-fixture';

let root: Root; let host: HTMLDivElement;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); HTMLElement.prototype.scrollTo = vi.fn(); mocks.refresh.mockReset(); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const click = async (element: Element | null) => { expect(element).not.toBeNull(); await act(async () => element!.dispatchEvent(new MouseEvent('click', { bubbles: true }))); };
function actions(): OpsActions {
  const mutation = () => vi.fn(async () => ({ error: null, savedAt: 1, advanced: 2 }));
  const tieMutation = () => vi.fn(async (_state, form: FormData) => ({ error: null, savedAt: 1, revision: Number(form.get('schedule_revision')) + 1 }));
  return { advanceToNextStage: mutation(), withdrawAdvancement: mutation(), redrawAdvancement: mutation(), recordAdvancementOverride: mutation(), revertAdvancementOverride: mutation(), recordTieResolution: tieMutation(), deleteTieResolution: tieMutation(), drawSwissRound: mutation(), previewAdvancement: vi.fn(async () => ({ error: null, random: false, fills: [] })) };
}
async function mount(board: string, calls: OpsActions) {
  const fixture = advancementFixture(board)!; const selected = fixture.ops.list.stages.find((s) => s.stageId === 'senior-rr')!;
  await act(async () => root.render(createElement(Advancement, { ops: fixture.ops, selected, tournamentId: 'tournament', revision: 42, onRank: vi.fn(), actions: calls })));
  return { fixture, selected };
}
function button(text: string) { return [...host.querySelectorAll('button')].find((b) => b.textContent === text) ?? null; }
it('uses source stage for send and receiving stage plus revision for withdrawal', async () => {
  const calls = actions(); const { selected } = await mount('219', calls);
  expect(Object.fromEntries(opsScope('tournament', selected, 42, true))).toMatchObject({ stageId: 'senior-final', schedule_revision: '42' });
  await click(button('送出晉級'));
  expect(calls.advanceToNextStage).toHaveBeenCalledOnce();
  const form = vi.mocked(calls.advanceToNextStage).mock.calls[0][1];
  expect(Object.fromEntries(form)).toMatchObject({ tournamentId: 'tournament', divisionId: '長青組', stageId: 'senior-rr', schedule_revision: '42' });
  expect(mocks.refresh).toHaveBeenCalledOnce();
  await act(async () => root.render(null)); await mount('220', calls);
  await click(button('撤回'));
  const formNode = host.querySelector('[role=dialog] form')!;
  await act(async () => formNode.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(vi.mocked(calls.withdrawAdvancement).mock.calls[0][1].get('stageId')).toBe('senior-final');
});
it('keeps all mutation buttons disabled until completion and shows the exact error', async () => {
  const calls = actions(); let resolve!: (value: { error: string; savedAt: null; advanced: number }) => void;
  calls.advanceToNextStage = vi.fn(() => new Promise<{ error: string; savedAt: null; advanced: number }>((done) => { resolve = done; }));
  await mount('219', calls); await click(button('送出晉級'));
  expect(button('送出晉級')?.disabled).toBe(true); expect(button('上一步')?.disabled).toBe(true);
  await act(async () => resolve({ error: '資料已更新，請重新整理後再試一次。', savedAt: null, advanced: 0 }));
  expect(host.querySelector('[role=alert]')?.textContent).toBe('資料已更新，請重新整理後再試一次。');
  expect(mocks.refresh).not.toHaveBeenCalled();
});
it('records a tie with its exact group, method and ordered team IDs', async () => {
  const calls = actions(); const { fixture, selected } = await mount('202', calls);
  await act(async () => root.render(createElement(OpsTieRecords, { ops: fixture.ops, selected, tournamentId: 'tournament', revision: 42, offline: false, actions: calls, groupNo: 0 })));
  await click(button('名次並列'));
  expect(host.querySelector('form h4')?.textContent).toBe('加賽結果');
  await click(button('抽籤'));
  expect(host.querySelector('form h4')?.textContent).toBe('抽籤結果');
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  const form = vi.mocked(calls.recordTieResolution).mock.calls[0][1];
  expect(form.get('stageId')).toBe('senior-rr'); expect(form.get('method')).toBe('lot'); expect(form.get('groupNo')).toBe(''); expect(form.get('scope')).toBe('group'); expect(form.getAll('order')).toEqual(['b', 'c']);
});

it.each([
  ['playoff', '加賽結果'],
  ['lot', '抽籤結果'],
] as const)('uses the stage rule %s in the board dialog and submission', async (end, label) => {
  const board = seedingTieFixture();
  const stage = board.stages[0];
  stage.config.tiebreakRule = `rr-v1:pr;end=${end}`;
  const { snapshot, ops } = organizerFixture(board);
  const view = buildOpsView(snapshot, ops);
  const selected = view.list.stages.find((row) => row.stageId === stage.id)!;
  const calls = actions();
  const render = (ops: typeof view, revision: number) => act(async () => root.render(createElement(OpsTieRecords, {
    ops, selected, tournamentId: board.tournament.id, revision, offline: false, actions: calls, groupNo: 0,
  })));
  const dialogTitle = () => {
    const labelId = host.querySelector('[role="dialog"]')?.getAttribute('aria-labelledby');
    return labelId && document.getElementById(labelId)?.textContent;
  };

  expect(view.standings[stage.id].tieEnd).toBe(end);
  await render(view, 42);
  await click(button('名次並列'));
  expect(dialogTitle()).toBe(`第 1 名並列 · ${label}`);
  expect(host.querySelector('[aria-label="並列紀錄方式"]')).toBeNull();
  expect(host.querySelector('form h4')).toBeNull();
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(vi.mocked(calls.recordTieResolution).mock.calls[0][1].get('method')).toBe(end);

  const refreshed = structuredClone(view);
  refreshed.advancement![stage.id].ties = [];
  await render(refreshed, 42);
  expect(dialogTitle()).toBe(`名次並列 · ${label}`);
});

it.each([
  ['playoff', '加賽結果'],
  ['lot', '抽籤結果'],
] as const)('names the group in the board dialog for a multi-group %s stage', async (end, label) => {
  const board = seedingTieFixture(2);
  const stage = board.stages[0];
  stage.config.tiebreakRule = `rr-v1:pr;end=${end}`;
  const { snapshot, ops } = organizerFixture(board);
  const view = buildOpsView(snapshot, ops);
  const selected = view.list.stages.find((row) => row.stageId === stage.id)!;
  await act(async () => root.render(createElement(OpsTieRecords, {
    ops: view, selected, tournamentId: board.tournament.id, revision: 42, offline: false, actions: actions(), groupNo: 1,
  })));
  await click(button('名次並列'));
  const titleId = host.querySelector('[role="dialog"]')?.getAttribute('aria-labelledby');
  expect(document.getElementById(titleId!)?.textContent).toBe(`A 組 第 1 名並列 · ${label}`);
});
it('R4-neon-06 disables and dims order selects offline and on saved steps', async () => {
  const { ops } = advancementFixture('202')!;
  const selected = ops.list.stages.find(stage => stage.stageId === 'senior-rr')!;
  const table = ops.standings[selected.stageId].tables[0];
  table.usedTieKeys = ['a|d'];
  ops.advancement![selected.stageId].records = [{
    id: 'saved', stageId: selected.stageId, groupNo: null, scope: 'group',
    method: 'lot', teamIds: ['a', 'd'], note: null, createdAt: '',
  }];
  const calls = actions();
  const render = async (offline: boolean) => act(async () => root.render(createElement(OpsTieRecords, {
    ops, selected, tournamentId: 'tournament', revision: 42, offline, actions: calls, groupNo: 0,
  })));
  const expectOrderSelects = (disabled: boolean) => {
    const selects = [...host.querySelectorAll<HTMLSelectElement>('select[name=order]')];
    expect(selects).toHaveLength(2);
    for (const select of selects) {
      expect(select.disabled).toBe(disabled);
      expect(select.parentElement?.style.opacity).toBe(disabled ? '0.5' : '1');
    }
  };

  await render(false);
  await click(button('名次並列'));
  expectOrderSelects(false);
  await render(true);
  expectOrderSelects(true);
  await render(false);
  expectOrderSelects(false);
  await click(host.querySelector('button:has([data-saved=true])'));
  expectOrderSelects(true);
});

it('locks withdrawal, redraw and adjustments after the receiving stage starts', async () => {
  const calls = actions(); const fixture = advancementFixture('220')!; const state = fixture.ops.advancement!['senior-rr'];
  state.withdraw.enabled = state.redraw.enabled = state.adjust.enabled = false; state.adjust.reason = '名次賽已有比賽開打，不能再調整或撤銷晉級名單。';
  await act(async () => root.render(createElement(Advancement, { ops: fixture.ops, selected: fixture.ops.list.stages.find((s) => s.stageId === 'senior-rr')!, tournamentId: 'tournament', revision: 42, onRank: vi.fn(), actions: calls })));
  for (const label of ['撤回', '重抽', '調整晉級名單']) expect(button(label)?.disabled).toBe(true);
  expect(host.textContent).toContain(state.adjust.reason);
});
it('R4-V8 blocks advancement changes and explains an offline connection', async () => {
  const calls = actions();
  const fixture = advancementFixture('220')!;
  const selected = fixture.ops.list.stages.find(stage => stage.stageId === 'senior-rr')!;
  const render = async (offline: boolean) => act(async () => root.render(createElement(Advancement, {
    ops: fixture.ops, selected, tournamentId: 'tournament', revision: 42, onRank: vi.fn(), actions: calls, offline,
  })));

  await render(false);
  for (const [entry, confirm] of [['撤回', '撤回'], ['重抽', '重抽晉級籤'], ['調整晉級名單', '確認調整並重新送出']]) {
    await click(button(entry));
    const dialog = host.querySelector('[role=dialog]')!;
    const submit = [...dialog.querySelectorAll('button')].find(control => control.textContent === confirm)!;
    expect(submit.disabled).toBe(false);
    await render(true);
    expect(submit.disabled).toBe(true);
    expect(dialog.querySelector('[role=status]')?.textContent).toBe('離線中');
    await act(async () => dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await click(button('取消'));
    expect(button('撤回')?.disabled).toBe(true);
    expect(button('重抽')?.disabled).toBe(true);
    expect(button('調整晉級名單')?.disabled).toBe(true);
    expect(host.querySelector('[role=status]')?.textContent).toBe('離線中');
    await render(false);
  }
  expect(calls.withdrawAdvancement).not.toHaveBeenCalled();
  expect(calls.redrawAdvancement).not.toHaveBeenCalled();
  expect(calls.recordAdvancementOverride).not.toHaveBeenCalled();
});

it('draw confirmation sends the same scope once, disables confirmation and navigates only on success', async () => {
  const calls = actions(); const onSuccess = vi.fn(); const fixture = advancementFixture('221')!; const selected = fixture.ops.list.stages.find((s) => s.stageId === 'swiss')!;
  await act(async () => root.render(createElement(DrawRoundDialog, { round: 4, selected, tournamentId: 'tournament', revision: 42, onClose: vi.fn(), onSuccess, actions: calls })));
  await click(button('確定')); expect(calls.drawSwissRound).toHaveBeenCalledOnce(); expect(onSuccess).toHaveBeenCalledOnce();
  expect(Object.fromEntries(vi.mocked(calls.drawSwissRound).mock.calls[0][1])).toMatchObject({ stageId: 'swiss', divisionId: '國小組', tournamentId: 'tournament' });
});

it('shows a persistent Swiss correction hint and submits only the confirmed round and revision', async () => {
  const calls = actions();
  const withdraw = vi.fn<NonNullable<OpsActions['withdrawSwissRound']>>()
    .mockResolvedValueOnce({ savedAt: null, error: '賽程已更新，請重新整理後再撤回。' })
    .mockResolvedValueOnce({ savedAt: 1, error: null });
  calls.withdrawSwissRound = withdraw;
  const { ops } = advancementFixture('221')!;
  const scope = ops.list.stages.find((row) => row.stageId === 'swiss')!;
  ops.rounds = { swiss: [
    { round: 2, state: 'playing', played: 0, total: 3, canDraw: false },
    { round: 3, state: 'undrawn', played: 0, total: 0, canDraw: false },
  ] };

  async function render(revision: number, reason: string | null, pairingChanged: boolean, initialView: 'draw' | 'chart' = 'draw') {
    ops.swissWithdrawals = { swiss: { round: 2, reason, pairingChanged } };
    await act(async () => root.render(createElement(OpsTab, { ops, initialStage: 'swiss', initialView,
      tournamentId: 'event', revision, actions: calls, onMatch: vi.fn() })));
  }
  await render(42, null, true, 'chart');
  expect(host.textContent).toContain('前輪比分已更正，第 2 輪對戰與新成績不符。');
  await render(42, null, true);
  expect(host.textContent).toContain('前輪比分已更正，第 2 輪對戰與新成績不符。');
  await click(button('撤回第 2 輪'));
  expect(withdraw).not.toHaveBeenCalled();
  expect(host.querySelector('[role=dialog]')?.textContent).toContain('已叫場與尚未送出的通知會取消');
  await render(43, null, true);
  await click(button('撤回'));
  expect(Object.fromEntries(withdraw.mock.calls[0][1])).toMatchObject({
    tournamentId: 'event', divisionId: scope.divisionId, stageId: 'swiss', round: '2', schedule_revision: '42',
  });
  expect(host.querySelector('[role=alert]')?.textContent).toBe('賽程已更新，請重新整理後再撤回。');
  expect(mocks.refresh).not.toHaveBeenCalled();
  await click(button('取消'));
  await click(button('撤回第 2 輪'));
  await click(button('撤回'));
  expect(withdraw.mock.calls[1][1].get('schedule_revision')).toBe('43');
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(host.querySelector('[role=dialog]')).toBeNull();
  await render(44, '已有場次開打或記分', false);
  expect(host.textContent).not.toContain('前輪比分已更正');
  expect(button('撤回第 2 輪')?.disabled).toBe(true);
  const reasonId = button('撤回第 2 輪')?.getAttribute('aria-describedby');
  expect(document.getElementById(reasonId!)?.textContent).toBe('已有場次開打或記分');
});
it.each([['重抽', 'redrawAdvancement', 'senior-final'], ['調整晉級名單', 'recordAdvancementOverride', 'senior-rr']] as const)('routes %s with required fields to the existing action', async (label, name, stageId) => {
  const calls = actions(); await mount('220', calls); await click(button(label));
  const form = host.querySelector<HTMLFormElement>('[role=dialog] form')!;
  form.querySelector<HTMLTextAreaElement>('[name=reason]')!.value = '測試原因';
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  const values = vi.mocked(calls[name]).mock.calls[0][1];
  expect(values.get('stageId')).toBe(stageId); expect(values.get('reason')).toBe('測試原因');
  if (name === 'recordAdvancementOverride') { expect(values.get('teamId')).toBe('a'); expect(values.get('replacementTeamId')).toBe('c'); expect(values.get('kind')).toBe('disqualified'); }
});
it('deletes a recorded tie and reverts the chosen adjustment with source scope', async () => {
  const calls = actions(); const { fixture, selected } = await mount('219', calls);
  await act(async () => root.render(createElement(OpsTieRecords, { ops: fixture.ops, selected, tournamentId: 'tournament', revision: 42, offline: false, actions: calls, groupNo: 0 })));
  await click(button('刪除'));
  expect(vi.mocked(calls.deleteTieResolution).mock.calls[0][1].get('resolutionId')).toBe('resolution');
  await act(async () => root.render(null));
  const state = fixture.ops.advancement!['senior-rr']; state.step = 'done';
  state.overrideView!.adjustments = [{ teamId: 'a', teamName: '仁愛隊', kind: 'disqualified', kindLabel: '取消資格', replacementName: '福壽隊', reason: null, timeLabel: '', status: 'applied', rechoose: { teamId: 'a', teamLabel: '仁愛隊', choices: { options: [], suggestedTeamId: null } }, revert: { teamId: 'a', teamName: '仁愛隊', replacementName: '福壽隊' } }];
  await act(async () => root.render(createElement(Advancement, { ops: fixture.ops, selected, tournamentId: 'tournament', revision: 42, onRank: vi.fn(), actions: calls })));
  await click(button('撤銷調整')); const form = host.querySelector<HTMLFormElement>('[role=dialog] form')!;
  form.querySelector<HTMLTextAreaElement>('[name=reason]')!.value = '撤銷原因';
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(Object.fromEntries(vi.mocked(calls.revertAdvancementOverride).mock.calls[0][1])).toMatchObject({ teamId: 'a', stageId: 'senior-rr', reason: '撤銷原因' });
});
it('shows the same standings and the blocked reason until results are complete', async () => {
  const calls = actions(); const fixture = advancementFixture('219')!; const state = fixture.ops.advancement!['senior-rr'];
  state.step = 'rank'; state.reason = '比賽尚未全部完成。';
  await act(async () => root.render(createElement(Advancement, { ops: fixture.ops, selected: fixture.ops.list.stages.find((s) => s.stageId === 'senior-rr')!, tournamentId: 'tournament', revision: 42, onRank: vi.fn(), actions: calls })));
  expect(host.querySelectorAll('tbody tr')).toHaveLength(0); expect(host.textContent).toContain(state.reason); expect(button('送出晉級')).toBeNull();
});

it.each([false, true])('replaces only the withdrawal note for a mismatch: started=%s', async (started) => {
  const fixture = advancementFixture('220')!;
  const state = fixture.ops.advancement!['senior-rr'];
  state.seatMismatch = 'mismatch';
  state.seatMismatchNote = started ? ADVANCEMENT_SEAT_MISMATCH_STARTED : ADVANCEMENT_SEAT_MISMATCH_PENDING;
  state.withdraw = { enabled: !started, reason: started ? '接收階段已有比賽開打，不能撤回。' : null };
  state.adjust.reason = '其他既有說明';
  await act(async () => root.render(createElement(Advancement, { ops: fixture.ops, selected: fixture.ops.list.stages.find((s) => s.stageId === 'senior-rr')!, tournamentId: 'tournament', revision: 42, onRank: vi.fn(), actions: actions() })));
  expect(host.textContent).toContain(state.seatMismatchNote);
  expect(host.textContent).not.toContain('接收階段已有比賽開打，不能撤回。');
  expect(host.textContent).toContain('其他既有說明');
  expect(button('撤回')?.disabled).toBe(started);
  state.seatMismatch = 'none'; state.seatMismatchNote = null;
  await act(async () => root.render(createElement(Advancement, { ops: fixture.ops, selected: fixture.ops.list.stages.find((s) => s.stageId === 'senior-rr')!, tournamentId: 'tournament', revision: 42, onRank: vi.fn(), actions: actions() })));
  expect(host.textContent).not.toContain(ADVANCEMENT_SEAT_MISMATCH_STARTED);
  expect(host.textContent).not.toContain(ADVANCEMENT_SEAT_MISMATCH_PENDING);
  if (started) expect(host.textContent).toContain('接收階段已有比賽開打，不能撤回。');
});

const adjustmentModes = [
  ['調整晉級名單', 'recordAdvancementOverride', '確認調整並重新送出'],
  ['重抽', 'redrawAdvancement', '重抽晉級籤'],
  ['撤銷調整', 'revertAdvancementOverride', '撤銷調整並重新送出'],
] as const;
async function openAdjustment(label: typeof adjustmentModes[number][0]) {
  const calls = actions();
  const fixture = advancementFixture('220')!;
  const state = fixture.ops.advancement!['senior-rr'];
  state.overrideView!.adjustments = [{ teamId: 'a', teamName: '仁愛隊', kind: 'disqualified', kindLabel: '取消資格', replacementName: '福壽隊', reason: null, timeLabel: '', status: 'applied', rechoose: { teamId: 'a', teamLabel: '仁愛隊', choices: { options: [], suggestedTeamId: null } }, revert: { teamId: 'a', teamName: '仁愛隊', replacementName: '福壽隊' } }];
  await act(async () => root.render(createElement(Advancement, { ops: fixture.ops, selected: fixture.ops.list.stages.find((s) => s.stageId === 'senior-rr')!, tournamentId: 'tournament', revision: 42, onRank: vi.fn(), actions: calls })));
  await click(button(label));
  const form = host.querySelector<HTMLFormElement>('[role=dialog] form')!;
  form.querySelector<HTMLTextAreaElement>('[name=reason]')!.value = '測試原因';
  return { calls, form, control: form.querySelector<HTMLInputElement>('[name=confirmed]')! };
}
async function keydown(control: HTMLElement, key: string, isComposing = false) {
  control.focus();
  const event = new KeyboardEvent('keydown', { key, isComposing, bubbles: true, cancelable: true });
  await act(async () => control.dispatchEvent(event));
  return event;
}
it.each(adjustmentModes)('%s blocks checkbox Enter and keeps native confirmation submission', async (label, name, confirmation) => {
  const { calls, form, control } = await openAdjustment(label);
  const submit = vi.fn(); form.addEventListener('submit', submit);
  await act(async () => control.click());
  expect(control.checked).toBe(true);
  expect((await keydown(control, 'Enter')).defaultPrevented).toBe(true);
  expect((await keydown(control, ' ')).defaultPrevented).toBe(false);
  expect(control.checked).toBe(true);
  expect((await keydown(control, 'Enter', true)).defaultPrevented).toBe(false);
  const reason = form.querySelector<HTMLTextAreaElement>('[name=reason]')!;
  // The dispatch baseline leaves textarea Enter to the browser's native newline.
  expect((await keydown(reason, 'Enter')).defaultPrevented).toBe(false);
  expect(submit).not.toHaveBeenCalled(); expect(calls[name]).not.toHaveBeenCalled();
  const confirm = button(confirmation)!;
  expect((await keydown(confirm, 'Enter')).defaultPrevented).toBe(false);
  // jsdom does not activate buttons from Enter; click exercises its native submit path.
  await act(async () => confirm.click());
  expect(submit).toHaveBeenCalledOnce(); expect(calls[name]).toHaveBeenCalledOnce();
});
it.each(adjustmentModes)('%s still closes on checkbox Escape', async (label, name) => {
  const { calls, control } = await openAdjustment(label);
  expect((await keydown(control, 'Escape')).defaultPrevented).toBe(true);
  expect(host.querySelector('[role=dialog]')).toBeNull();
  expect(calls[name]).not.toHaveBeenCalled();
});

it('G2 confirmation sends the group and revision, supports undo, and freezes after send', async () => {
  const { GroupConfirmation } = await import('@/app/(board)/board/[id]/OpsActions');
  const { confirmGroup, unconfirmGroup } = await import('@/app/(board)/board/[id]/confirmation-actions');
  vi.mocked(confirmGroup).mockResolvedValue({ error: null, savedAt: 1, revision: 43 });
  vi.mocked(unconfirmGroup).mockResolvedValue({ error: null, savedAt: 2, revision: 44 });
  const fixture = advancementFixture('219')!; const selected = fixture.ops.list.stages.find(s => s.stageId === 'senior-rr')!;
  const group = { groupNo: 1, label: 'A 組', ranking: [{ teamId: 'a', rank: 1 }], complete: true, tied: false, submitted: false, confirmed: false, invalid: true };
  const render = async (changes = {}, offline = false) => { await act(async () => root.render(createElement(GroupConfirmation, { group: { ...group, ...changes }, tournamentId: 'tournament', selected, revision: 42, offline }))); };
  await render(); expect(host.textContent).toContain('名次變動，請重新確認');
  await click(button('確認名次'));
  expect(Object.fromEntries(vi.mocked(confirmGroup).mock.calls.at(-1)![1])).toMatchObject({ groupNo: '1', schedule_revision: '42', stageId: selected.stageId });
  expect(host.textContent).toContain('已確認'); await click(button('復原'));
  expect(vi.mocked(unconfirmGroup).mock.calls.at(-1)![1].get('schedule_revision')).toBe('43');
  await render({ tied: true }); expect(button('確認名次')?.disabled).toBe(true); expect(host.textContent).not.toContain('先到「晉級處理」記錄加賽／抽籤');
  await render({}, true); expect(button('確認名次')?.disabled).toBe(true);
  await render({ confirmed: true, submitted: true }); expect(button('取消確認')).toBeNull(); expect(host.textContent).toContain('晉級已送出，要改請先撤回晉級。');
  await render({ complete: false }); expect(host.textContent).toBe('');
});
it('G2 disables send and lists missing groups', async () => {
  const calls = actions(); const fixture = advancementFixture('219')!; const selected = fixture.ops.list.stages.find(s => s.stageId === 'senior-rr')!;
  fixture.ops.advancement!['senior-rr'].confirmationError = '還有小組沒確認名次：A 組、C 組';
  await act(async () => root.render(createElement(Advancement, { ops: fixture.ops, selected, tournamentId: 'tournament', revision: 42, onRank: vi.fn(), actions: calls })));
  expect(button('送出晉級')?.disabled).toBe(true); expect(host.textContent).toContain('還有小組沒確認名次：A 組、C 組');
  await click(button('送出晉級')); expect(calls.advanceToNextStage).not.toHaveBeenCalled();
});


it('U3 shows the confirmation reminder once after submitted rankings change', async () => {
  const { rrConfirmationFixture, confirmedRecords } = await import('@/lib/stages/group-confirmation-fixture');
  const { organizerFixture } = await import('./ops-fixture');
  const { buildStageList, buildStandingsView, advancementStep } = await import('./ops-model');
  const b = rrConfirmationFixture(2);
  b.groupConfirmations = confirmedRecords(b);
  b.entries.push({ ...b.entries[0], stageId: b.stages[1].id });
  b.matches[0] = { ...b.matches[0], scoreA: 5, scoreB: 13 };
  const { snapshot, ops } = organizerFixture(b); ops.groupConfirmations = b.groupConfirmations;
  const stageId = b.stages[0].id;
  const list = buildStageList(snapshot, ops);
  const data = { list, advancement: { [stageId]: advancementStep(snapshot, ops, stageId) }, standings: { [stageId]: buildStandingsView(snapshot, ops, stageId) } };
  await act(async () => root.render(createElement(Advancement, { ops: data, selected: list.stages.find(s => s.stageId === stageId)!, tournamentId: b.tournament.id, revision: 1, onRank: vi.fn(), actions: actions() })));
  expect(host.textContent?.split('還有小組沒確認名次：A 組')).toHaveLength(2);
});

it.each([true, false])('submit keeps the confirmation reminder once and preserves a different preview error: same=%s', async sameError => {
  const { rrConfirmationFixture, confirmedRecords } = await import('@/lib/stages/group-confirmation-fixture');
  const { organizerFixture } = await import('./ops-fixture');
  const { buildStageList, buildStandingsView, advancementStep } = await import('./ops-model');
  const { MOVED_ERROR } = await import('@/app/(app)/t/[id]/scoring/messages');
  const b = rrConfirmationFixture(2);
  b.groupConfirmations = confirmedRecords(b).filter(record => record.groupNo === 2);
  const { snapshot, ops } = organizerFixture(b); ops.groupConfirmations = b.groupConfirmations;
  const stageId = b.stages[0].id;
  const list = buildStageList(snapshot, ops);
  const state = advancementStep(snapshot, ops, stageId);
  expect(state.step).toBe('submit');
  expect(state.confirmationError).toBe('還有小組沒確認名次：A 組');
  const previewError = sameError ? state.confirmationError : MOVED_ERROR;
  const calls = actions();
  vi.mocked(calls.previewAdvancement).mockResolvedValue({ error: previewError, random: false, fills: [] });
  const data = { list, advancement: { [stageId]: state }, standings: { [stageId]: buildStandingsView(snapshot, ops, stageId) } };
  await act(async () => root.render(createElement(Advancement, { ops: data, selected: list.stages.find(s => s.stageId === stageId)!, tournamentId: b.tournament.id, revision: 1, onRank: vi.fn(), actions: calls })));
  expect(calls.previewAdvancement).toHaveBeenCalledOnce();
  expect(host.textContent?.split(state.confirmationError!)).toHaveLength(2);
  if (sameError) expect(host.querySelector('[role=alert]')).toBeNull();
  else expect(host.querySelector('[role=alert]')?.textContent).toBe(MOVED_ERROR);
});

it('previews the selected seat mode and submits the confirmed key from the board', async () => {
  const calls = actions();
  calls.previewAdvancement = vi.fn(async (_form: FormData, mode?: 'reuse' | 'redraw'): Promise<PreviewResult> => ({ error: null, random: mode !== 'reuse', fills: [],
    seatReuse: { error: null, kind: 'reuse', reason: null, swaps: [{ outTeam: '甲隊', inTeam: '乙隊' }], seatPlanKey: 'key' } }));
  await mount('219', calls);
  expect(vi.mocked(calls.previewAdvancement).mock.calls.at(-1)![1]).toBe('reuse');
  expect(host.textContent).toContain('甲隊 退出晉級名單，乙隊 接手原籤位');
  expect(host.textContent).not.toContain('送出時抽籤');
  const redraw = host.querySelector<HTMLInputElement>('input[type=radio][value=redraw]')!;
  await act(async () => redraw.click());
  expect(vi.mocked(calls.previewAdvancement).mock.calls.at(-1)![1]).toBe('redraw');
  expect(host.textContent).toContain('送出時抽籤');
  await click(button('送出晉級'));
  expect(Object.fromEntries(vi.mocked(calls.advanceToNextStage).mock.calls[0][1])).toMatchObject({ seatMode: 'redraw', seatPlanKey: 'key' });
});
it('blocks the board send until redraw is explicitly selected after a blocked preview', async () => {
  const calls = actions();
  calls.previewAdvancement = vi.fn(async (): Promise<PreviewResult> => ({ error: null, random: true, fills: [],
    seatReuse: { error: null, kind: 'blocked', reason: 'filler', swaps: [], seatPlanKey: 'key' } }));
  await mount('219', calls);
  expect(button('送出晉級')?.disabled).toBe(true);
  expect(host.querySelectorAll('input[type=radio]')).toHaveLength(1);
  expect(host.querySelector<HTMLInputElement>('input[type=radio]')?.checked).toBe(false);
  await act(async () => host.querySelector<HTMLInputElement>('input[type=radio]')!.click());
  expect(button('送出晉級')?.disabled).toBe(false);
  await click(button('送出晉級'));
  expect(Object.fromEntries(vi.mocked(calls.advanceToNextStage).mock.calls[0][1])).toMatchObject({ seatMode: 'redraw', seatPlanKey: 'key' });
});
it('keeps the original board form for none and discards a preview invalidated by a revision', async () => {
  const calls = actions(); const { fixture, selected } = await mount('219', calls);
  await click(button('送出晉級'));
  const sent = vi.mocked(calls.advanceToNextStage).mock.calls[0][1];
  expect(sent.has('seatMode')).toBe(false); expect(sent.has('seatPlanKey')).toBe(false);
  let finish!: (value: { error: null; random: false; fills: [] }) => void;
  calls.previewAdvancement = vi.fn(() => new Promise<{ error: null; random: false; fills: [] }>(resolve => { finish = resolve; }));
  await act(async () => root.render(createElement(Advancement, { ops: fixture.ops, selected, tournamentId: 'tournament', revision: 43, onRank: vi.fn(), actions: calls })));
  expect(button('送出晉級')?.disabled).toBe(true);
  await act(async () => finish({ error: null, random: false, fills: [] }));
  expect(button('送出晉級')?.disabled).toBe(false);
});

it('retains cross-group and unmatched records at stage level, and hides deletion after submission', async () => {
  const calls = actions(), fixture = advancementFixture('219')!, selected = fixture.ops.list.stages.find(s => s.stageId === 'senior-rr')!;
  const state = fixture.ops.advancement![selected.stageId];
  state.records = [{ ...state.records[0], scope: 'cross_group', note: '跨組記錄' }];
  await act(async () => root.render(createElement(OpsTieRecords, { ops: fixture.ops, selected, tournamentId: 't', revision: 1, offline: false, actions: calls, stageRecords: true })));
  expect(host.textContent).toContain('跨組記錄'); expect(button('刪除')).not.toBeNull();
  state.step = 'done';
  await act(async () => root.render(createElement(OpsTieRecords, { ops: fixture.ops, selected, tournamentId: 't', revision: 2, offline: false, actions: calls, stageRecords: true })));
  expect(host.textContent).toContain('跨組記錄'); expect(button('刪除')).toBeNull();
});
it('removes the tie button after recording and restores it after deleting the record', async () => {
  const calls = actions(), fixture = advancementFixture('202')!, selected = fixture.ops.list.stages.find(s => s.stageId === 'senior-rr')!;
  const state = fixture.ops.advancement![selected.stageId], ties = [...state.ties];
  const render = async () => act(async () => root.render(createElement(OpsTieRecords, { ops: fixture.ops, selected, tournamentId: 't', revision: 1, offline: false, actions: calls, groupNo: 0 })));
  await render(); expect(button('名次並列')).not.toBeNull();
  state.ties = []; state.records = [{ id: 'r', stageId: selected.stageId, groupNo: null, scope: 'group', method: 'lot', teamIds: ['b', 'c'], note: null, createdAt: '' }];
  await render(); expect(button('名次並列')).toBeNull(); expect(host.textContent).toContain('抽籤：');
  await click(button('刪除')); expect(calls.deleteTieResolution).toHaveBeenCalledOnce();
  state.records = []; state.ties = ties; await render(); expect(button('名次並列')).not.toBeNull();
});
it.each([744, 1024, 1180])('defaults the advancement list by viewport and persists a manual toggle: %s', async width => {
  localStorage.clear(); Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  const calls = actions(); await mount('219', calls);
  expect(host.querySelector('[data-collapsed]') !== null).toBe(width <= 1024);
  const toggle = host.querySelector('[aria-label="收合晉級名單"],[aria-label="展開晉級名單"]')!;
  await click(toggle); expect(host.querySelector('[data-collapsed]') !== null).toBe(width > 1024);
  expect(host.querySelector('[class*=steps]')).toBeNull();
  localStorage.clear();
});

it('places unmatched group records at stage level and keeps ungrouped records under their table', async () => {
  const calls = actions(), fixture = advancementFixture('219')!, selected = fixture.ops.list.stages.find(s => s.stageId === 'senior-rr')!;
  const state = fixture.ops.advancement![selected.stageId];
  state.records = [{ ...state.records[0], groupNo: 99, note: '找不到組別的記錄' }];
  await act(async () => root.render(createElement(OpsTieRecords, { ops: fixture.ops, selected, tournamentId: 't', revision: 1, offline: false, actions: calls, stageRecords: true })));
  expect(host.textContent).toContain('找不到組別的記錄');
  state.records = [{ ...state.records[0], groupNo: null, note: '單表記錄' }];
  await act(async () => root.render(createElement(OpsTieRecords, { ops: fixture.ops, selected, tournamentId: 't', revision: 2, offline: false, actions: calls, groupNo: 0 })));
  expect(host.textContent).toContain('單表記錄'); expect(button('刪除')).not.toBeNull();
});
it('returns directly to rankings from advancement without an internal workflow step', async () => {
  const calls = actions(), fixture = advancementFixture('219')!, selected = fixture.ops.list.stages.find(s => s.stageId === 'senior-rr')!, onRank = vi.fn();
  await act(async () => root.render(createElement(Advancement, { ops: fixture.ops, selected, tournamentId: 't', revision: 1, actions: calls, onRank })));
  await click(button('上一步')); expect(onRank).toHaveBeenCalledOnce();
  expect(host.querySelector('[class*=steps]')).toBeNull();
});

it('renders one rank form at a time, records progress on success and resumes an interrupted group', async () => {
  const calls = actions(), fixture = advancementFixture('202')!, selected = fixture.ops.list.stages.find(s => s.stageId === 'senior-rr')!;
  const state = fixture.ops.advancement![selected.stageId];
  const [first] = state.ties;
  const table = fixture.ops.standings[selected.stageId].tables[0];
  table.group = 'A';
  state.ties.push({ ...first, rank: 4, teamIds: ['a', 'd'] }, { ...first, rank: 7, groupNo: 99, teamIds: ['x', 'y'] });
  let revision = 1;
  const render = () => act(async () => root.render(createElement(OpsTieRecords, { ops: fixture.ops, selected, tournamentId: 't', revision, offline: false, actions: calls, groupNo: 0 })));
  const progress = () => host.querySelector('[role=status]')?.textContent;
  const current = () => host.querySelector('[aria-current=step]')?.textContent;
  const submit = () => act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  let release!: (result: Awaited<ReturnType<OpsActions['recordTieResolution']>>) => void;
  vi.mocked(calls.recordTieResolution).mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
  await render();
  button('名次並列')!.focus();
  await click(button('名次並列'));
  expect(host.querySelector('[role=dialog] h3')?.textContent).toBe('A 組 名次並列');
  expect(host.querySelectorAll('form')).toHaveLength(1);
  expect(progress()).toBe('已處理 0/2');
  expect(current()).toBe('第 2–3 名');
  await click(button('抽籤'));
  await submit();
  await submit();
  expect(calls.recordTieResolution).toHaveBeenCalledOnce();
  expect(progress()).toBe('已處理 0/2');
  expect(button('關閉')?.disabled).toBe(true);
  await act(async () => release({ error: '保留原表單', savedAt: null }));
  expect(current()).toBe('第 2–3 名');
  expect(progress()).toBe('已處理 0/2');
  expect(host.querySelector('[role=alert]')?.textContent).toBe('保留原表單');
  expect(host.querySelector('form h4')?.textContent).toBe('抽籤結果');
  await submit();
  state.ties = state.ties.slice(1);
  state.records = [
    { id: 'saved', stageId: selected.stageId, groupNo: null, scope: 'group', method: 'lot', teamIds: first.teamIds, note: null, createdAt: '' },
    { id: 'other', stageId: selected.stageId, groupNo: 99, scope: 'group', method: 'lot', teamIds: ['x', 'y'], note: null, createdAt: '' },
  ];
  table.usedTieKeys = [first.teamIds.slice().sort().join('|')];
  revision += 1;
  await render();
  expect(progress()).toBe('已處理 1/2');
  expect(current()).toBe('第 4–5 名');
  expect(host.querySelectorAll('[data-saved=true]')).toHaveLength(1);
  await click(button('關閉'));
  expect(document.activeElement).toBe(button('名次並列'));
  await click(button('名次並列'));
  expect(progress()).toBe('已處理 1/2');
  expect(current()).toBe('第 4–5 名');
  await submit();
  const [second] = state.ties;
  state.ties = state.ties.slice(1);
  state.records.push({ id: 'saved-second', stageId: selected.stageId, groupNo: null, scope: 'group', method: 'playoff', teamIds: second.teamIds, note: null, createdAt: '' });
  table.rows = table.rows.map((row) => second.teamIds.includes(row.teamId) ? { ...row, rank: 4 + second.teamIds.indexOf(row.teamId) } : row);
  table.usedTieKeys.push(second.teamIds.slice().sort().join('|'));
  revision += 1;
  await render();
  expect(progress()).toBe('已處理 2/2');
  expect(current()).toBe('第 4–5 名已處理');
  expect(button('確定')?.disabled).toBe(true);
  await click(button('關閉'));
  expect(document.activeElement).toBe(button('名次並列'));
});

it('explains an unresolved tie on advancement when the plan reason is null', async () => {
  const calls = actions(); await mount('202', calls);
  expect(host.textContent).toContain('排名還有名次並列沒處理');
});

it('shows a rank-step confirmation reason exactly once', async () => {
  const calls = actions(); const fixture = advancementFixture('220')!;
  const state = fixture.ops.advancement!['senior-rr'];
  state.step = 'rank'; state.reason = state.confirmationError = '還有小組沒確認名次：A 組';
  await act(async () => root.render(createElement(Advancement, { ops: fixture.ops, selected: fixture.ops.list.stages.find(s => s.stageId === 'senior-rr')!, tournamentId: 'tournament', revision: 42, onRank: vi.fn(), actions: calls })));
  expect(host.textContent?.split(state.confirmationError)).toHaveLength(2);
});


it('real all-qualified seeding ties show the entry and disable confirmation until recorded; sent stages keep it hidden', async () => {
  const { seedingTieFixture } = await import('@/lib/stages/tie-seeding-fixture');
  const { organizerFixture } = await import('./ops-fixture');
  const { advancementStep, buildStageList, buildStandingsView } = await import('./ops-model');
  const { GroupConfirmation } = await import('@/app/(board)/board/[id]/OpsActions');
  const b = seedingTieFixture();
  const render = async () => {
    const { snapshot, ops } = organizerFixture(b);
    const list = buildStageList(snapshot, ops);
    const selected = list.stages.find(s => s.stageId === b.stages[0].id)!;
    const state = advancementStep(snapshot, ops, selected.stageId);
    const view = { ...ops, list, standings: { [selected.stageId]: buildStandingsView(snapshot, ops, selected.stageId) }, advancement: { [selected.stageId]: state } };
    const group = (await import('@/lib/stages/group-confirmation')).confirmationGroups(b.stages[0], b)[0];
    await act(async () => root.render(createElement('div', null,
      createElement(OpsTieRecords, { ops: view, selected, tournamentId: b.tournament.id, revision: 1, offline: false, groupNo: 0, actions: actions() }),
      createElement(GroupConfirmation, { group, tournamentId: b.tournament.id, selected, revision: 1 }))));
  };
  await render();
  expect(button('名次並列')).not.toBeNull(); expect(button('確認名次')?.disabled).toBe(true);
  b.entries.push({ ...b.entries[0], stageId: b.stages[1].id });
  await render(); expect(button('名次並列')).toBeNull();
});

function expectSaving(control: HTMLButtonElement) {
  expect(control.disabled).toBe(true);
  expect(control.getAttribute('aria-busy')).toBe('true');
  expect(control.querySelector('.lucide-loader-circle')).not.toBeNull();
}

it.each([
  ['撤回', 'withdrawAdvancement', '撤回'],
  ...adjustmentModes,
] as const)('%s keeps its dialog locked until the new advancement data has rendered', async (label, action, confirm) => {
  const { delayedBoardRefresh } = await import('./mutation-interaction-harness');
  const calls = actions();
  const { ops } = advancementFixture('220')!;
  const selected = ops.list.stages.find((stage) => stage.stageId === 'senior-rr')!;
  const state = ops.advancement![selected.stageId];
  state.overrideView!.adjustments = [{ teamId: 'a', teamName: '仁愛隊', kind: 'disqualified', kindLabel: '取消資格', replacementName: '福壽隊', reason: null, timeLabel: '', status: 'applied', rechoose: { teamId: 'a', teamLabel: '仁愛隊', choices: { options: [], suggestedTeamId: null } }, revert: { teamId: 'a', teamName: '仁愛隊', replacementName: '福壽隊' } }];
  const freshOps = structuredClone(ops);
  freshOps.advancement![selected.stageId].step = 'submit';
  const route = delayedBoardRefresh((fresh) => createElement(Advancement, { ops: fresh ? freshOps : ops, selected, tournamentId: 'tournament', revision: fresh ? 43 : 42, onRank: vi.fn(), actions: calls }));
  mocks.refresh.mockImplementation(route.refresh);
  await act(async () => root.render(createElement(route.BoardUnderTest)));
  await click(button(label));
  const dialog = host.querySelector('[role=dialog]')!;
  const form = dialog.querySelector('form')!;
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  const submit = [...dialog.querySelectorAll('button')].find((b) => b.textContent === confirm)!;
  expectSaving(submit);
  expect(button('取消')?.matches(':disabled')).toBe(true);
  expect(dialog.querySelector('button[aria-label="關閉"]')?.matches(':disabled')).toBe(true);
  await keydown(dialog.parentElement!, 'Escape');
  await act(async () => submit.click());
  expect(calls[action]).toHaveBeenCalledOnce();
  expect(host.querySelector('[role=dialog]')).toBe(dialog);
  await act(async () => route.finish());
  expect(host.querySelector('[role=dialog]')).toBeNull();
  expect(button('送出晉級')).not.toBeNull();
});

it('keeps send advancement busy until the submitted view renders', async () => {
  const { delayedBoardRefresh } = await import('./mutation-interaction-harness');
  const calls = actions();
  const { ops } = advancementFixture('219')!;
  const selected = ops.list.stages.find((stage) => stage.stageId === 'senior-rr')!;
  const freshOps = structuredClone(ops);
  freshOps.advancement![selected.stageId].step = 'done';
  const route = delayedBoardRefresh((fresh) => createElement(Advancement, { ops: fresh ? freshOps : ops, selected, tournamentId: 'tournament', revision: fresh ? 43 : 42, onRank: vi.fn(), actions: calls }));
  mocks.refresh.mockImplementation(route.refresh);
  await act(async () => root.render(createElement(route.BoardUnderTest)));
  await click(button('送出晉級'));
  expectSaving(button('送出晉級')!);
  expect(button('上一步')?.disabled).toBe(true);
  await act(async () => route.finish());
  expect(button('送出晉級')).toBeNull();
  expect(button('撤回')?.disabled).toBe(false);
});

it.each([false, true])('keeps the tie record form or delete control busy until refresh (delete=%s)', async (deleting) => {
  const { delayedBoardRefresh } = await import('./mutation-interaction-harness');
  const calls = actions();
  const { ops } = advancementFixture(deleting ? '219' : '202')!;
  const selected = ops.list.stages.find((stage) => stage.stageId === 'senior-rr')!;
  const freshOps = structuredClone(ops);
  freshOps.advancement![selected.stageId].records = [];
  freshOps.advancement![selected.stageId].ties = [];
  const route = delayedBoardRefresh((fresh) => createElement(OpsTieRecords, { ops: fresh ? freshOps : ops, selected, tournamentId: 'tournament', revision: fresh ? 43 : 42, offline: false, actions: calls, groupNo: 0 }));
  mocks.refresh.mockImplementation(route.refresh);
  await act(async () => root.render(createElement(route.BoardUnderTest)));
  if (!deleting) await click(button('名次並列'));
  const label = deleting ? '刪除' : '確定';
  await act(async () => button(label)!.click());
  expectSaving(button(label)!);
  expect(calls[deleting ? 'deleteTieResolution' : 'recordTieResolution']).toHaveBeenCalledOnce();
  if (!deleting) expect(host.querySelector('[role=dialog]')).not.toBeNull();
  await act(async () => route.finish());
  expect(button(label)).toBeNull();
  expect(host.querySelector('[role=dialog]')).toBeNull();
});

it('keeps the Swiss draw confirmation open after the action and until the new round renders', async () => {
  const { delayedBoardRefresh } = await import('./mutation-interaction-harness');
  const calls = actions();
  const { ops } = advancementFixture('221')!;
  const selected = ops.list.stages.find((stage) => stage.stageId === 'swiss')!;
  const onSuccess = vi.fn();
  const route = delayedBoardRefresh((fresh) => createElement(DrawRoundDialog, { round: 4, selected: { ...selected, nextRound: fresh ? null : 4 }, tournamentId: 'tournament', revision: fresh ? 43 : 42, onClose: vi.fn(), onSuccess, actions: calls }));
  mocks.refresh.mockImplementation(route.refresh);
  await act(async () => root.render(createElement(route.BoardUnderTest)));
  await click(button('確定'));
  expectSaving(button('確定')!);
  expect(onSuccess).not.toHaveBeenCalled();
  expect(host.querySelector('[role=dialog]')).not.toBeNull();
  await act(async () => route.finish());
  expect(onSuccess).toHaveBeenCalledOnce();
  expect(button('確定')?.disabled).toBe(false);
});

it('keeps cancellation of a group confirmation busy until the new ranking renders', async () => {
  const { delayedBoardRefresh } = await import('./mutation-interaction-harness');
  const { GroupConfirmation } = await import('@/app/(board)/board/[id]/OpsActions');
  const { unconfirmGroup } = await import('@/app/(board)/board/[id]/confirmation-actions');
  vi.mocked(unconfirmGroup).mockResolvedValue({ error: null, savedAt: 1, revision: 43 });
  const { ops } = advancementFixture('219')!;
  const selected = ops.list.stages.find((stage) => stage.stageId === 'senior-rr')!;
  const route = delayedBoardRefresh((fresh) => createElement(GroupConfirmation, {
    group: { groupNo: 1, label: 'A 組', ranking: [{ teamId: 'a', rank: 1 }], complete: true, tied: false, submitted: false, confirmed: !fresh, invalid: false },
    tournamentId: 'tournament', selected, revision: fresh ? 43 : 42,
  }));
  mocks.refresh.mockImplementation(route.refresh);
  await act(async () => root.render(createElement(route.BoardUnderTest)));
  await click(button('取消確認'));
  expectSaving(button('取消確認')!);
  expect(button('確認名次')).toBeNull();
  await act(async () => route.finish());
  expect(button('確認名次')?.disabled).toBe(false);
});

describe('tie drafts across board refreshes', () => {
  async function scenario() {
    const { seedingTieFixture } = await import('@/lib/stages/tie-seeding-fixture');
    const { organizerFixture } = await import('./ops-fixture');
    const { buildOpsView } = await import('./ops-model');
    const b = seedingTieFixture();
    const { snapshot, ops } = organizerFixture(b);
    const [stage, target] = snapshot.stages;
    snapshot.stages = [stage];
    stage.config = { ...stage.config, groupCount: 1, tiebreakRule: 'ratio-v1' };
    const [a, bId, c, d] = snapshot.teams.map(({ id }) => id);
    ops.entries = ops.entries.filter((entry) => entry.stageId === stage.id).map((entry) => ({ ...entry, groupNo: null }));
    snapshot.matches = [[a, bId], [a, c], [d, a], [bId, c], [bId, d], [c, d]].map(([teamAId, teamBId], i) => ({
      ...snapshot.matches[0], id: `m${i}`, matchKey: `rr:r${i + 1}:m1`, groupNo: null,
      teamAId, teamBId, scoreA: 13, scoreB: 11, status: 'done',
    }));
    const view = () => buildOpsView(snapshot, ops, '');
    const initial = view().advancement![stage.id];
    expect(initial.ties.map(({ rank }) => rank)).toEqual([1, 3]);
    const calls = actions();
    const element = (revision: number) => {
      const result = view();
      const selected = result.list.stages.find(({ stageId }) => stageId === stage.id)!;
      return createElement(OpsTieRecords, { ops: result, selected, tournamentId: 't', revision, offline: false, actions: calls, groupNo: 0 });
    };
    const render = (revision: number) => act(async () => root.render(element(revision)));
    const record = (rank: number) => {
      const tie = initial.ties.find((tie) => tie.rank === rank)!;
      ops.tieResolutions.push({
        id: `record-${rank}`, stageId: stage.id, groupNo: null, scope: 'group',
        teamIds: [...tie.teamIds].reverse(), method: 'lot', note: `B-${rank}`, createdAt: '',
      });
    };
    function confirm() {
      const { confirmation } = view().standings[stage.id].tables[0];
      ops.groupConfirmations = [{ stageId: stage.id, groupNo: 0, ranking: confirmation!.ranking, legacy: false, confirmedAt: ops.readAt }];
      expect(view().standings[stage.id].tables[0].confirmation?.confirmed).toBe(true);
    }
    function freeze() {
      snapshot.stages.push(target);
      ops.entries.push({ ...ops.entries[0], stageId: target.id });
      expect(view().list.stages.find(({ stageId }) => stageId === stage.id)?.submitted).toBe(true);
    }
    return { calls, element, render, record, confirm, freeze, snapshot };
  }

  const submit = () => act(async () => host.querySelector('[role=dialog] form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  const progress = () => host.querySelector('[role=status]')?.textContent;
  const note = () => host.querySelector<HTMLInputElement>('[role=dialog] input[name=note]');
  const stale = '無法儲存加賽結果，賽事資料已更新。請重新整理後確認結果。';

  it.each(['editor', 'records'] as const)('puts both tie error states in a Callout (%s)', async (placement) => {
    const { calls, render, record } = await scenario();
    const error = '儲存失敗，請稍後再試一次。';
    const editing = placement === 'editor';
    if (!editing) record(3);
    const action = editing ? calls.recordTieResolution : calls.deleteTieResolution;
    vi.mocked(action)
      .mockResolvedValueOnce({ error, savedAt: null })
      .mockResolvedValueOnce({ error: stale, savedAt: null, code: 'stale_revision' });
    await render(7);
    if (editing) await click(button('名次並列'));
    const attempt = () => editing ? submit() : click(button('刪除'));
    const alert = () => host.querySelector('[role=alert]');

    await attempt();
    expect(alert()?.tagName).toBe('DIV');
    expect(alert()?.textContent).toBe(error);
    expect(alert()?.querySelector('button')).toBeNull();

    await attempt();
    expect(alert()?.tagName).toBe('DIV');
    expect(alert()?.textContent).toBe(`${stale}重新整理`);
    expect(alert()?.contains(button('重新整理'))).toBe(true);
    expect(host.querySelector('p[role=alert]')).toBeNull();
  });

  it('disables a grouped tie when offline and submits the actual group number online', async () => {
    const { seedingTieFixture } = await import('@/lib/stages/tie-seeding-fixture');
    const { organizerFixture } = await import('./ops-fixture');
    const { buildOpsView } = await import('./ops-model');
    const { snapshot, ops } = organizerFixture(seedingTieFixture(2));
    const view = buildOpsView(snapshot, ops);
    const selected = view.list.stages.find(({ stageId }) => stageId === snapshot.stages[0].id)!;
    const calls = actions();
    const render = (offline: boolean) => act(async () => root.render(createElement(OpsTieRecords, {
      ops: view, selected, tournamentId: 't', revision: 7, offline, actions: calls, groupNo: 1,
    })));
    await render(true);
    expect(button('名次並列')?.disabled).toBe(true);
    await render(false);
    await click(button('名次並列'));
    await render(true);
    await submit();
    expect(calls.recordTieResolution).not.toHaveBeenCalled();
    await render(false);
    await submit();
    const sent = vi.mocked(calls.recordTieResolution).mock.calls[0][1];
    expect(Object.fromEntries(sent)).toMatchObject({ groupNo: '1', method: 'playoff' });
  });

  it('reads both records from the server before moving on after success', async () => {
    const { calls, render, record } = await scenario();
    vi.mocked(calls.recordTieResolution).mockResolvedValue({ error: null, savedAt: 1, revision: 9 });
    await render(7);
    await click(button('名次並列'));
    record(3);
    await render(8);
    expect(progress()).toBe('已處理 1/2');
    await submit();
    record(1);
    await render(9);
    expect(progress()).toBe('已處理 2/2');
    await click(button('第 3–4 名已處理'));
    expect(note()?.value).toBe('B-3');
    expect(note()?.disabled).toBe(true);
    expect([...host.querySelectorAll<HTMLSelectElement>('select[name=order]')].map((el) => el.value)).toEqual(['team-4', 'team-3']);
    await submit();
    expect(calls.recordTieResolution).toHaveBeenCalledOnce();
  });

  it('blocks an old draft until refresh, then allows explicit resubmission of its preserved method', async () => {
    const { calls, render, record } = await scenario();
    await render(7);
    await click(button('名次並列'));
    await click(button('抽籤'));
    record(3);
    await render(8);
    expect(host.querySelector('[role=alert]')?.textContent).toBe(`${stale}重新整理`);
    await submit();
    expect(calls.recordTieResolution).not.toHaveBeenCalled();
    await click(button('重新整理'));
    expect(calls.recordTieResolution).not.toHaveBeenCalled();
    await submit();
    const sent = vi.mocked(calls.recordTieResolution).mock.calls[0][1];
    expect(Object.fromEntries(sent)).toMatchObject({ schedule_revision: '8', method: 'lot' });
  });

  it.each(['removed', 'members', 'rank', 'confirmed', 'frozen'])('stops a stale form after the group is %s', async (change) => {
    const { calls, render, snapshot, record, confirm, freeze } = await scenario();
    await render(7);
    await click(button('名次並列'));
    await click(button('抽籤'));
    if (change === 'removed') {
      snapshot.matches[0].scoreA = 11;
      snapshot.matches[0].scoreB = 13;
    }
    if (change === 'members') {
      const swap = (id: string | null) => id === 'team-2' ? 'team-3' : id === 'team-3' ? 'team-2' : id;
      snapshot.matches.forEach((match) => { match.teamAId = swap(match.teamAId); match.teamBId = swap(match.teamBId); });
    }
    if (change === 'rank') {
      snapshot.matches.forEach((match) => { match.scoreA = 11; match.scoreB = 13; });
    }
    if (change === 'confirmed' || change === 'frozen') {
      record(1);
      record(3);
    }
    if (change === 'confirmed') confirm();
    if (change === 'frozen') freeze();
    await render(8);
    await submit();
    expect(calls.recordTieResolution).not.toHaveBeenCalled();
    expect(host.querySelector('[role=dialog]')).not.toBeNull();
    if (change === 'frozen') {
      expect(host.querySelector('[role=alert]')?.textContent).toBe('晉級已送出，加賽結果無法再修改。');
      expect(button('刪除')).toBeNull();
    } else if (change === 'confirmed') {
      expect(note()?.value).toBe('B-1');
      expect(note()?.disabled).toBe(true);
    } else {
      expect(host.querySelector('[role=alert]')?.textContent).toBe(`${stale}重新整理`);
      expect(host.querySelector('form h4')?.textContent).not.toBe('抽籤結果');
    }
  });

  it('blocks stale deletion until the refreshed row is available for a new click', async () => {
    const { calls, render, record } = await scenario();
    record(3);
    vi.mocked(calls.deleteTieResolution).mockResolvedValueOnce({ error: stale, savedAt: null, code: 'stale_revision' });
    await render(7);
    await click(button('刪除'));
    expect(host.querySelector('[role=alert]')?.textContent).toBe(`${stale}重新整理`);
    expect(button('刪除')?.disabled).toBe(true);
    await click(button('重新整理'));
    await render(8);
    expect(calls.deleteTieResolution).toHaveBeenCalledOnce();
    await click(button('刪除'));
    const submissions = vi.mocked(calls.deleteTieResolution).mock.calls.map(([, form]) => [form.get('resolutionId'), form.get('schedule_revision')]);
    expect(submissions).toEqual([['record-3', '7'], ['record-3', '8']]);
  });

  it('saved-waiting offers a refresh retry without reporting a save failure', async () => {
    const { calls, element } = await scenario();
    const { delayedBoardRefresh } = await import('./mutation-interaction-harness');
    vi.mocked(calls.recordTieResolution).mockResolvedValue({ error: null, savedAt: 1, revision: 8 });
    const route = delayedBoardRefresh(() => element(7));
    mocks.refresh.mockImplementation(route.refresh);
    vi.useFakeTimers();
    try {
      await act(async () => root.render(createElement(route.BoardUnderTest)));
      await click(button('名次並列'));
      await submit();
      await act(async () => vi.advanceTimersByTime(10_000));
      expect(host.querySelector('[role=dialog]')?.textContent).not.toContain('無法儲存');
      expect(host.querySelector('[role=dialog] [role=alert]')).toBeNull();
      expect(button('重新整理')?.disabled).toBe(false);
      mocks.refresh.mockClear();
      await click(button('重新整理'));
      expect(mocks.refresh).toHaveBeenCalledOnce();
      expect(calls.recordTieResolution).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it('waits through a refresh timeout and an older payload before enabling the next tie', async () => {
    const { calls, element, record } = await scenario();
    const { delayedBoardRefresh } = await import('./mutation-interaction-harness');
    // The action returns version 9. Even a completed refresh of version 8 must wait.
    vi.mocked(calls.recordTieResolution).mockResolvedValue({ error: null, savedAt: 1, revision: 9 });
    let readRevision = 8;
    const route = delayedBoardRefresh((fresh) => element(fresh ? readRevision : 7));
    mocks.refresh.mockImplementation(route.refresh);
    vi.useFakeTimers();
    try {
      await act(async () => root.render(createElement(route.BoardUnderTest)));
      await click(button('名次並列'));
      await submit();
      expect(button('確定')?.disabled).toBe(true);
      expect(button('關閉')?.disabled).toBe(true);
      await act(async () => vi.advanceTimersByTime(10_000));
      expect(button('關閉')?.disabled).toBe(false);
      expect(host.querySelector('[role=dialog]')?.textContent).not.toContain('無法儲存');
      expect(host.querySelector('[role=dialog] [role=alert]')).toBeNull();
      expect(button('重新整理')?.disabled).toBe(false);
      await act(async () => route.finish());
      await submit();
      expect(calls.recordTieResolution).toHaveBeenCalledOnce();
      record(1);
      readRevision = 9;
      await act(async () => root.render(createElement(route.BoardUnderTest)));
      expect(progress()).toBe('已處理 1/2');
      expect(button('確定')?.disabled).toBe(false);
    } finally { vi.useRealTimers(); }
  });
});

it('shows real-fixture draw progress and the same default columns in both Swiss table modes', async () => {
  const { snapshot, ops } = organizerFixture(structuredClone(fixtureSwissBoard()));
  const stage = snapshot.stages[0];
  stage.config = { ...stage.config, tiebreakRule: 'swiss-v2:ow.oow.pd;self=virtual;opp=full' };
  snapshot.matches = snapshot.matches.filter((match) => match.stageId === stage.id && match.roundNo === 1)
    .map((match) => ({ ...match, scoreA: null, scoreB: null, status: 'pending' }));
  const data = buildOpsView(snapshot, ops);
  const render = async (initialView: 'draw' | 'rank' | 'chart') => {
    await act(async () => root.render(createElement(OpsTab, {
      ops: data, initialStage: stage.id, initialView, chartUi: { mode: 'table' }, onMatch: vi.fn(),
    })));
  };
  await render('draw');
  expect(host.querySelector('[data-state="playing"]')?.textContent).toContain('進行中 0/2');
  expect(button('抽第 2 輪')?.disabled).toBe(true);

  const headers = () => [...host.querySelectorAll('th, [role="columnheader"]')].map((cell) => cell.textContent).slice(2);
  const order = '勝場 → BHN → fBHN → 分差';
  await render('rank');
  const expected = ['勝', '敗', 'BHN', 'fBHN', '分差', '得分', '失分'];
  expect(headers()).toEqual(expected);
  expect(host.querySelector('[data-rank-order]')?.textContent).toBe(order);
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="比序說明"]')!.click());
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('加總每個對手的 BHN');
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(document.activeElement?.getAttribute('aria-label')).toBe('比序說明');
  await render('chart');
  expect(headers()).toEqual(expected);
  expect(host.querySelector('[data-rank-order]')?.textContent).toBe(order);
});
