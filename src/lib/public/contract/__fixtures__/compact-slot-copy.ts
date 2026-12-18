/** Apply the approved copy to a frozen wire without rewriting the archived fixture. */
export function compactSlotCopy(match: { slotALabel: string | null; slotBLabel: string | null }) {
  const compact = (label: string | null) => label?.replace(/^場次 (\d+) ([勝敗]隊)$/, '#$1$2') ?? null;
  return { slotALabel: compact(match.slotALabel), slotBLabel: compact(match.slotBLabel) };
}
