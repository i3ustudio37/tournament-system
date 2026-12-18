/** Actual start time on the tournament's Taipei clock. Missing starts have no prefix. */
export function boardStartTime(startedAt: string | null): string | null {
  if (startedAt === null) return null;
  return new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(startedAt));
}
