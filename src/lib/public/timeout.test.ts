import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PUBLIC_SECONDARY_READ_TIMEOUT_MS, withAbortTimeout, withTimeout } from './timeout';

describe('withTimeout', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('returns the original value before the deadline', async () => {
    expect(PUBLIC_SECONDARY_READ_TIMEOUT_MS).toBe(3000);
    const result = withTimeout(new Promise<string>((resolve) => setTimeout(() => resolve('value'), 100)), 3000, 'rules');
    await vi.advanceTimersByTimeAsync(100);
    await expect(result).resolves.toBe('value');
  });

  it('rejects after the deadline with the fixed message', async () => {
    const result = withTimeout(new Promise<never>(() => {}), 3000, 'rules');
    const assertion = expect(result).rejects.toThrow('rules timed out');
    await vi.advanceTimersByTimeAsync(3000);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears the timer after resolve', async () => {
    await expect(withTimeout(Promise.resolve('value'), 3000, 'rules')).resolves.toBe('value');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves rejection and clears its timer', async () => {
    const error = new Error('RPC failed');
    await expect(withTimeout(Promise.reject(error), 3000, 'rules')).rejects.toBe(error);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores a late rejection after timing out', async () => {
    let reject!: (error: Error) => void;
    const result = withTimeout(new Promise<never>((_, fail) => { reject = fail; }), 3000, 'rules');
    const assertion = expect(result).rejects.toThrow('rules timed out');
    await vi.advanceTimersByTimeAsync(3000);
    await assertion;
    reject(new Error('late'));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('withAbortTimeout', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('aborts a hung request and preserves the timeout message when abort rejects', async () => {
    let signal!: AbortSignal;
    const result = withAbortTimeout((value) => {
      signal = value;
      return new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }, 3000, 'rules');
    const assertion = expect(result).rejects.toThrow('rules timed out');
    await vi.advanceTimersByTimeAsync(2999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
    expect(signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not abort a fast read', async () => {
    let signal!: AbortSignal;
    await expect(withAbortTimeout(async (value) => {
      signal = value;
      return 'value';
    }, 3000, 'rules')).resolves.toBe('value');
    await vi.advanceTimersByTimeAsync(3000);
    expect(signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears the deadline after a read fails', async () => {
    let signal!: AbortSignal;
    await expect(withAbortTimeout(async (value) => {
      signal = value;
      throw new Error('RPC failed');
    }, 3000, 'rules')).rejects.toThrow('RPC failed');
    await vi.advanceTimersByTimeAsync(3000);
    expect(signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
