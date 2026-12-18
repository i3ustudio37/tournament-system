export function matchOutcomeSlotLabel(matchNo: number, outcome: 'winner' | 'loser'): string {
  return `#${matchNo}${outcome === 'winner' ? '勝隊' : '敗隊'}`;
}

/** A saved public snapshot may still carry the older numbered source text. */
export function normalizeSlotLabel(label: string | null): string | null {
  return typeof label === 'string' && label ? label.replace(/^(?:場次\s+|#)(\d+)\s+([勝敗]隊)$/, '#$1$2') : null;
}
