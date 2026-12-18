/** Initial snapshots never count as newly inserted rows. */
export function newRowIds(previous: readonly { id: string }[] | null, next: readonly { id: string }[]): Set<string> {
  if (previous === null) return new Set();
  const ids = new Set(previous.map((row) => row.id));
  return new Set(next.filter((row) => !ids.has(row.id)).map((row) => row.id));
}
