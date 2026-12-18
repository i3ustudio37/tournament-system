import { describe, expect, it } from 'vitest';

import { groupDoubleElimPrintPages } from '@/app/(app)/t/[id]/bracket/group-double-elim-print-model';
import type { GroupEliminationBracket } from '@/app/(app)/t/[id]/bracket/model';

function groups(count: number, matchesPerGroup: number): GroupEliminationBracket[] {
  return Array.from({ length: count }, (_unused, index) => ({
    groupNo: index + 1,
    label: String.fromCharCode(65 + index),
    entrantCount: 4,
    nodes: Array.from({ length: matchesPerGroup }, (_node, matchIndex) => ({
      key: `gde:g${index + 1}:wb:r1:m${matchIndex + 1}`,
      matchNo: matchIndex + 1,
      a: { name: 'A', score: null, won: false, empty: false },
      b: { name: 'B', score: null, won: false, empty: false },
      conditional: false,
      highlighted: false,
    })),
    placements: [],
    advanceCount: 2,
    champion: null,
  }));
}

describe('group double-elimination print pages', () => {
  it('packs four compact groups on each A4 landscape page', () => {
    const pages = groupDoubleElimPrintPages(groups(6, 5));

    expect(pages.map((page) => page.map((group) => group.label))).toEqual([
      ['A', 'B', 'C', 'D'],
      ['E', 'F'],
    ]);
  });

  it('allocates more page space to larger brackets', () => {
    expect(groupDoubleElimPrintPages(groups(5, 8))).toHaveLength(3);
    expect(groupDoubleElimPrintPages(groups(3, 16)).map((page) => page.length)).toEqual([1, 1, 1]);
    expect(groupDoubleElimPrintPages([])).toEqual([]);
  });
});
