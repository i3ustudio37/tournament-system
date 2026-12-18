// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Board, type BoardProps } from '@/app/(board)/board/[id]/Board';
import { boardFixture } from '@/app/style-check/board/fixture';
import { MOVED_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import { propagationBlockMessage } from '@/lib/stages/propagate';
import { RANK_CONFIRM_COPY } from './rank-confirm';
import { VOID_COPY } from './void-result';
import { CANCEL_START_COPY } from './cancel-start-copy';
import { emptyCallMode } from './call-mode';
import { parseApplyCalls, parseStartBatchForms } from './forms';
import { matchLabel } from './write-recovery';
import type { BoardData, BoardMatch } from './model';

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(), save: vi.fn(), forfeit: vi.fn(), call: vi.fn(), startAll: vi.fn(), start: vi.fn(), cancel: vi.fn(),
  cancelStart: vi.fn(), adjust: vi.fn(), rollback: vi.fn(), void: vi.fn(), court: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/app/(board)/board/[id]/actions', () => ({
  applyCalls: mocks.call, startBoardMatches: mocks.startAll, startBoardMatch: mocks.start, cancelBoardCall: mocks.cancel,
  rollbackBoardScore: mocks.rollback, voidBoardResult: mocks.void, setCourtDisabled: mocks.court,
}));
vi.mock('@/app/(app)/t/[id]/scoring/actions', () => ({ saveScore: mocks.save, setMatchStart: mocks.cancelStart, forfeitMatch: mocks.forfeit }));
vi.mock('@/app/(app)/t/[id]/schedule/actions', () => ({ adjustMatch: mocks.adjust }));
vi.mock('@/app/(board)/board/[id]/CourtFire', () => ({ CourtFire: () => null }));
vi.mock('@/app/(board)/board/[id]/OpsTab', () => ({ OpsTab: () => null }));
vi.mock('@/app/(board)/board/[id]/InfoTab', () => ({ InfoTab: () => null }));
vi.mock('@/app/(board)/board/[id]/Announcements', () => ({ Announcements: () => null }));

const base = boardFixture(16);
const live = base.matches.find(({ boardStatus }) => boardStatus === 'lv')!;
const called = base.matches.find(({ boardStatus }) => boardStatus === 'wt')!;
const done = base.matches.find(({ boardStatus }) => boardStatus === 'dn')!;
const toCall = base.matches.filter(({ boardStatus, court }) => boardStatus === 'no' && court !== null && !base.matches.some((m) => m.court === court && (m.boardStatus === 'wt' || m.boardStatus === 'lv')));
const revision = base.revision + 3;
const loss = new TypeError('Failed to fetch');
let root: Root;
let host: HTMLDivElement;
let fetched: ReturnType<typeof vi.fn>;
let up: boolean;
let source: BoardData;

function revise(data: BoardData, match: BoardMatch, changes: Partial<BoardMatch>, next = revision) {
  return { ...data, revision: next, matches: data.matches.map((m) => m.id === match.id ? { ...m, ...changes } : m) };
}
const finished = (scoreA: number, scoreB: number): Partial<BoardMatch> => ({ boardStatus: 'dn', status: 'done', scoreA, scoreB, endScores: null });
const playing = (): Partial<BoardMatch> => ({ boardStatus: 'lv', status: 'playing', scoreA: 0, scoreB: 0, endScores: null, actualStartedAt: new Date(base.renderedAt).toISOString() });
function getRevision(value: number) {
  return new Response(JSON.stringify({ revision: value }), { status: 200 });
}
async function render(data: BoardData | null = source, more?: Partial<BoardProps>) {
  await act(async () => root.render(createElement(Board, {
    data, tournamentId: base.tournamentId, features: { announce: false, courtDisable: true },
    scoreActions: { saveScore: mocks.save, forfeitMatch: mocks.forfeit }, moveActions: { adjustMatch: mocks.adjust, applyCalls: mocks.call },
    startAction: mocks.startAll, callAction: mocks.call, courtDisableAction: mocks.court, ...more,
  })));
}
const dialog = () => host.querySelector<HTMLElement>('[role=dialog]')!;
const row = (match: BoardMatch) => host.querySelector<HTMLElement>(`[data-match="${match.id}"]`)!;
const label = (button: Element) => button.textContent?.trim();
function button(name: string | RegExp, scope: ParentNode = host) {
  const result = [...scope.querySelectorAll('button')].find((el) => typeof name === 'string' ? label(el) === name : name.test(label(el) ?? ''));
  expect(result, String(name)).toBeDefined();
  return result!;
}
async function click(target: HTMLElement | string | RegExp, scope?: ParentNode) {
  await act(async () => (target instanceof HTMLElement ? target : button(target, scope)).click());
}
async function open(match: BoardMatch) {
  if (!row(match)) {
    const schedule = host.querySelector('[aria-label=賽程]')!;
    for (const toggle of schedule.querySelectorAll<HTMLButtonElement>('button[aria-expanded=false]')) await click(toggle);
  }
  await click(row(match));
}
async function pick(a: number, b: number) {
  const [left, right] = dialog().querySelectorAll('[data-score-keys]');
  await click(String(a), left);
  await click(String(b), right);
}
function lose(action: ReturnType<typeof vi.fn>, write?: () => BoardData) {
  action.mockImplementationOnce(async () => {
    if (write) source = write();
    up = false;
    throw loss;
  });
}
async function reconnect(floor: number, fail = false) {
  up = true;
  fetched.mockResolvedValueOnce(getRevision(floor));
  if (fail) fetched.mockRejectedValueOnce(loss);
  else fetched.mockResolvedValueOnce(getRevision(floor));
  await act(async () => { window.dispatchEvent(new Event('online')); });
}
function text() { return host.textContent ?? ''; }

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(base.renderedAt);
  up = true;
  source = base;
  fetched = vi.fn(async () => {
    if (!up) throw loss;
    return getRevision(source.revision);
  });
  vi.stubGlobal('fetch', fetched);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each(['儲存比分', '棄權'] as const)('%s', (operation) => {
  it.each([false, true])('reconciles write applied = %s across a failed lookup, a version floor and a delayed snapshot', async (applied) => {
    await render();
    await open(live);
    let submit: string = operation;
    let action = mocks.save;
    let scores: [number, number] = [13, 7];
    if (operation === '棄權') {
      await click('棄權', dialog());
      await click(live.teamA, dialog());
      submit = '確定棄權';
      action = mocks.forfeit;
      scores = [0, live.pointsToWin];
    } else await pick(...scores);
    lose(action, applied ? () => revise(base, live, finished(...scores)) : undefined);
    await click(submit, dialog());
    const headline = `${matchLabel(live)}儲存結果尚未確認`;
    expect(dialog().textContent).toContain(headline);
    expect(row(live).textContent).toContain('尚未確認');
    expect(button(submit, dialog()).disabled).toBe(true);
    if (operation === '儲存比分') {
      await click(host.querySelector<HTMLButtonElement>('[role=dialog] button[aria-label=關閉]')!);
      await open(live);
      expect([...dialog().querySelectorAll('[data-score-keys] [aria-pressed=true]')].map(label)).toEqual(['13', '7']);
    } else expect(dialog().textContent).toContain(`${live.teamA}棄權`);

    const requests = fetched.mock.calls.length;
    await reconnect(revision, true);
    expect(fetched.mock.calls.length - requests).toBe(2);
    expect(dialog().textContent).toContain(headline);
    expect(button(submit, dialog()).disabled).toBe(true);
    fetched.mockResolvedValueOnce(getRevision(revision));
    await click('重新查詢', dialog());
    expect(dialog().textContent).toContain('確認中');
    expect(button(submit, dialog()).disabled).toBe(true);
    await render({ ...source, revision: revision - 1 });
    expect(dialog().textContent).toContain('確認中');
    await render(null);
    expect(dialog().textContent).toContain('確認中');
    await render({ ...source, revision });
    if (applied) {
      expect(text()).toContain(`${matchLabel(live)}比分已儲存`);
      expect(row(live).textContent).not.toContain('尚未確認');
      expect(dialog()).toBeNull();
    } else {
      expect(dialog().textContent).toContain(`${matchLabel(live)}目前仍為原紀錄，可重新送出`);
      expect(button('重新送出', dialog()).disabled).toBe(false);
    }
    expect(action).toHaveBeenCalledOnce();
  });
});

it('shows the changed score and sends with the original expectation until explicitly re-edited', async () => {
  await render();
  await open(live);
  await pick(13, 7);
  const changes = finished(4, 13);
  await render(revise(base, live, changes, base.revision + 1));
  lose(mocks.save);
  await click('儲存比分', dialog());
  expect(Object.fromEntries(mocks.save.mock.calls[0][1])).toMatchObject({
    expectedRevision: String(base.revision), expectedStatus: live.status, expectedScoreA: String(live.scoreA ?? ''),
  });
  await reconnect(revision);
  await render(revise(base, live, changes));
  expect(dialog().textContent).toContain('目前紀錄 4:13');
  expect(button('儲存比分', dialog()).disabled).toBe(true);
  await click('以目前紀錄重新編輯', dialog());
  await click('更正比分', dialog());
  await pick(5, 13);
  mocks.save.mockResolvedValueOnce({ error: MOVED_ERROR, savedAt: null });
  await click('儲存更正', dialog());
  expect(Object.fromEntries(mocks.save.mock.calls[1][1])).toMatchObject({
    expectedRevision: String(revision), expectedStatus: 'done', expectedScoreA: '4', scoreA: '5',
  });
  expect(dialog().textContent).toContain(MOVED_ERROR);
});

it('reports the latest record when a delayed write lands and the original retry is rejected', async () => {
  await render();
  await open(live);
  await pick(13, 7);
  lose(mocks.save);
  await click('儲存比分', dialog());
  await reconnect(base.revision);
  expect(dialog().textContent).toContain('目前仍為原紀錄，可重新送出');
  mocks.save.mockImplementationOnce(async () => {
    source = revise(base, live, finished(13, 7));
    return { error: MOVED_ERROR, savedAt: null };
  });
  await click('重新送出', dialog());
  expect(Object.fromEntries(mocks.save.mock.calls[1][1])).toEqual(Object.fromEntries(mocks.save.mock.calls[0][1]));
  await render();
  expect(dialog().textContent).toContain('目前紀錄 13:7');
  expect(button('以目前紀錄重新編輯', dialog())).toBeDefined();
});

it.each(['2020-01-01', '2099-12-31'])('times out by elapsed time and retains the record when a second lookup fails (%s clock)', async (date) => {
  vi.setSystemTime(new Date(date));
  await render();
  await open(live);
  await pick(13, 7);
  lose(mocks.save);
  await click('儲存比分', dialog());
  await reconnect(revision);
  expect(dialog().textContent).toContain('確認中');
  await act(async () => vi.advanceTimersByTimeAsync(19_999));
  expect(dialog().textContent).toContain('確認中');
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(dialog().textContent).toContain('結果尚未確認');
  fetched.mockRejectedValueOnce(loss);
  await click('重新查詢', dialog());
  expect(dialog().textContent).toContain('結果尚未確認');
  expect(button('儲存比分', dialog()).disabled).toBe(true);
  fetched.mockResolvedValueOnce(getRevision(revision));
  await click('重新查詢', dialog());
  await render({ ...base, revision });
  expect(dialog().textContent).toContain('目前仍為原紀錄，可重新送出');
});

it('shows the offline write warning only after a save is attempted and clears it on reconnect', async () => {
  await render();
  await act(async () => { window.dispatchEvent(new Event('offline')); });
  const warning = '離線中，尚未送出';
  expect(text()).not.toContain(warning);

  await open(live);
  await pick(13, 7);
  expect(text()).not.toContain(warning);
  await click('儲存比分', dialog());
  expect(dialog().textContent).toContain(warning);
  expect(host.querySelector('[role=alert]')?.textContent).toContain(warning);
  expect(mocks.save).not.toHaveBeenCalled();
  expect(row(live).textContent).not.toContain('尚未確認');

  await reconnect(base.revision);
  expect(text()).not.toContain(warning);
  await act(async () => { window.dispatchEvent(new Event('offline')); });
  expect(text()).not.toContain(warning);
});

it('uses the consistent-record copy for a correction with the original score', async () => {
  await render();
  await open(done);
  await click('更正比分', dialog());
  lose(mocks.save);
  await click('儲存更正', dialog());
  await reconnect(base.revision);
  expect(text()).toContain('目前紀錄與送出內容一致');
  expect(row(done).textContent).not.toContain('尚未確認');
});

describe('批次叫場', () => {
  const [first, second] = toCall;
  it.each([false, true])('shows every current call state and offers manual review only (mixed state = %s)', async (applied) => {
    await render();
    await open(first);
    await open(second);
    lose(mocks.call, applied ? () => revise(base, first, { boardStatus: 'wt' }) : undefined);
    await click('叫場（2 場）');
    expect(text()).toContain(`${matchLabel(first)}叫場結果尚未確認`);
    expect(text()).toContain(`${matchLabel(second)}叫場結果尚未確認`);
    expect(row(first).textContent).toContain('尚未確認');
    expect(row(second).textContent).toContain('尚未確認');
    expect(parseApplyCalls(mocks.call.mock.calls[0][0])?.calls.map(({ match_id }) => match_id)).toEqual([first.id, second.id]);

    await reconnect(revision);
    expect(text()).toContain('確認中');
    expect(mocks.call).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(text()).toContain('結果尚未確認');
    await click('重新查詢');
    await render({ ...source, revision });
    expect(text()).toContain(`請核對${matchLabel(first)}與後續場次目前狀態`);
    expect(text()).toContain(`${matchLabel(first)}・${applied ? '已叫場' : '未叫場'}・場地 ${first.court}`);
    expect(text()).toContain(`${matchLabel(second)}・未叫場・場地 ${second.court}`);
    expect(text()).not.toContain('重新送出');
    await click('已核對');
    expect(row(first).textContent).not.toContain('尚未確認');
    expect(row(second).textContent).not.toContain('尚未確認');
  });

  it('lists both sides of a swap from the submitted calls and moves', async () => {
    await render(base, { previewOnly: true, initialUi: { callMode: {
      ...emptyCallMode, active: true,
      entries: [
        { matchId: first.id, kind: 'call', courtNo: called.court, originalCourtNo: first.court },
        { matchId: called.id, kind: 'move', courtNo: first.court, originalCourtNo: called.court },
      ],
      swaps: [{ moveId: called.id, partnerId: first.id, partnerCourt: called.court!, moveCourt: first.court! }],
    } } });
    lose(mocks.call, () => revise(revise(base, first, { boardStatus: 'wt', court: called.court }), called, { court: first.court }));
    await click('確定（叫場 1 場・換場地 1 場）');
    await reconnect(revision);
    await render();
    expect(text()).toContain(`${matchLabel(first)}・已叫場・場地 ${called.court}`);
    expect(text()).toContain(`${matchLabel(called)}・已叫場・場地 ${first.court}`);
    expect(text()).not.toContain('重新送出');
  });
});

describe('全部開始', () => {
  const waiting = base.matches.filter(({ boardStatus }) => boardStatus === 'wt');
  const [first, second] = waiting;
  async function sendStart() {
    await render();
    await click('全部開始');
    await click(`開始（${waiting.length} 場）`, dialog());
    expect(dialog().textContent).toContain(`${matchLabel(first)}開始結果尚未確認`);
    expect(dialog().textContent).toContain(`${matchLabel(second)}開始結果尚未確認`);
    expect(button(/^開始（/, dialog()).disabled).toBe(true);
  }
  it.each([false, true])('reconciles each match after a failed revision lookup (applied = %s)', async (applied) => {
    lose(mocks.startAll, applied ? () => waiting.reduce((data, match) => revise(data, match, playing()), base) : undefined);
    await sendStart();
    await reconnect(revision, true);
    expect(dialog().textContent).toContain('尚未確認');
    expect(button(/^開始（/, dialog()).disabled).toBe(true);
    fetched.mockResolvedValueOnce(getRevision(revision));
    await click('重新查詢', dialog());
    expect(dialog().textContent).toContain('確認中');
    expect(button(/^開始（/, dialog()).disabled).toBe(true);
    await render({ ...source, revision });
    if (applied) {
      expect(text()).toContain(`${matchLabel(first)}已開始`);
      expect(text()).toContain(`${matchLabel(second)}已開始`);
      expect(dialog()).toBeNull();
      expect(row(first).textContent).not.toContain('尚未確認');
    } else {
      expect(dialog().textContent).toContain(`${matchLabel(first)}目前仍為原紀錄，可重新送出`);
      expect(dialog().textContent).toContain(`${matchLabel(second)}目前仍為原紀錄，可重新送出`);
      expect(button(`開始（${waiting.length} 場）`, dialog()).disabled).toBe(false);
    }
    expect(mocks.startAll).toHaveBeenCalledOnce();
  });

  it('does not retry a match that starts while waiting for the pre-retry snapshot', async () => {
    lose(mocks.startAll, () => revise(base, first, playing()));
    await sendStart();
    await reconnect(revision);
    await render();
    source = revise(source, second, playing(), revision + 1);
    await click('開始（1 場）', dialog());
    expect(dialog().textContent).toContain('確認中');
    expect(mocks.startAll).toHaveBeenCalledOnce();
    await render();
    expect(text()).toContain(`${matchLabel(second)}已開始`);
    expect(mocks.startAll).toHaveBeenCalledOnce();
    expect(dialog()).toBeNull();
  });

  it('re-reads before retry, excludes applied matches, and rechecks the rest warning with original expectations', async () => {
    lose(mocks.startAll, () => revise(base, first, playing()));
    await sendStart();
    await reconnect(revision);
    await render();
    expect(text()).toContain(`${matchLabel(first)}已開始`);
    expect(dialog().textContent).toContain(`${matchLabel(second)}目前仍為原紀錄，可重新送出`);
    const warning = {
      status: 'needs_confirmation', revision, warningKey: 'remaining-rest',
      warnings: [{ message: '甲隊休息不足', earliestStartAt: '2099-12-06T15:10:00Z' }],
    };
    mocks.startAll.mockResolvedValueOnce(warning).mockResolvedValueOnce({ started: [], failed: null });
    const reads = fetched.mock.calls.length;
    const refreshes = mocks.refresh.mock.calls.length;
    await click('開始（1 場）', dialog());
    expect(fetched.mock.calls.length).toBeGreaterThan(reads);
    expect(mocks.refresh.mock.calls.length).toBeGreaterThan(refreshes);
    expect(dialog().textContent).toContain('甲隊休息不足');
    const initial = parseStartBatchForms(mocks.startAll.mock.calls[0][0]);
    const retry = parseStartBatchForms(mocks.startAll.mock.calls[1][0]);
    expect(Array.isArray(initial) && Array.isArray(retry)).toBe(true);
    if (!Array.isArray(initial) || !Array.isArray(retry)) throw new Error('expected valid matches');
    expect(retry.map((form) => Object.fromEntries(form))).toEqual([Object.fromEntries(initial[1])]);
    expect(button('開始（1 場）', dialog()).disabled).toBe(true);
    await click(dialog().querySelector<HTMLInputElement>('input[aria-label*="仍要開始"]')!);
    await click('開始（1 場）', dialog());
    expect(mocks.startAll.mock.calls[2][0].get('warningKey')).toBe('remaining-rest');
    expect(dialog()).toBeNull();
  });
});

it('reconciles a changed correction after it writes and loses the response', async () => {
  await render();
  await open(done);
  await click('更正比分', dialog());
  await pick(5, 13);
  lose(mocks.save, () => revise(base, done, finished(5, 13)));
  await click('儲存更正', dialog());
  await reconnect(revision);
  await render();
  expect(text()).toContain(`${matchLabel(done)}比分已儲存`);
});

it('restores a rank-confirmed draft and retries with the same ranking confirmation and match expectation', async () => {
  await render();
  await open(done);
  await click('更正比分', dialog());
  await pick(5, 13);
  mocks.save.mockResolvedValueOnce({ error: null, savedAt: null, confirm: { revision: base.revision, groups: ['甲組'], swaps: [], relabeled: true } });
  await click('儲存更正', dialog());
  const checkbox = dialog().querySelector<HTMLInputElement>('input[type=checkbox]')!;
  expect(dialog().textContent).toContain(RANK_CONFIRM_COPY.check);
  await click(checkbox);
  lose(mocks.save);
  await click(RANK_CONFIRM_COPY.confirm, dialog());
  await click(dialog().querySelector<HTMLButtonElement>('button[aria-label=關閉]')!);
  await open(done);
  expect(dialog().textContent).toContain('甲組名次變動');
  await reconnect(base.revision);
  mocks.save.mockResolvedValueOnce({ error: null, savedAt: 1, scoreRevision: revision });
  await click('重新送出', dialog());
  expect(Object.fromEntries(mocks.save.mock.calls[2][1])).toEqual(Object.fromEntries(mocks.save.mock.calls[1][1]));
  expect(mocks.save.mock.calls[2][1].get('rankingConfirmed')).toBe(String(base.revision));
});

const pendingMatch = { boardStatus: 'no', status: 'pending', scoreA: null, scoreB: null, endScores: null, actualStartedAt: null } as const;

it('lets the same void dialog submit again after a stale revision is refreshed', async () => {
  await render();
  await open(done);
  await click(VOID_COPY.action, dialog());
  const check = () => dialog().querySelector<HTMLInputElement>('input[type=checkbox]')!;
  const newerRevision = base.revision + 1;
  source = { ...base, revision: newerRevision };
  mocks.void.mockImplementation(async (_tournament, _expected, sentRevision) => sentRevision === newerRevision
    ? { ok: true, code: 'applied', revision: newerRevision + 1 }
    : { ok: false, code: 'stale_revision' });

  await click(check());
  await click(VOID_COPY.confirm, dialog());
  expect(mocks.void.mock.calls[0][2]).toBe(base.revision);
  expect(dialog().textContent).toContain(MOVED_ERROR);
  expect(mocks.refresh).toHaveBeenCalledOnce();

  await render();
  await click(check());
  await click(VOID_COPY.confirm, dialog());
  expect(mocks.void.mock.calls.map(([, , sentRevision]) => sentRevision)).toEqual([base.revision, newerRevision]);
  expect(dialog()).toBeNull();
});

it('retries an uncertain void with the revision actually sent, even after newer reads', async () => {
  await render();
  await open(done);
  await click(VOID_COPY.action, dialog());
  await click(dialog().querySelector<HTMLInputElement>('input[type=checkbox]')!);

  const sentRevision = base.revision + 1;
  await render({ ...base, revision: sentRevision });
  lose(mocks.void);
  await click(VOID_COPY.confirm, dialog());
  await reconnect(revision);
  await render({ ...base, revision });
  expect(dialog().textContent).toContain('目前仍為原紀錄，可重新送出');

  mocks.void.mockResolvedValueOnce({ ok: false, code: 'stale_revision' });
  await click('重新送出', dialog());
  expect(mocks.void.mock.calls.map(([, , version]) => version)).toEqual([sentRevision, sentRevision]);
  expect(mocks.void.mock.calls[1][1]).toEqual(mocks.void.mock.calls[0][1]);
});

it.each([
  { name: '開始', match: called, action: mocks.start, patch: playing, finish: '開始' },
  { name: CANCEL_START_COPY.action, match: live, action: mocks.cancelStart, patch: () => pendingMatch, finish: '取消開始', check: true },
  { name: VOID_COPY.action, match: done, action: mocks.void, patch: () => pendingMatch, finish: '取消賽果', check: true },
  { name: '換場地', match: live, action: mocks.adjust, patch: () => ({ court: 9 }), finish: '換場地', court: 9 },
])('uses automatic comparison for $finish', async ({ name, match, action, patch, finish, check, court }) => {
  await render();
  await open(match);
  lose(action, () => revise(base, match, patch()));
  await click(name, dialog());
  if (court) {
    await click(String(court), dialog());
    await click('確定換場地', dialog());
  } else if (check) {
    await click(dialog().querySelector<HTMLInputElement>('input[type=checkbox]')!);
    await click(name, dialog());
  }
  expect(dialog().textContent).toContain('結果尚未確認');
  await reconnect(revision);
  await render();
  expect(text()).toContain(`${matchLabel(match)}已${finish}`);
  expect(dialog()).toBeNull();
  expect(row(match).textContent).not.toContain('尚未確認');
});

it.each([false, true])('manually verifies a called match operation (move = %s)', async (move) => {
  await render();
  await open(called);
  lose(move ? mocks.call : mocks.cancel, () => revise(base, called, move ? { court: 9 } : { boardStatus: 'no' }));
  if (move) {
    await click('換場地', dialog());
    await click('9', dialog());
    await click('確定換場地', dialog());
  } else {
    await click('取消叫場', dialog());
    await click('取消叫場', dialog());
  }
  await reconnect(revision);
  await render();
  expect(dialog().textContent).toContain(`請核對${matchLabel(called)}與後續場次目前狀態`);
  expect(dialog().textContent).toContain(move ? '已叫場・場地 9' : '未叫場');
  expect(dialog().textContent).not.toContain('重新送出');
  await click('已核對', dialog());
  expect(dialog()).toBeNull();
  expect(row(called).textContent).not.toContain('尚未確認');
});

it('requires a manual check of every rollback preview row when the main score matches', async () => {
  const [moved, missing] = toCall;
  const stageWarnings = propagationBlockMessage([{ stageName: '國小組', matchKey: 'se:r2:m1' }]);
  const preview = { ok: true, code: 'preview', revision: base.revision,
    moved: [{ match_id: moved.id, match_key: moved.matchKey, match_no: moved.matchNo, changed: ['a'] }],
    voids: [{ match_id: missing.id, match_key: missing.matchKey, match_no: missing.matchNo,
      team_a_id: done.teamAId, team_b_id: done.teamBId, score_a: 13, score_b: 6, status: 'done',
      court_no: 1, depth: 1, next_a: { kind: 'team', team_id: done.teamBId }, next_b: { kind: 'team', team_id: done.teamAId } }],
  };
  await render();
  await open(done);
  await click('更正比分', dialog());
  await pick(13, 5);
  mocks.save.mockResolvedValueOnce({ error: stageWarnings, savedAt: null });
  mocks.rollback.mockResolvedValueOnce(preview);
  await click('儲存更正', dialog());
  await click('回溯更正…', dialog());
  await click(dialog().querySelector<HTMLInputElement>('input[type=checkbox]')!);
  lose(mocks.rollback, () => {
    const main = revise(base, done, finished(13, 5));
    return { ...main, matches: main.matches.filter(({ id }) => id !== missing.id) };
  });
  await click('確定回溯', dialog());
  await reconnect(revision);
  await render();
  expect(dialog().textContent).toContain(`請核對${matchLabel(done)}與後續場次目前狀態`);
  expect(dialog().textContent).toContain(`${matchLabel(moved)}・未叫場`);
  expect(dialog().textContent).toContain(`${matchLabel(missing)}・目前無法取得場次紀錄`);
  expect(dialog().textContent).not.toContain('重新送出');
  await click('已核對', dialog());
  expect(text()).not.toContain('尚未確認');
});

it.each([false, true])('requires a court toggle to be reviewed manually (enable = %s)', async (enable) => {
  const court = 4;
  const withCourtDisabled = (data: BoardData, disabled: boolean, version = data.revision) =>
    ({ ...data, revision: version, courts: data.courts.map((row) => row.courtNo === court ? { ...row, disabled } : row) });
  source = withCourtDisabled(base, enable);
  await render();
  await click('場地停用');
  const toggle = dialog().querySelector<HTMLButtonElement>(`[role=switch][aria-label="場地 ${court}"]`)!;
  lose(mocks.court, () => withCourtDisabled(base, !enable, revision));
  await click(toggle);
  expect(text()).toContain(`場地 ${court} ${enable ? '啟用' : '停用'}結果尚未確認`);
  await reconnect(revision);
  await render();
  expect(text()).toContain(`請核對場地 ${court} 目前狀態`);
  expect(text()).toContain(`場地 ${court}・${enable ? '啟用' : '停用'}`);
  expect(text()).not.toContain('重新送出');
  await click('已核對');
  expect(text()).not.toContain('結果尚未確認');
});

it('checks whether restoring a saved score took effect without losing the saved scores', async () => {
  await render();
  await open(live);
  await pick(13, 7);
  mocks.save.mockResolvedValueOnce({ error: null, savedAt: 1, scoreRevision: base.revision + 1 });
  await click('儲存比分', dialog());
  const stored = revise(base, live, finished(13, 7), base.revision + 1);
  lose(mocks.save, () => revise(stored, live, { status: 'playing', boardStatus: 'lv' }));
  await click('復原');
  await render(stored);
  expect(text()).toContain(`${matchLabel(live)}復原結果尚未確認`);
  await reconnect(revision);
  await render();
  expect(text()).toContain(`${matchLabel(live)}已復原為進行中`);
});
