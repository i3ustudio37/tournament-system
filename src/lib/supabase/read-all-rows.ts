const DEFAULT_PAGE_SIZE = 1_000;

/** Read an inclusive-range API until it returns the final partial page. */
export async function readAllRows<T>(
  readPage: (from: number, to: number) => Promise<readonly T[]>,
  pageSize = DEFAULT_PAGE_SIZE,
): Promise<T[]> {
  const rows: T[] = [];

  for (let from = 0; ; from += pageSize) {
    const page = await readPage(from, from + pageSize - 1);
    rows.push(...page);

    if (page.length < pageSize) return rows;
  }
}
