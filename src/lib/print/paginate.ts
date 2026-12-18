export interface PrintBlock {
  height: number;
  /** Adjacent blocks with this key are an indivisible group. */
  keepTogether?: string;
  /** Adjacent rows of the same table share a header on each page. */
  table?: { id: string; headerHeight: number };
}

export interface PrintPlacement<Block extends PrintBlock> {
  block: Block;
  showHeader: boolean;
}

export interface PrintPaginationBudget {
  first: number;
  continuation: number;
}

function placeGroup<Block extends PrintBlock>(group: readonly Block[], precedingTable?: string) {
  let height = 0;
  let tableId = precedingTable;
  const placements = group.map(block => {
    const showHeader = block.table !== undefined && block.table.id !== tableId;
    height += block.height + (showHeader ? block.table?.headerHeight ?? 0 : 0);
    tableId = block.table?.id;
    return { block, showHeader };
  });
  return { height, placements, tableId };
}

/** Heights and budgets are in CSS pixels. Split oversized input before calling. */
export function paginate<Block extends PrintBlock>(
  blocks: readonly Block[],
  budgets: PrintPaginationBudget,
): PrintPlacement<Block>[][] {
  const pages: PrintPlacement<Block>[][] = [];
  let page: PrintPlacement<Block>[] = [];
  let used = 0;
  let tableId: string | undefined;

  for (let start = 0; start < blocks.length;) {
    const key = blocks[start].keepTogether;
    let end = start + 1;
    while (key !== undefined && end < blocks.length && blocks[end].keepTogether === key) end++;

    const group = blocks.slice(start, end);
    let placement = placeGroup(group, tableId);
    let budget = pages.length === 0 ? budgets.first : budgets.continuation;
    if (page.length > 0 && used + placement.height > budget) {
      pages.push(page);
      page = [];
      used = 0;
      budget = budgets.continuation;
      placement = placeGroup(group);
    }
    if (used + placement.height > budget) {
      throw new RangeError('A print block or keep-together group exceeds the page content height.');
    }

    page.push(...placement.placements);
    used += placement.height;
    tableId = placement.tableId;
    start = end;
  }

  if (page.length > 0) pages.push(page);
  return pages;
}
