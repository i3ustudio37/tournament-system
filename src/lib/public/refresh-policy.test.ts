import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRefreshController, pollIntervalMs, publicBoardActive } from './refresh-policy';

describe('public board refresh policy', () => {
  it.each([
    [true, 'live', false, 180_000],
    [true, 'connecting', false, 15_000],
    [true, 'offline', false, 15_000],
    [true, 'live', true, 15_000],
    [false, 'live', false, null],
    [false, 'connecting', false, 180_000],
    [false, 'offline', false, 180_000],
    [false, 'live', true, 180_000],
  ] as const)('U1 uses the interval table for active=%s, link=%s, offline=%s', (active, link, httpOffline, expected) => {
    expect(pollIntervalMs({ active, link, httpOffline })).toBe(expected);
  });

  it.each([
    ['a match is in progress', 2, false, true],
    ['before any matches start', 0, false, false],
    ['between rounds', 0, false, false],
    ['no fixtures today', 0, false, false],
    ['all matches are complete', 0, true, false],
    ['completion takes precedence over the playing count', 1, true, false],
  ] as const)('U2 determines match activity when %s', (_case, playingCount, complete, expected) => {
    expect(publicBoardActive({ playingCount, complete })).toBe(expected);
  });

  it('U2 uses the same server playing count for the refresh policy and header', () => {
    const board = readFileSync(new URL('../../app/p/[slug]/PublicBoard.tsx', import.meta.url), 'utf8');
    expect(board).toContain('active={publicBoardActive({ playingCount: priority.now.length, complete: progress.complete })}');
    expect(board).toContain('`進行中 ${priority.now.length} 場`');
  });
});

describe('public board refresh controller', () => {
  afterEach(() => vi.useRealTimers());

  it('uses the injected elapsed time when the idle timer fires early', () => {
    vi.useFakeTimers();
    let elapsed = 0;
    const onPausedChange = vi.fn();
    const controller = createRefreshController({
      isVisible: () => true,
      isChecking: () => false,
      onRefresh: vi.fn(),
      onPausedChange,
      now: () => elapsed,
    });
    elapsed = 1_799_900;
    vi.advanceTimersByTime(1_800_000);
    expect(onPausedChange).not.toHaveBeenCalled();

    elapsed = 1_800_000;
    vi.advanceTimersByTime(100);
    expect(onPausedChange).toHaveBeenCalledExactlyOnceWith(true);
    expect(vi.getTimerCount()).toBe(0);
    controller.dispose();
  });
});
