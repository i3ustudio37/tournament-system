// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MatchPanel, type PanelInitialUi } from '@/app/(board)/board/[id]/MatchPanel';
import { boardFixture, fixtureNow } from '@/app/style-check/board/fixture';
import { parseApplyCalls } from './forms';
import type { BoardMatch } from './model';
import { propagationBlockMessage } from '@/lib/stages/propagate';
import { RANK_CONFIRM_COPY } from './rank-confirm';

const mocks = vi.hoisted(() => ({ apply: vi.fn(), save: vi.fn(), adjust: vi.fn(), start: vi.fn(), forfeit: vi.fn(), cancel: vi.fn(), rollback: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/actions', () => ({ applyCalls: mocks.apply, cancelBoardCall: mocks.cancel, startBoardMatch: mocks.start, rollbackBoardScore: mocks.rollback }));
vi.mock('@/app/(app)/t/[id]/scoring/actions', () => ({ saveScore: mocks.save, setMatchStart: mocks.start, forfeitMatch: mocks.forfeit }));
vi.mock('server-only', () => ({}));
vi.mock('@/app/(app)/t/[id]/schedule/actions', () => ({ adjustMatch: mocks.adjust }));
// Keep the actual panel logic and controls; dialog focus/animation is covered by browser acceptance.
vi.mock('@/components/ProductDialog', () => ({ ProductDialog: ({ title, children, footer, error }: { title: ReactNode; children?: ReactNode; footer?: ReactNode; error?: string }) => createElement('section', { role: 'dialog' }, title, children, error, footer) }));
let host: HTMLDivElement, root: Root;
const data = boardFixture(16);
const called = data.matches.find((m) => m.boardStatus === 'wt')!;
const live = data.matches.find((m) => m.boardStatus === 'lv')!;
let refresh = vi.fn<() => void>(), close = vi.fn<() => void>(), saved = vi.fn<(match: BoardMatch, a: number, b: number) => void>();
beforeEach(() => {
  vi.clearAllMocks();
  mocks.rollback.mockResolvedValue({ ok: false, code: 'unsupported_cascade' });
  // React's test environment flag is intentionally local to these DOM tests.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  refresh = vi.fn<() => void>(); close = vi.fn<() => void>(); saved = vi.fn<(match: BoardMatch, a: number, b: number) => void>();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
async function render(match: BoardMatch, offline = false, initialUi?: PanelInitialUi, options: { previewOnly?: boolean; onOffline?: () => void } = {}) {
  await act(async () => root.render(createElement(MatchPanel, {
    match, data, now: fixtureNow, offline, initialUi, previewOnly: false, onOffline: vi.fn(),
    onRefresh: refresh, onClose: close, onScoreSaved: saved, ...options,
  })));
}
function panelButton(text: string) {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent === text);
  expect(button, text).toBeDefined();
  return button!;
}
async function click(text: string) {
  await act(async () => panelButton(text).click());
}
describe('MatchPanel uses existing actions and new called move payload', () => {
  it('does not send before confirmation, then applies exactly one move', async () => {
    mocks.apply.mockResolvedValue({ ok: true, revision: 2 });
    await render(called); await click('換場地'); await click('9');
    expect(host.querySelector('p')?.textContent).toBe(`從場地 ${called.court} 換到場地 9`);
    expect(mocks.apply).not.toHaveBeenCalled();
    await click('確定換場地');
    expect(mocks.apply).toHaveBeenCalledOnce();
    expect(parseApplyCalls(mocks.apply.mock.calls[0][0])).toEqual({ calls: [], moves: [{ match_id: called.id, court_no: 9 }] });
    expect(mocks.adjust).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledOnce();
  });
  it('notifies row feedback only when saveScore reports savedAt, then refreshes and closes', async () => {
    mocks.save.mockResolvedValueOnce({ error: '未儲存', savedAt: null }).mockResolvedValueOnce({ error: null, savedAt: 123 });
    await render(live);
    const groups = host.querySelectorAll('[role=group]');
    await act(async () => { groups[0].querySelectorAll('button')[13].click(); groups[1].querySelectorAll('button')[8].click(); });
    await click('儲存比分'); expect(saved).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
    await click('儲存比分');
    expect(saved).toHaveBeenCalledExactlyOnceWith(live, 13, 8, true);
    expect(refresh).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
  });
  it('shows the original blocked correction as muted body feedback and permits retry after editing', async () => {
    const done = data.matches.find((match) => match.boardStatus === 'dn')!;
    const error = propagationBlockMessage([{ stageName: '國小組', matchKey: 'swiss:r3:m1' }]);
    mocks.save.mockResolvedValue({ error, savedAt: null });
    await render(done); await click('更正比分');
    await act(async () => { host.querySelectorAll('[role=group]')[0].querySelectorAll('button')[13].click(); host.querySelectorAll('[role=group]')[1].querySelectorAll('button')[6].click(); });
    await click('儲存更正');
    expect(host.querySelector('[role=alert]')?.textContent).toBe(error);
    expect(host.textContent).toContain('後續場次已計分，無法更正');
    expect(host.textContent).not.toContain('操作未完成');
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === '回溯更正…')).toBe(false);
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === '儲存更正')).toBe(false);
    expect(saved).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
    await act(async () => host.querySelectorAll('[role=group]')[0].querySelectorAll('button')[12].click());
    expect(host.querySelector('[role=alert]')).toBeNull();
    expect([...host.querySelectorAll('button')].find((b) => b.textContent === '儲存更正')?.disabled).toBe(false);
  });
  it('offline permits score editing while disabling server mutations', async () => {
    await render(live, true);
    const groups = host.querySelectorAll('[role=group]');
    await act(async () => { groups[0].querySelectorAll('button')[13].click(); groups[1].querySelectorAll('button')[8].click(); });
    expect([...host.querySelectorAll('button[aria-pressed=true]')].map((b) => b.textContent)).toEqual(['13', '8']);
    await click('儲存比分'); expect(mocks.save).not.toHaveBeenCalled();
    expect([...host.querySelectorAll('button')].find((b) => b.textContent === '換場地')?.disabled).toBe(true);
    expect([...host.querySelectorAll('button')].find((b) => b.textContent === '棄權')?.disabled).toBe(true);
  });
  it('preserves the two-step adjust confirmation for a playing match', async () => {
    const warning = { status: 'needs_confirmation', revision: 3, warningKey: 'move-warning', error: null, savedAt: null,
      conflicts: ['時段重疊'], pendingPlacement: { courtNo: '9', startTime: '10:00' } };
    mocks.adjust.mockResolvedValueOnce(warning).mockResolvedValueOnce({ error: null, savedAt: 123, conflicts: [], pendingPlacement: null });
    await render(live); await click('換場地'); await click('9'); await click('確定換場地');
    expect(close).not.toHaveBeenCalled();
    await click('仍要換場地'); expect(mocks.adjust).toHaveBeenCalledOnce();
    await act(async () => (host.querySelector('input[type=checkbox]') as HTMLInputElement).click());
    await click('仍要換場地');
    expect(mocks.adjust.mock.calls[1][0]).toBe(warning);
    expect(mocks.adjust.mock.calls[1][1].get('confirm')).toBe('1');
    expect(mocks.adjust.mock.calls[1][1].get('warningKey')).toBe('move-warning');
    expect(mocks.apply).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledOnce();
  });
});

it('playing forfeit chooses a side before sending, uses stage win score, and disables undo', async () => {
  const match = { ...live, pointsToWin: 11, scoreA: 6, scoreB: 4 };
  mocks.forfeit.mockResolvedValue({ error: null, savedAt: 123 });
  await render(match); await click('棄權'); await click(match.teamA);
  expect(mocks.forfeit).not.toHaveBeenCalled(); expect(host.textContent).toContain('11：0');
  await click('確定棄權');
  expect(Object.fromEntries(mocks.forfeit.mock.calls[0][1])).toMatchObject({ forfeitSide: 'a', expectedStatus: 'playing', expectedScoreA: '6', expectedScoreB: '4' });
  expect(saved).toHaveBeenCalledExactlyOnceWith(match, 0, 11, false);
});

it.each([
  ['a', undefined, 0, 7],
  ['b', undefined, 7, 0],
  ['a', 3, 3, 7],
  ['b', 3, 7, 3],
] as const)('previews, captures, and finishes a custom forfeit for side %s with losing score %s', async (side, forfeitLoseScore, scoreA, scoreB) => {
  const match = { ...live, pointsToWin: 13, forfeitWinScore: 7, ...(forfeitLoseScore === undefined ? {} : { forfeitLoseScore }) };
  const onUncertain = vi.fn();
  mocks.forfeit.mockRejectedValueOnce(new Error('connection lost'))
    .mockResolvedValueOnce({ error: null, savedAt: 123 });
  await act(async () => root.render(createElement(MatchPanel, {
    match, data, now: fixtureNow, offline: false, previewOnly: false, onOffline: vi.fn(),
    onRefresh: refresh, onClose: close, onScoreSaved: saved, onUncertain,
  })));
  const [loser, winner] = side === 'a' ? [match.teamA, match.teamB] : [match.teamB, match.teamA];
  await click('棄權');
  await click(loser);
  expect(host.textContent).toContain(`${loser}棄權，${winner} 7：${forfeitLoseScore ?? 0} 勝`);
  expect(mocks.forfeit).not.toHaveBeenCalled();

  await click('確定棄權');
  expect(onUncertain).toHaveBeenCalledExactlyOnceWith([
    expect.objectContaining({ id: match.id, operation: { kind: 'forfeit', a: scoreA, b: scoreB } }),
  ]);
  expect(saved).not.toHaveBeenCalled();

  await click('確定棄權');
  expect(mocks.forfeit.mock.calls[1][1].get('forfeitSide')).toBe(side);
  expect(saved).toHaveBeenCalledExactlyOnceWith(match, scoreA, scoreB, false);
});

it('preselects one key per team and allows saving the restored score', async () => {
  await render({ ...live, scoreA: 13, scoreB: 7 }, false, { a: 13, b: 7 });
  const groups = host.querySelectorAll('[role=group]');
  expect([...groups].map((group) => [...group.querySelectorAll('[aria-pressed=true]')].map((key) => key.textContent))).toEqual([['13'], ['7']]);
  expect([...host.querySelectorAll('button')].find((button) => button.textContent === '儲存比分')?.disabled).toBe(false);
});
it('uses existing other inputs for preselected scores over 13', async () => {
  await render(live, false, { a: 15, b: 14 });
  expect([...host.querySelectorAll('input[type=number]')].map((input) => (input as HTMLInputElement).value)).toEqual(['15', '14']);
});
it('leaves ordinary playing scores blank even when the database has scores', async () => {
  await render({ ...live, scoreA: 6, scoreB: 4 });
  expect(host.querySelectorAll('[aria-pressed=true]')).toHaveLength(0);
});

function cascadeFixture() {
  const done = data.matches.find((m) => m.boardStatus === 'dn')!;
  return { ok: true as const, code: 'preview' as const, revision: 3, moved: [], voids: [{ match_id: 'm36-void', match_key: 'se:r2:m1', match_no: 14,
    team_a_id: done.teamAId!, team_b_id: done.teamBId!, score_a: 13, score_b: 6, status: 'done' as const,
    court_no: 1, depth: 1, next_a: { kind: 'team' as const, team_id: done.teamBId! }, next_b: { kind: 'team' as const, team_id: done.teamAId! } }] };
}
async function blockedSave() {
  const done = data.matches.find((m) => m.boardStatus === 'dn')!;
  mocks.save.mockResolvedValue({ error: propagationBlockMessage([{ stageName: '國小組', matchKey: 'se:r2:m1' }]), savedAt: null });
  await render(done); await click('更正比分');
  await act(async () => { host.querySelectorAll('[role=group]')[0].querySelectorAll('button')[13].click(); host.querySelectorAll('[role=group]')[1].querySelectorAll('button')[6].click(); });
  await click('儲存更正');
}
it('offers rollback only after accepted preview and requires checking before apply', async () => {
  const preview = cascadeFixture();
  mocks.rollback.mockResolvedValueOnce(preview).mockResolvedValueOnce({ ok: true, code: 'applied', revision: 4, voidedCount: 1, updatedMatchCount: 2 });
  await blockedSave();
  expect(host.textContent).toContain('後面 1 場已開打，會受影響');
  await click('回溯更正…');
  expect(host.textContent).toContain('我確定以上 1 場比分作廢');
  const done = data.matches.find((m) => m.boardStatus === 'dn')!;
  expect(host.querySelector('small')?.textContent).toBe(`場地 ${done.court} · ${done.divisionName} 預賽 · 第 1 輪 · #${done.matchNo} 改成 ${done.teamA} 13：6 ${done.teamB}`);
  const row = host.querySelector('li')!;
  expect(row.firstElementChild?.textContent).toBe('#14');
  expect(row.querySelector('b')?.textContent).toBe('13：6');
  expect(row.textContent).not.toContain('｜');
  expect([...host.querySelectorAll('button')].find((b) => b.textContent === '確定回溯')?.disabled).toBe(true);
  await act(async () => (host.querySelector('input[type=checkbox]') as HTMLInputElement).click());
  await click('確定回溯');
  expect(mocks.rollback.mock.calls[1][3]).toEqual({ preview: false, expectedRevision: 3, confirm: ['m36-void'] });
  expect(saved).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce(); expect(refresh).toHaveBeenCalledOnce();
});
it('replaces stale list, unchecks and requires confirmation again', async () => {
  const preview = cascadeFixture();
  mocks.rollback.mockResolvedValueOnce(preview).mockResolvedValueOnce({ ...preview, ok: false, code: 'stale_cascade', revision: 4,
    voids: [{ ...preview.voids[0], match_no: 18, depth: 2, next_a: { kind: 'winner_of', match_no: 14 } }] });
  await blockedSave(); await click('回溯更正…');
  await act(async () => (host.querySelector('input[type=checkbox]') as HTMLInputElement).click());
  await click('確定回溯');
  expect(host.textContent).toContain('#18'); expect(host.textContent).toContain('#14勝隊'); expect(host.textContent).toContain('連鎖');
  const tag = [...host.querySelectorAll('li span')].find((span) => span.textContent === '連鎖')!;
  expect(tag.getAttribute('style')).toContain('border-radius: var(--radius-pill)');
  expect((host.querySelector('input[type=checkbox]') as HTMLInputElement).checked).toBe(false);
  expect([...host.querySelectorAll('button')].find((b) => b.textContent === '確定回溯')?.disabled).toBe(true);
  expect(close).not.toHaveBeenCalled();
});
it.each(['unsupported_cascade', 'unsupported_graph'])('retains exact old blocker when preview rejects %s', async (code) => {
  mocks.rollback.mockResolvedValue({ ok: false, code });
  await blockedSave();
  expect(host.querySelector('[role=alert]')?.textContent).toBe(propagationBlockMessage([{ stageName: '國小組', matchKey: 'se:r2:m1' }]));
  expect(host.textContent).toContain('後續場次已計分，無法更正');
  expect(host.textContent).not.toContain('回溯更正');
});

it('guides blocked next-stage corrections to withdrawal without offering rollback', async () => {
  mocks.rollback.mockResolvedValue({ ok: false, code: 'blocked_next_stage' });
  await blockedSave();
  expect(host.textContent).toContain(RANK_CONFIRM_COPY.fullUnwind);
  expect(host.textContent).not.toContain('回溯更正');
  expect(host.textContent).toContain('後續場次已計分，無法更正');
  expect(host.textContent).not.toContain('儲存更正');
  expect(saved).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
});
it('keeps the original blocker when preview rows cannot be resolved', async () => {
  const preview = cascadeFixture();
  mocks.rollback.mockResolvedValue({ ...preview, voids: [{ ...preview.voids[0], team_a_id: 'missing' }] });
  await blockedSave();
  expect(host.querySelector('[role=alert]')?.textContent).toBe(propagationBlockMessage([{ stageName: '國小組', matchKey: 'se:r2:m1' }]));
  expect(host.textContent).not.toContain('回溯更正');
});
it('returns from rollback with Escape on the checkbox and ignores Enter there', async () => {
  mocks.rollback.mockResolvedValue(cascadeFixture());
  await blockedSave(); await click('回溯更正…');
  const checkbox = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  await act(async () => checkbox.click());
  checkbox.focus();
  await act(async () => checkbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(mocks.rollback).toHaveBeenCalledTimes(1);
  await act(async () => checkbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(host.querySelector('input[type=checkbox]')).toBeNull();
  expect(host.textContent).toContain('回溯更正…');
});

it.each(['full-unwind', 'same-stage', 'request-failed', 'timeout'] as const)('waits for correction classification without flashing the generic refusal: %s', async (outcome) => {
  vi.useFakeTimers();
  let resolve!: (value: unknown) => void;
  let reject!: (reason: Error) => void;
  mocks.rollback.mockImplementationOnce(() => new Promise((yes, no) => { resolve = yes; reject = no; }));
  const generic = propagationBlockMessage([{ stageName: '國小組', matchKey: 'se:r2:m1' }]);
  const rendered: string[] = [];
  const observer = new MutationObserver(() => rendered.push(host.textContent ?? ''));
  observer.observe(host, { childList: true, subtree: true, characterData: true });
  try {
    await blockedSave();
    expect(host.textContent).not.toContain('這次沒有存檔');
    expect([...host.querySelectorAll('button')].find(b => b.textContent === '儲存更正')?.disabled).toBe(true);
    if (outcome === 'timeout') await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    else await act(async () => {
      if (outcome === 'request-failed') reject(new Error('preview unavailable'));
      else resolve({ ok: false, code: outcome === 'full-unwind' ? 'blocked_next_stage' : 'unsupported_cascade' });
    });
    if (outcome === 'full-unwind') {
      expect(host.textContent).toContain(RANK_CONFIRM_COPY.fullUnwind);
      expect(rendered.every(text => !text.includes(generic))).toBe(true);
    } else expect(host.querySelector('[role=alert]')?.textContent).toBe(generic);
    expect(saved).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    if (outcome === 'timeout') {
      await act(async () => resolve({ ok: false, code: 'blocked_next_stage' }));
      expect(host.querySelector('[role=alert]')?.textContent).toBe(generic);
    }
  } finally { observer.disconnect(); vi.useRealTimers(); }
});

it.each(['lv', 'wt', 'dn'] as const)('offers cancel start only on a playing match: %s', async (status) => {
  await render(data.matches.find(m => m.boardStatus === status)!);
  expect([...host.querySelectorAll('button')].some(b => b.textContent === '取消開始')).toBe(status === 'lv');
});
it('requires a checkbox for cancel start, sends the existing undo expectation and closes after success', async () => {
  mocks.start.mockResolvedValue({ error: null, savedAt: 123 });
  await render(live); await click('取消開始');
  expect(host.textContent).toContain('取消開始？');
  expect(host.textContent).toContain(`取消後場地 ${live.court} 變空場，這場回到未安排。`);
  expect([...host.querySelectorAll('button')].find(b => b.textContent === '取消開始')?.disabled).toBe(true);
  await click('取消開始'); expect(mocks.start).not.toHaveBeenCalled();
  await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await click('取消開始');
  const form = mocks.start.mock.calls[0][1] as FormData;
  expect(form.get('intent')).toBe('undo');
  expect(form.get('matchId')).toBe(live.id);
  expect(form.get('expectedRevision')).toBe(String(data.revision));
  expect(form.get('expectedStatus')).toBe('playing');
  expect(form.get('expectedStartedAt')).toBe(live.actualStartedAt);
  expect(mocks.start).toHaveBeenCalledOnce(); expect(refresh).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
  expect(saved).not.toHaveBeenCalled();
});
it.each([
  ['這場比賽已有比分，無法復原為待賽，請用記分卡更正。', '這場已輸入比分，無法取消開始。', false],
  ['這場比賽的資料已更新，請重新整理頁面後再試。', '這場比賽的資料已更新，請重新整理頁面後再試。', true],
] as const)('preserves cancel-start refusals and refreshes a version conflict: %s', async (error, expected, needsRefresh) => {
  mocks.start.mockResolvedValue({ error, savedAt: null });
  await render(live); await click('取消開始');
  await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await click('取消開始');
  expect(host.textContent).toContain(expected);
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
  expect(close).not.toHaveBeenCalled(); expect(refresh).toHaveBeenCalledTimes(needsRefresh ? 1 : 0);
});
it('disables both the cancel-start entry and confirmation while offline', async () => {
  await render(live, true);
  expect([...host.querySelectorAll('button')].find(b => b.textContent === '取消開始')?.disabled).toBe(true);
  await click('取消開始'); expect(host.textContent).not.toContain('取消開始？');
  expect(mocks.start).not.toHaveBeenCalled();
});
it('disables the cancel-start confirmation and checkbox while offline', async () => {
  await render(live, true, { view: 'cancel-start' });
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')?.disabled).toBe(true);
  expect([...host.querySelectorAll('button')].find(b => b.textContent === '取消開始')?.disabled).toBe(true);
  expect(mocks.start).not.toHaveBeenCalled();
});
it('returns from cancel-start confirmation without submitting and resets the check', async () => {
  await render(live); await click('取消開始');
  await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await click('返回'); expect(host.textContent).not.toContain('取消開始？');
  await click('取消開始'); expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
  expect(mocks.start).not.toHaveBeenCalled();
});

it('requires a fresh check for each single-start warning response', async () => {
  const first = {
    status: 'needs_confirmation', revision: data.revision, warningKey: 'first',
    warnings: [{ message: '甲隊在第 4 場後休息不足，最早 23:10 可開始', earliestStartAt: '2099-12-06T15:10:00Z' }],
  };
  mocks.start.mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ ...first, warningKey: 'later' })
    .mockResolvedValueOnce({ error: null, savedAt: 123, matchId: called.id,
      actualStartedAt: new Date(fixtureNow).toISOString(), revision: data.revision + 1 });
  await render(called);
  await click('開始');
  const start = () => [...host.querySelectorAll('button')].find((button) => button.textContent === '開始')!;
  const check = () => host.querySelector<HTMLInputElement>('input[aria-label="我已確認以上情況，仍要開始"]')!;
  expect(host.textContent).toContain('甲隊在第 4 場後休息不足');
  expect(start().disabled).toBe(true);
  await click('開始');
  expect(mocks.start).toHaveBeenCalledOnce();
  await act(async () => check().click());
  await click('開始');
  expect(mocks.start.mock.calls[1][2]).toBe('first');
  expect(check().checked).toBe(false);
  expect(start().disabled).toBe(true);
  await act(async () => check().click());
  await click('開始');
  expect(mocks.start.mock.calls[2][2]).toBe('later');
  expect(close).toHaveBeenCalledOnce();
});

const pendingActions = [
  {
    label: '儲存比分', secondary: '棄權', action: mocks.save,
    setup: () => render(live, false, { a: 13, b: 8 }),
    result: { error: '未儲存', savedAt: null },
  },
  {
    label: '開始', secondary: '換場地', action: mocks.start, setup: () => render(called),
    result: { error: '未儲存', actualStartedAt: null, matchId: null, revision: null },
  },
  {
    label: '取消叫場', secondary: '返回', action: mocks.cancel, setup: () => render(called, false, { view: 'cancel' }),
    result: { ok: false, code: 'unknown' },
  },
  {
    label: '確定換場地', secondary: '返回', action: mocks.adjust,
    setup: () => render(live, false, { view: 'move-confirm', targetCourt: 9 }),
    result: { error: '未儲存', savedAt: null },
  },
  {
    label: '確定回溯', secondary: '返回', action: mocks.rollback,
    setup: async () => {
      mocks.rollback.mockResolvedValueOnce(cascadeFixture());
      await blockedSave();
      await click('回溯更正…');
      await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
      mocks.rollback.mockClear();
    },
    result: { ...cascadeFixture(), ok: false, code: 'stale_cascade' },
  },
];

it.each(pendingActions)('shows pending feedback for $label while the action is unresolved', async ({ label, secondary, action, setup, result }) => {
  vi.useFakeTimers();
  let finish!: () => void;
  try {
    await setup();
    action.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(result); }));
    const submit = panelButton(label);
    const back = panelButton(secondary);
    const scoreKeys = [...host.querySelectorAll<HTMLButtonElement>('[data-score-keys] button')];
    expect(submit.disabled).toBe(false);
    await click(label);
    expect(action).toHaveBeenCalledOnce();
    expect.soft(submit.disabled, '確認按鈕立即停用').toBe(true);
    expect.soft(back.disabled, '次要按鈕立即停用').toBe(true);
    if (label === '儲存比分') expect(scoreKeys.length).toBeGreaterThan(0);
    expect.soft(scoreKeys.filter((key) => !key.disabled), '計分鍵立即停用').toHaveLength(0);
    expect(submit.getAttribute('aria-busy')).toBeNull();
    expect(submit.querySelector('svg')).toBeNull();
    await click(label);
    expect(action).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(151));
    expect.soft(submit.disabled, '等待期間確認按鈕持續停用').toBe(true);
    expect.soft(submit.getAttribute('aria-busy'), '超過 150 毫秒後確認按鈕為處理中').toBe('true');
    expect.soft(submit.querySelector('svg'), '超過 150 毫秒後顯示載入圖示').not.toBeNull();

    await act(async () => finish());
    if (label === '確定回溯') {
      // A stale preview requires another check before the next attempt.
      await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
    }
    await act(async () => vi.advanceTimersByTimeAsync(298));
    expect.soft(submit.getAttribute('aria-busy'), '載入圖示至少顯示 300 毫秒').toBe('true');
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(submit.disabled).toBe(false);
    expect(back.disabled).toBe(false);
    expect(scoreKeys.every((key) => !key.disabled)).toBe(true);
    expect(submit.getAttribute('aria-busy')).toBeNull();
    expect(submit.querySelector('svg')).toBeNull();
  } finally {
    await act(async () => finish?.());
    vi.useRealTimers();
  }
});

it('can submit after the preview guard returns before taking the lock', async () => {
  await render(called, false, undefined, { previewOnly: true });
  await click('開始');
  expect(host.textContent).toContain('此頁為樣式預覽。');
  expect(mocks.start).not.toHaveBeenCalled();
  expect(panelButton('開始').disabled).toBe(false);

  mocks.start.mockResolvedValueOnce({ error: '未儲存', actualStartedAt: null, matchId: null, revision: null });
  await render(called);
  await click('開始');
  expect(mocks.start).toHaveBeenCalledOnce();
});

it('can submit a valid move after a move without a target returns inside the action', async () => {
  await render(live, false, { view: 'move-confirm' });
  await click('確定換場地');
  expect(mocks.adjust).not.toHaveBeenCalled();
  expect(panelButton('確定換場地').disabled).toBe(false);

  mocks.adjust.mockResolvedValueOnce({ error: null, savedAt: 123, conflicts: [] });
  await click('返回');
  await click('9');
  await click('確定換場地');
  expect(mocks.adjust).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it('releases pending controls and the action lock when the score request rejects', async () => {
  const onOffline = vi.fn();
  await render(live, false, { a: 13, b: 8 }, { onOffline });
  let reject!: (error: Error) => void;
  mocks.save.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await click('儲存比分');
  expect(mocks.save).toHaveBeenCalledOnce();
  expect.soft(panelButton('儲存比分').disabled, '拒絕前仍在等待結果').toBe(true);
  await act(async () => reject(new Error('network unavailable')));
  expect(onOffline).toHaveBeenCalledOnce();
  expect(panelButton('儲存比分').disabled).toBe(false);

  mocks.save.mockResolvedValueOnce({ error: null, savedAt: 123 });
  await click('儲存比分');
  expect(mocks.save).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledOnce();
});
