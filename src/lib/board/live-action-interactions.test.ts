// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Board } from '@/app/(board)/board/[id]/Board';
import styles from '@/app/(board)/board/[id]/board.module.css';
import { boardFixture } from '@/app/style-check/board/fixture';
import { propagationBlockMessage } from '@/lib/stages/propagate';
import type { BoardData, BoardMatch } from './model';
import type { LiveBufferConfirmation, LiveBufferWarning } from './live-buffer';

const mocks = vi.hoisted(() => ({
  calls: vi.fn(), cancel: vi.fn(), start: vi.fn(), adjust: vi.fn(),
  void: vi.fn(), score: vi.fn(), forfeit: vi.fn(), rollback: vi.fn(), refresh: vi.fn(),
  boardStart: vi.fn(), batchStart: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/app/(board)/board/[id]/actions', () => ({
  applyCalls: mocks.calls, cancelBoardCall: mocks.cancel, voidBoardResult: mocks.void, rollbackBoardScore: mocks.rollback, setCourtDisabled: vi.fn(),
  startBoardMatch: mocks.boardStart, startBoardMatches: mocks.batchStart,
}));
vi.mock('@/app/(app)/t/[id]/schedule/actions', () => ({ adjustMatch: mocks.adjust }));
vi.mock('@/app/(app)/t/[id]/scoring/actions', () => ({ setMatchStart: mocks.start, saveScore: mocks.score, forfeitMatch: mocks.forfeit, startAllMatches: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/CourtFire', () => ({ CourtFire: () => null }));
vi.mock('@/app/(board)/board/[id]/OpsTab', () => ({ OpsTab: () => null }));
vi.mock('@/app/(board)/board/[id]/InfoTab', () => ({ InfoTab: () => null }));
vi.mock('@/app/(board)/board/[id]/Announcements', () => ({ Announcements: () => null }));

const fixture = boardFixture(16);
const ready = fixture.matches.find((match) => match.boardStatus === 'lv')!;
const pending: BoardMatch = { ...ready, boardStatus: 'no', status: 'pending', court: 1, actualStartedAt: null, scoreA: null, scoreB: null };
const second: BoardMatch = { ...pending, id: 'second', court: 2, teamAId: 'other-a', teamBId: 'other-b' };
const called: BoardMatch = { ...pending, boardStatus: 'wt' };
const playing: BoardMatch = { ...ready, court: 1 };
const done: BoardMatch = { ...playing, boardStatus: 'dn', status: 'done', scoreA: 13, scoreB: 7 };
const dependent: BoardMatch = { ...playing, id: 'dependent', court: 3, matchNo: 18 };
const revision = fixture.revision + 2;
const applied = { ok: true, revision };
const saved = { error: null, savedAt: 1, revision };
let host: HTMLDivElement;
let root: Root;
const row = (id = ready.id) => host.querySelector<HTMLElement>(`[data-match="${id}"]`)?.textContent ?? '';
const court = (no = 1) => host.querySelector(`[data-court="${no}"]`);
const courtState = (no = 1) => court(no)?.getAttribute('data-state');
const dialog = () => document.querySelector('[role=dialog]');
async function click(target: HTMLElement) { await act(async () => target.click()); }
async function button(label: string, scope: ParentNode = dialog() ?? host) {
  const target = Array.from(scope.querySelectorAll('button')).find((item) => item.textContent?.trim() === label);
  expect(target, label).toBeDefined();
  await click(target!);
}
async function render(matches: BoardMatch[], rev = fixture.revision) {
  const data: BoardData = { ...fixture, matches, revision: rev };
  await act(async () => root.render(createElement(Board, { data, tournamentId: data.tournamentId, features: { announce: false, courtDisable: false } })));
}
async function openMatch(match: BoardMatch) {
  if (!row(match.id)) await click(host.querySelector<HTMLElement>('button[aria-expanded=false]:has(time)')!);
  await click(host.querySelector<HTMLElement>(`[data-match="${match.id}"]`)!);
}
async function confirmCheck() { await click(dialog()!.querySelector<HTMLInputElement>('input[type=checkbox]')!); }
async function scores() {
  const groups = dialog()!.querySelectorAll('[data-score-keys]');
  for (const [index, score] of [13, 8].entries()) {
    await click(Array.from(groups[index].querySelectorAll('button')).find((item) => item.textContent === String(score))!);
  }
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.resetAllMocks();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it.each([[false, true], [true, true], [false, false], [true, false]])('updates calls before a refresh (batch=%s, success=%s)', async (batch, success) => {
  mocks.calls.mockResolvedValue(success ? applied : { ok: false, code: 'unknown' });
  await render([pending, second]);
  if (batch) await button('批次叫場');
  await openMatch(pending);
  if (batch) await openMatch(second);
  await button(batch ? '叫場（2 場）' : '叫場（1 場）');
  expect(mocks.calls).toHaveBeenCalledOnce();
  if (!success) {
    await button('取消');
    expect(row()).toContain('未安排'); expect(courtState()).toBe('gy');
    return;
  }
  expect(row()).toContain('已叫場'); expect(courtState()).toBe('wt');
  expect(row(second.id)).toContain(batch ? '已叫場' : '未安排'); expect(courtState(2)).toBe(batch ? 'wt' : 'gy');
  await render([pending, second], revision - 1);
  expect(row()).toContain('已叫場'); expect(courtState()).toBe('wt');
  await render([pending, second], revision);
  expect(row()).toContain('未安排'); expect(courtState()).toBe('gy');
});

it('shows the rest check between the call controls and the independently scrolling list', async () => {
  const matches = Array.from({ length: 10 }, (_, index): BoardMatch => ({
    ...pending, id: `long-call-${index}`, court: index + 1, matchNo: index + 1, allowedCourts: Array.from({ length: 10 }, (_, n) => n + 1),
    teamAId: `team-a-${index}`, teamBId: `team-b-${index}`,
  }));
  mocks.calls.mockResolvedValueOnce({
    status: 'needs_confirmation', revision: fixture.revision, warningKey: 'call-rest',
    warnings: [{ message: '甲隊在第 4 場後休息不足，最早 23:10 可開始', earliestStartAt: '2099-12-06T15:10:00Z' }],
  }).mockResolvedValueOnce(applied);
  await render(matches);
  await button('批次叫場');
  for (const match of matches) await openMatch(match);
  await button('叫場（10 場）');
  const section = host.querySelector('[aria-label="叫場清單"]')!;
  const restCheck = section.querySelector<HTMLInputElement>('input[aria-label="我已確認以上情況，仍要叫場"]')!;
  const sort = section.querySelector('[aria-label="叫場排序"]')!;
  const first = section.querySelector('[data-call-entry]')!;
  const scrollList = section.querySelector(`.${styles.callContent}`)!;
  expect(section.querySelectorAll('[data-call-entry]')).toHaveLength(10);
  expect(sort.compareDocumentPosition(restCheck) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(restCheck.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(scrollList.contains(restCheck)).toBe(false);
  const submit = [...section.querySelectorAll('button')].find((element) => element.textContent === '叫場（10 場）')!;
  expect(scrollList.contains(submit)).toBe(false);
  expect(submit.disabled).toBe(true);
  await click(submit);
  expect(mocks.calls).toHaveBeenCalledOnce();
  await click(restCheck);
  expect(submit.disabled).toBe(false);
  await click(submit);
  expect(mocks.calls.mock.calls[1][0].get('warningKey')).toBe('call-rest');
});

describeStartRest('single');
describeStartRest('batch');

function describeStartRest(mode: 'single' | 'batch') {
  const batch = mode === 'batch';
  const start = batch ? mocks.batchStart : mocks.boardStart;
  const targets = batch ? [pending, second] : [pending];
  const startLabel = batch ? '開始（2 場）' : '開始';
  const callWarning: LiveBufferWarning = { kind: 'team_buffer', targetId: pending.id, teamId: pending.teamAId!,
    previousMatchId: 'previous', previousFinishedAt: '2099-12-06T15:00:00Z', earliestStartAt: '2099-12-06T15:10:00Z',
    message: '甲隊在第 4 場後休息不足，最早 23:10 可開始' };
  const sameWarning = { ...callWarning, courtNo: pending.court, batchId: 'confirmed-batch' };
  const confirmation = (warningKey: string, warnings: LiveBufferWarning[]): LiveBufferConfirmation => ({
    status: 'needs_confirmation', revision, warningKey, warnings,
  });
  const keys = () => start.mock.calls.map((args) => batch ? (args[0] as FormData).get('warningKey') ?? undefined : args[2]);
  const finish = () => {
    const started = targets.map(({ id }, index) => ({ matchId: id, actualStartedAt: '2099-12-06T15:06:00Z', revision: revision + 1 + index }));
    return batch ? { started, failed: null } : { ...started[0], error: null, savedAt: 1 };
  };
  const startCheck = () => dialog()?.querySelector<HTMLInputElement>('input[aria-label="我已確認以上情況，仍要開始"]');

  async function callAndOpenStart(restConfirmed = true) {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ revision })));
    const batches = targets.map(({ id }) => ({ matchId: id, batchId: sameWarning.batchId }));
    mocks.calls.mockResolvedValueOnce(confirmation('call-key', [callWarning]))
      .mockResolvedValueOnce(restConfirmed ? { ...applied, restConfirmed: true, batches } : applied);
    await render(targets);
    if (batch) await button('批次叫場');
    for (const target of targets) await openMatch(target);
    const callLabel = `叫場（${targets.length} 場）`;
    await button(callLabel);
    await click(host.querySelector<HTMLInputElement>('input[aria-label="我已確認以上情況，仍要叫場"]')!);
    await button(callLabel);
    expect(mocks.calls.mock.calls[1][0].get('warningKey')).toBe('call-key');
    if (batch) await button('全部開始');
    else await openMatch(called);
  }

  function checkWholeBatch() {
    if (!batch) return;
    for (const [form] of start.mock.calls) {
      expect(JSON.parse(form.get('matches')).map(({ matchId }: { matchId: string }) => matchId)).toEqual(targets.map(({ id }) => id));
    }
  }

  it(`${mode} start uses the fresh start key once and closes without asking again`, async () => {
    await callAndOpenStart();
    start.mockResolvedValueOnce(confirmation('start-key', [sameWarning])).mockResolvedValueOnce(finish());
    await button(startLabel);
    expect(keys()).toEqual([undefined, 'start-key']);
    checkWholeBatch();
    expect(startCheck()).toBeUndefined();
    expect(dialog()).toBeNull();
    for (const match of targets) expect(courtState(match.court!)).toBe('lv');
  });

  it.each(['new finish', 'new batch', 'same batch moved in another tab', 'no confirmed success'] as const)(
    `${mode} start asks before sending again after %s`, async (change) => {
      await callAndOpenStart(change !== 'no confirmed success');
      const warning = change === 'new finish' ? { ...sameWarning, previousFinishedAt: '2099-12-06T15:00:00.001Z' }
        : change === 'new batch' ? { ...sameWarning, batchId: 'different-batch' }
          : change === 'same batch moved in another tab' ? { ...sameWarning, courtNo: 3 } : sameWarning;
      start.mockResolvedValueOnce(confirmation('manual-start-key', [warning])).mockResolvedValueOnce(finish());
      await button(startLabel);
      expect(keys()).toEqual([undefined]);
      expect(startCheck()?.checked).toBe(false);
      await button(startLabel);
      expect(start).toHaveBeenCalledOnce();
      await click(startCheck()!);
      await button(startLabel);
      expect(keys()).toEqual([undefined, 'manual-start-key']);
      checkWholeBatch();
      expect(dialog()).toBeNull();
    },
  );

  it(`${mode} start displays the server's newest warning when the automatic retry is refused`, async () => {
    await callAndOpenStart();
    start.mockResolvedValueOnce(confirmation('start-key', [sameWarning]))
      .mockResolvedValueOnce(confirmation('updated-start-key', [sameWarning, { ...sameWarning, teamId: pending.teamBId!, message: '乙隊也需要休息' }]))
      .mockResolvedValueOnce(finish());
    await button(startLabel);
    expect(keys()).toEqual([undefined, 'start-key']);
    expect(startCheck()?.checked).toBe(false);
    expect(dialog()?.textContent).toContain('乙隊也需要休息');
    await click(startCheck()!);
    await button(startLabel);
    expect(keys()).toEqual([undefined, 'start-key', 'updated-start-key']);
    checkWholeBatch();
    expect(dialog()).toBeNull();
  });
}

const operations = [
  { label: '取消叫場', match: called, before: 'wt', after: 'gy', text: '未安排', action: mocks.cancel, result: applied,
    submit: async () => { await button('取消叫場'); await button('取消叫場'); } },
  { label: '取消開始', match: playing, before: 'lv', after: 'gy', text: '未安排', action: mocks.start, result: { ...saved, actualStartedAt: null, matchId: playing.id },
    submit: async () => { await button('取消開始'); await confirmCheck(); await button('取消開始'); } },
  { label: '換已叫場場地', match: called, before: 'wt', after: 'gy', text: '已叫場', action: mocks.calls, result: applied,
    submit: move },
  { label: '換進行中場地', match: playing, before: 'lv', after: 'gy', text: '進行中', action: mocks.adjust, result: { ...saved, conflicts: [] },
    submit: move },
  { label: '取消賽果', match: done, before: 'gy', after: 'gy', text: '未安排', action: mocks.void, result: applied,
    submit: async () => { await button('取消賽果'); await confirmCheck(); await button('取消賽果'); } },
  { label: '記分', match: playing, before: 'lv', after: 'gy', text: '138', action: mocks.score, result: { ...saved, scoreRevision: revision }, feedback: true,
    submit: async () => { await scores(); await button('儲存比分'); } },
  { label: '棄權', match: called, before: 'wt', after: 'gy', text: `0${called.pointsToWin}`, action: mocks.forfeit, result: { ...saved, scoreRevision: revision }, feedback: true,
    submit: async () => { await button('棄權'); await button(called.teamA); await button('確定棄權'); } },
  { label: '回溯更正比分', match: done, before: 'gy', after: 'gy', text: '138', action: mocks.rollback, result: { ...applied, code: 'applied' }, feedback: true,
    submit: async () => {
      mocks.score.mockResolvedValue({ error: propagationBlockMessage([{ stageName: '國小組', matchKey: 'se:r2:m1' }]), savedAt: null });
      mocks.rollback.mockResolvedValueOnce({ ...applied, code: 'preview', voids: [{
        match_id: dependent.id, match_key: 'se:r2:m1', match_no: dependent.matchNo,
        team_a_id: done.teamAId, team_b_id: done.teamBId, status: 'playing', court_no: 3, depth: 1,
        next_a: { kind: 'team', team_id: done.teamBId }, next_b: { kind: 'team', team_id: done.teamAId },
      }], moved: [] });
      await button('更正比分'); await scores(); await button('儲存更正'); await button('回溯更正…'); await confirmCheck(); await button('確定回溯');
    } },
];
async function move() {
  await button('換場地');
  await button('2');
  await button('確定換場地');
}
it.each(operations)('$label projects only the target on success and retires at the returned revision', async ({ match, before, after, text, action, result, feedback, submit }) => {
  action.mockResolvedValue(result);
  await render([match, dependent]); await openMatch(match); await submit();
  expect(dialog()).toBeNull();
  if (!row()) await click(host.querySelector<HTMLElement>('button[aria-expanded=false]:has(time)')!);
  expect(row()).toContain(text); expect(courtState()).toBe(after); expect(courtState(3)).toBe('lv');
  if (submit === move) {
    expect(courtState(2)).toBe(before);
    expect(host.querySelector(`[data-match="${match.id}"] .${styles.courtField}`)?.textContent).toBe('2');
  }
  if (feedback) expect(court()?.hasAttribute('data-feedback')).toBe(true);
  await render([match, dependent], revision - 1);
  expect(row()).toContain(text); expect(courtState()).toBe(after);
  await render([match, dependent], revision);
  expect(courtState()).toBe(before); expect(courtState(2)).toBe('gy');
  if (match.boardStatus === 'dn') expect(row()).toContain('137');
  if (match.boardStatus !== 'dn') expect(row()).toContain(before === 'wt' ? '已叫場' : '進行中');
});
it.each(operations)('$label leaves the board unchanged on failure', async ({ match, before, action, submit }) => {
  action.mockResolvedValue({ ok: false, code: 'unknown', error: '未儲存', savedAt: null, conflicts: [] });
  await render([match, dependent]); await openMatch(match); await submit();
  expect(action).toHaveBeenCalledTimes(submit === operations.at(-1)?.submit ? 2 : 1);
  expect(dialog()).not.toBeNull();
  expect(courtState()).toBe(before); expect(courtState(2)).toBe('gy');
  expect(court()?.hasAttribute('data-feedback')).toBe(false);
  expect(row()).toContain(match.boardStatus === 'dn' ? '137' : before === 'wt' ? '已叫場' : '進行中');
});

it('supports close button, Escape, focus trap and focus restore on the call-mode swap confirmation dialog', async () => {
  const triggerMatch = pending;
  const occupiedCourt = { ...called, id: 'occupied-called', court: 3 };
  await render([triggerMatch, occupiedCourt]);
  await openMatch(triggerMatch);
  const pickCourtButton = host.querySelector<HTMLButtonElement>(`[aria-label$=" 選場地"]`)!;
  await click(pickCourtButton);
  const occupiedSquare = host.querySelector<HTMLButtonElement>('[data-court="3"]')!;
  occupiedSquare.focus();
  await click(occupiedSquare);
  const swapDialog = host.querySelector<HTMLElement>('[role=dialog][aria-labelledby="swap-title"]')!;
  expect(swapDialog).not.toBeNull();
  expect(host.querySelector<HTMLElement>(`.${styles.callContent}`)!.inert).toBe(true);
  expect(host.querySelector<HTMLElement>(`.${styles.schedule}`)!.inert).toBe(true);
  const closeBtn = swapDialog.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')!;
  const swapButtons = [...swapDialog.querySelectorAll<HTMLButtonElement>('button')];
  expect(closeBtn).toBe(swapButtons[0]);
  swapButtons.at(-1)!.focus();
  await act(async () => swapDialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(swapButtons[0]);
  await act(async () => swapDialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(host.querySelector('[role=dialog][aria-labelledby="swap-title"]')).toBeNull();
  expect(Boolean(host.querySelector<HTMLElement>(`.${styles.callContent}`)!.inert)).toBe(false);
  expect(Boolean(host.querySelector<HTMLElement>(`.${styles.schedule}`)!.inert)).toBe(false);
  expect(document.activeElement).toBe(occupiedSquare);
  await click(occupiedSquare);
  await click(host.querySelector<HTMLButtonElement>('[role=dialog][aria-labelledby="swap-title"] button[aria-label="關閉"]')!);
  expect(host.querySelector('[role=dialog][aria-labelledby="swap-title"]')).toBeNull();
  expect(document.activeElement).toBe(occupiedSquare);
});
