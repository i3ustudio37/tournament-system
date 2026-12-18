import { describe, expect, it, vi } from 'vitest';

import { readRevisionConsistentSnapshot } from './revision-snapshot';

describe('readRevisionConsistentSnapshot', () => {
  it('re-reads the data when the revision changes during the first attempt', async () => {
    const revisions = [4, 5, 5, 5];
    const readRevision = vi.fn(async () => revisions.shift() ?? 5);
    const readSnapshot = vi
      .fn<() => Promise<{ version: number }>>()
      .mockResolvedValueOnce({ version: 4 })
      .mockResolvedValueOnce({ version: 5 });

    await expect(readRevisionConsistentSnapshot(readRevision, readSnapshot)).resolves.toEqual({
      revision: 5,
      data: { version: 5 },
    });
    expect(readSnapshot).toHaveBeenCalledTimes(2);
  });

  it('fails closed when every bounded attempt crosses a revision', async () => {
    const revisions = [4, 5, 5, 6];
    const readRevision = vi.fn(async () => revisions.shift() ?? 6);
    const readSnapshot = vi.fn(async () => ({ version: 0 }));

    await expect(readRevisionConsistentSnapshot(readRevision, readSnapshot)).rejects.toThrow(
      '無法載入一致的賽事資料',
    );
    expect(readSnapshot).toHaveBeenCalledTimes(2);
  });
});
