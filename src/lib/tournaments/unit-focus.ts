/** Prefer the following input, then the preceding input, then the add button. */
export function unitFocusTarget(keys: readonly number[], removed: number): number | null {
  const index = keys.indexOf(removed);
  return index < 0 ? null : keys[index + 1] ?? keys[index - 1] ?? null;
}
