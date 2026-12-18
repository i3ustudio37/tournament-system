import { describe, expect, it, vi } from 'vitest';

import { readAllRows } from './read-all-rows';

describe('readAllRows', () => {
  it('reads a tournament above the 1,000-row API limit without losing either division', async () => {
    const stored = [
      ...Array.from({ length: 528 }, (_, index) => ({ division: 'a', index })),
      ...Array.from({ length: 528 }, (_, index) => ({ division: 'b', index })),
    ];
    const readPage = vi.fn(async (from: number, to: number) => stored.slice(from, to + 1));

    const rows = await readAllRows(readPage);

    expect(readPage.mock.calls).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(rows).toHaveLength(1056);
    expect(rows.filter((row) => row.division === 'a')).toHaveLength(528);
    expect(rows.filter((row) => row.division === 'b')).toHaveLength(528);
  });

  it('performs a final empty read when the row count is an exact page multiple', async () => {
    const stored = Array.from({ length: 4 }, (_, index) => index);
    const readPage = vi.fn(async (from: number, to: number) => stored.slice(from, to + 1));

    await expect(readAllRows(readPage, 2)).resolves.toEqual(stored);
    expect(readPage.mock.calls).toEqual([
      [0, 1],
      [2, 3],
      [4, 5],
    ]);
  });
});
