/**
 * Display formatting for tournament fields.
 *
 * Pure string work, kept out of the components so it can be tested without
 * rendering anything.
 *
 * A Postgres `date` is a calendar day with no time and no zone. It is formatted
 * by splitting the string, never by constructing a `Date` —
 * `new Date('2026-08-15')` parses as midnight UTC and then renders in the
 * viewer's local zone, which shows the previous day to anyone west of
 * Greenwich. The value means "the 15th" everywhere, so no zone may touch it.
 */

/** `2026-08-15` → `2026 年 8 月 15 日`. Unrecognised input is returned as-is. */
export function formatEventDate(value: string | null): string | null {
  if (value === null) return null;

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);

  if (!match) return value;

  const [, year, month, day] = match;

  return `${year} 年 ${Number(month)} 月 ${Number(day)} 日`;
}

/** The public path for a slug. Absolute origin is added in the browser. */
export function publicPath(slug: string): string {
  return `/p/${slug}`;
}

/** The stable public URL shared by clipboard and QR actions. */
export function absolutePublicUrl(origin: string, slug: string): string {
  return new URL(publicPath(slug), origin).toString();
}

/**
 * The meta line under a tournament name: the parts that exist, separated by a
 * middle dot. An absent date or venue drops out rather than rendering a dash,
 * so a bare "12 隊" reads as "not stated yet" instead of "empty".
 */
export function summaryLine(parts: {
  eventDate: string | null;
  venue: string | null;
  teamCount: number;
}): string {
  return [
    formatEventDate(parts.eventDate),
    parts.venue,
    `${parts.teamCount} 隊`,
  ]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(' · ');
}

/** Compact calendar range; dates are never converted through the viewer's timezone. */
export function formatEventDateRange(start: string | null, end: string | null): string {
  if (!start) return '尚未設定比賽日';
  const formattedStart = start.replaceAll('-', '/');
  if (!end || start === end) return formattedStart;
  const formattedEnd = end.replaceAll('-', '/');
  return `${formattedStart}–${start.slice(0, 4) === end.slice(0, 4) ? formattedEnd.slice(5) : formattedEnd}`;
}
