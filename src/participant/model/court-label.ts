/** A match's named venue, numbered court, or the caller's unassigned label. */
export function matchCourtLabel<Fallback extends string | null | undefined>(
  courtNo: number | null | undefined,
  name: string | null | undefined,
  unassigned: Fallback,
): string | Fallback {
  if (courtNo == null) return unassigned;
  const trimmedName = name?.trim();
  const numbered = `場地 ${courtNo}`;
  return trimmedName && trimmedName !== numbered ? trimmedName : numbered;
}
