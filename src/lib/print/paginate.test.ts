import { describe, expect, it } from 'vitest';
import { paginate } from './paginate';

describe('paginate', () => {
  it('moves the entire next time slot to a continuation page and repeats its table header', () => {
    const table = { id: 'schedule', headerHeight: 14 };
    const blocks = [
      { id: '09:00', height: 24, table },
      { id: '09:30A', height: 24, table, keepTogether: '09:30' },
      { id: '09:30B', height: 24, table, keepTogether: '09:30' },
    ];
    expect(paginate(blocks, { first: 70, continuation: 80 })).toEqual([
      [{ block: blocks[0], showHeader: true }],
      [{ block: blocks[1], showHeader: true }, { block: blocks[2], showHeader: false }],
    ]);
  });

  it('charges header height for each new table on the page', () => {
    const blocks = [
      { height: 30, table: { id: 'A', headerHeight: 10 } },
      { height: 25, table: { id: 'B', headerHeight: 10 } },
    ];
    expect(paginate(blocks, { first: 70, continuation: 70 })).toEqual([
      [{ block: blocks[0], showHeader: true }], [{ block: blocks[1], showHeader: true }],
    ]);
  });

  it('never adds an empty page to an empty document or after an exact fit', () => {
    const budgets = { first: 48, continuation: 60 };
    const block = { height: 48 };
    expect(paginate([], budgets)).toEqual([]);
    expect(paginate([block], budgets)).toEqual([[{ block, showHeader: false }]]);
  });

  it('reports when an indivisible block exceeds an empty page', () => {
    expect(() => paginate([{ height: 49 }], { first: 48, continuation: 60 })).toThrow(RangeError);
  });
});
