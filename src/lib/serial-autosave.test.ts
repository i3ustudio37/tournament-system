import { describe, expect, it } from 'vitest';
import { SerialAutosave, type SaveResult } from './serial-autosave';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('serial autosave', () => {
  it('keeps all flush callers waiting for the last queued write', async () => {
    const first = deferred<SaveResult<string, number>>();
    const last = deferred<SaveResult<string, number>>();
    const editor = new SerialAutosave('A', 1, (_, token) => token === 1 ? first.promise : last.promise);
    editor.edit('B');
    const initial = editor.flush();
    editor.edit('C');
    const queued = editor.flush();
    expect(queued).toBe(initial);
    let finished = false;
    void queued.then(() => { finished = true; });
    first.resolve({ ok: true, token: 2 });
    await Promise.resolve();
    expect(finished).toBe(false);
    last.resolve({ ok: true, token: 3 });
    await queued;
    expect(editor.getSnapshot()).toMatchObject({ value: 'C', dirty: false, phase: 'saved' });
  });

  it('adopts a deferred external snapshot when a draft is restored to the saved value', () => {
    const editor = new SerialAutosave('A', 1, async () => ({ ok: true, token: 3 }));
    editor.edit('draft'); editor.sync('C', 2); editor.edit('A');
    expect(editor.getSnapshot()).toMatchObject({ value: 'C', dirty: false });
  });

  it('adopts a newer external revision after a pending save, but never a stale one', async () => {
    const response = deferred<SaveResult<string, number>>();
    const editor = new SerialAutosave('A', 1, () => response.promise);
    editor.edit('B'); const work = editor.flush(); editor.sync('C', 3); editor.sync('B', 2);
    response.resolve({ ok: true, token: 2 }); await work;
    expect(editor.getSnapshot()).toMatchObject({ value: 'C', dirty: false });
    editor.sync('B', 2);
    expect(editor.getSnapshot().value).toBe('C');
  });
  it('coalesces quick edits, advances only its acknowledged token and keeps the newest input', async () => {
    const first = deferred<SaveResult<string, number>>();
    const calls: [string, number][] = [];
    const editor = new SerialAutosave('A', 1, async (value, token) => {
      calls.push([value, token]);
      return calls.length === 1 ? first.promise : { ok: true, token: 3 };
    });
    editor.edit('B');
    const work = editor.flush();
    editor.edit('C'); void editor.flush();
    editor.edit('D'); void editor.flush();
    editor.sync('external', 0);
    expect(calls).toEqual([['B', 1]]);
    first.resolve({ ok: true, token: 2 });
    await work;
    expect(calls).toEqual([['B', 1], ['D', 2]]);
    expect(editor.getSnapshot()).toMatchObject({ value: 'D', dirty: false, phase: 'saved' });
  });

  it('retains a failed draft and does not adopt a newer external revision before retry', async () => {
    const tokens: number[] = [];
    const editor = new SerialAutosave('A', 1, async (_, token) => { tokens.push(token); return { ok: false, error: 'conflict' }; });
    editor.edit('B'); await editor.flush();
    editor.sync('C', 2);
    await editor.flush();
    expect(tokens).toEqual([1, 1]);
    expect(editor.getSnapshot()).toMatchObject({ value: 'B', dirty: true, error: 'conflict' });
  });

  it('does not lose input typed while a blur save is pending or save it before its own blur', async () => {
    const response = deferred<SaveResult<string, string>>();
    const editor = new SerialAutosave('A', 'A', () => response.promise);
    editor.edit('B'); const work = editor.flush(); editor.edit('BC');
    response.resolve({ ok: true, token: 'B', value: 'B' }); await work;
    expect(editor.getSnapshot()).toMatchObject({ value: 'BC', dirty: true, phase: 'draft' });
  });

  it('preserves uncertainty instead of reporting a network exception as success', async () => {
    const editor = new SerialAutosave('A', 1, async () => { throw new Error('offline'); });
    editor.edit('B'); await editor.flush();
    expect(editor.getSnapshot()).toMatchObject({ value: 'B', dirty: true, phase: 'error' });
    expect(editor.getSnapshot().error).toContain('無法確認');
  });

  it('adopts fresh data only while clean and uses normalized server values', async () => {
    const editor = new SerialAutosave('A', 1, async () => ({ ok: true, token: 3, value: 'C' }));
    editor.sync('B', 2); expect(editor.getSnapshot().value).toBe('B');
    editor.edit(' C '); await editor.flush();
    expect(editor.getSnapshot()).toMatchObject({ value: 'C', dirty: false });
  });
});
