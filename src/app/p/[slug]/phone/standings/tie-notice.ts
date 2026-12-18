import { tieNoticeText } from '@/lib/stages/ranking-text';

const METHODS: Readonly<Record<string, 'lot' | 'playoff'>> = { 抽籤: 'lot', 加賽: 'playoff' };

/** The line under a phone standings table, from the same rule as the organizer and desktop pages. */
export function viewTieNoticeText(rows: readonly { resolution: string | null; tiedPending: boolean }[]): string {
  const methods = rows.flatMap((row) => (row.resolution === null ? [] : [METHODS[row.resolution] ?? row.resolution]));
  return tieNoticeText(methods, rows.some((row) => row.tiedPending));
}
