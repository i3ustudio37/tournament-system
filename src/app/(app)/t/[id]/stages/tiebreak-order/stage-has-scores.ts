export function tiebreakLockedFromEditable(
  map: ReadonlyMap<string, boolean> | null,
  stageId: string,
): boolean | undefined {
  const editable = map?.get(stageId);
  return editable === undefined ? undefined : !editable;
}
