import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('./read', () => ({ readPublicBoard: vi.fn() }));
vi.mock('./rules', () => ({ readPublicRules: vi.fn(), readPublicRulesUncached: vi.fn() }));

import { fixtureBoard, fixtureRules } from './contract-fixture';
import { readPublicPage, retryPublishedRules } from './page-data';
import { readPublicBoard } from './read';
import { readPublicRules, readPublicRulesUncached } from './rules';

describe('readPublicPage', () => {
  beforeEach(() => {
    vi.mocked(readPublicBoard).mockReset();
    vi.mocked(readPublicRules).mockReset();
    vi.mocked(readPublicRulesUncached).mockReset().mockReturnValue(new Promise(() => {}));
  });

  it('reads the board and the rules once each for the same slug', async () => {
    vi.mocked(readPublicBoard).mockResolvedValue(fixtureBoard() as never);
    vi.mocked(readPublicRulesUncached).mockResolvedValue(fixtureRules());

    const page = await readPublicPage('2026-open-k3m9px');

    expect(readPublicBoard).toHaveBeenCalledExactlyOnceWith('2026-open-k3m9px');
    expect(readPublicRulesUncached).toHaveBeenCalledExactlyOnceWith(
      '2026-open-k3m9px', expect.any(AbortSignal), { rejectUnreadablePayload: true },
    );
    expect(readPublicRules).not.toHaveBeenCalled();
    expect(vi.mocked(readPublicRulesUncached).mock.calls[0][1]?.aborted).toBe(false);
    expect(page.board).not.toBeNull();
    expect(page).toHaveProperty('streamedRules');
    if ('streamedRules' in page) {
      await expect(page.streamedRules).resolves.toMatchObject({ status: 'available', rules: { name: '2026 夏季公開賽' } });
    }
  });

  it('published + rules RPC failure → retryable failure, board still served', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(readPublicBoard).mockResolvedValue(fixtureBoard() as never);
    vi.mocked(readPublicRulesUncached).mockRejectedValue(new Error('無法載入競賽規程。'));

    const page = await readPublicPage('2026-open-k3m9px');

    expect(page.board).not.toBeNull();
    expect(page).toHaveProperty('streamedRules');
    if ('streamedRules' in page) await expect(page.streamedRules).resolves.toEqual({ status: 'failed' });
    expect(consoleError).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });

  it('unpublished + rules RPC failure → throws (rules mode is the page; not a 404)', async () => {
    vi.mocked(readPublicBoard).mockResolvedValue(null);
    vi.mocked(readPublicRules).mockRejectedValue(new Error('無法載入競賽規程。'));

    await expect(readPublicPage('2026-open-k3m9px')).rejects.toThrow('無法載入競賽規程。');
  });

  it('API option: unpublished + rules RPC failure → both null (the API keeps its 404), no throw', async () => {
    vi.mocked(readPublicBoard).mockResolvedValue(null);
    vi.mocked(readPublicRules).mockRejectedValue(new Error('無法載入競賽規程。'));

    await expect(readPublicPage('2026-open-k3m9px', { rulesOnlyWhenPublished: true })).resolves.toEqual({
      board: null,
      rules: null,
    });
  });

  it('unpublished + public rules → rules mode data only', async () => {
    vi.mocked(readPublicBoard).mockResolvedValue(null);
    vi.mocked(readPublicRules).mockResolvedValue(fixtureRules());

    const page = await readPublicPage('2026-open-k3m9px');

    expect(page.board).toBeNull();
    expect(page.rules).not.toBeNull();
  });

  it('both null → both null (the route answers 404)', async () => {
    vi.mocked(readPublicBoard).mockResolvedValue(null);
    vi.mocked(readPublicRules).mockResolvedValue(null);

    await expect(readPublicPage('no-such-event-zz9999')).resolves.toEqual({ board: null, rules: null });
  });

  it('a board read failure still throws, whatever the rules did', async () => {
    vi.mocked(readPublicBoard).mockRejectedValue(new Error('無法載入賽事資料。'));
    vi.mocked(readPublicRules).mockResolvedValue(fixtureRules());

    await expect(readPublicPage('2026-open-k3m9px')).rejects.toThrow('無法載入賽事資料。');
  });
});

describe('readPublicPage secondary read deadlines', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(readPublicBoard).mockReset();
    vi.mocked(readPublicRules).mockReset();
    vi.mocked(readPublicRulesUncached).mockReset().mockReturnValue(new Promise(() => {}));
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('API published + hanging rules serves board after exactly 3000ms and logs once', async () => {
    const board = fixtureBoard() as never;
    vi.mocked(readPublicBoard).mockResolvedValue(board);
    vi.mocked(readPublicRulesUncached).mockReturnValue(new Promise(() => {}));
    const settled = vi.fn();
    void readPublicPage('2026-open-k3m9px', { rulesOnlyWhenPublished: true }).then(settled);
    await vi.advanceTimersByTimeAsync(2999);
    expect(settled).not.toHaveBeenCalled();
    const signal = vi.mocked(readPublicRulesUncached).mock.calls[0][1]!;
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    expect(readPublicRules).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledExactlyOnceWith({ board, rules: null });
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      '[public] rules unavailable, board served without them:', 'rules timed out',
    );
  });

  it('streams slow rules after returning the board immediately', async () => {
    const board = fixtureBoard() as never;
    const rules = fixtureRules();
    vi.mocked(readPublicBoard).mockResolvedValue(board);
    vi.mocked(readPublicRulesUncached).mockReturnValue(new Promise((resolve) => setTimeout(() => resolve(rules), 10_000)));
    const page = await readPublicPage('2026-open-k3m9px');
    expect(page.board).toBe(board);
    if (!('streamedRules' in page)) throw new Error('Expected a rules stream');
    const settled = vi.fn();
    void page.streamedRules.then(settled);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith({ status: 'available', rules });
  });

  it('aborts an unanswered web read after 15 seconds and retries with a fresh read', async () => {
    vi.mocked(readPublicBoard).mockResolvedValue(fixtureBoard() as never);
    const page = await readPublicPage('2026-open-k3m9px');
    if (!('streamedRules' in page)) throw new Error('Expected a rules stream');
    const originalSignal = vi.mocked(readPublicRulesUncached).mock.calls[0][1];
    await vi.advanceTimersByTimeAsync(14_999);
    expect(originalSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(page.streamedRules).resolves.toEqual({ status: 'failed' });
    expect(originalSignal?.aborted).toBe(true);

    const rules = fixtureRules();
    vi.mocked(readPublicRulesUncached).mockResolvedValueOnce(rules).mockResolvedValueOnce(null);
    await expect(retryPublishedRules('2026-open-k3m9px')).resolves.toEqual({ status: 'available', rules });
    const retrySignal = vi.mocked(readPublicRulesUncached).mock.calls[1][1];
    expect(retrySignal).not.toBe(originalSignal);
    expect(retrySignal?.aborted).toBe(false);
    await expect(retryPublishedRules('2026-open-k3m9px')).resolves.toEqual({ status: 'absent' });
  });

  it('unpublished rules mode waits for 5000ms rules without a deadline', async () => {
    vi.mocked(readPublicBoard).mockResolvedValue(null);
    const rules = fixtureRules();
    vi.mocked(readPublicRules).mockReturnValue(new Promise((resolve) => setTimeout(() => resolve(rules), 5000)));
    const settled = vi.fn();
    const failed = vi.fn();
    const page = readPublicPage('2026-open-k3m9px').then(settled, failed);
    await vi.advanceTimersByTimeAsync(3000);
    expect(settled).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    await page;
    expect(settled).toHaveBeenCalledExactlyOnceWith({ board: null, rules });
    expect(console.error).not.toHaveBeenCalled();
  });

  it('API option returns both null immediately for unpublished + hanging rules', async () => {
    vi.mocked(readPublicBoard).mockResolvedValue(null);
    vi.mocked(readPublicRules).mockReturnValue(new Promise(() => {}));
    const settled = vi.fn();
    void readPublicPage('2026-open-k3m9px', { rulesOnlyWhenPublished: true }).then(settled);
    // Flush microtasks without advancing the fake clock.
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(settled).toHaveBeenCalledExactlyOnceWith({ board: null, rules: null });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts the rules read alongside the board and aborts it when unpublished', async () => {
    let resolveBoard!: (board: Awaited<ReturnType<typeof readPublicBoard>>) => void;
    vi.mocked(readPublicBoard).mockReturnValue(new Promise((resolve) => { resolveBoard = resolve; }));
    vi.mocked(readPublicRulesUncached).mockReturnValue(new Promise(() => {}));
    vi.mocked(readPublicRules).mockResolvedValue(null);
    const page = readPublicPage('2026-open-k3m9px');
    await vi.advanceTimersByTimeAsync(0);
    expect(readPublicRulesUncached).toHaveBeenCalledOnce();
    const signal = vi.mocked(readPublicRulesUncached).mock.calls[0][1]!;
    expect(signal.aborted).toBe(false);
    resolveBoard(null);
    expect(await page).toEqual({ board: null, rules: null });
    expect(signal.aborted).toBe(true);
    expect(readPublicRules).toHaveBeenCalledOnce();
  });
});
