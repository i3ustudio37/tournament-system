const DAY_MS = 86_400_000;

/** Dates are calendar days and do not depend on the device time zone. */
export function areAdjacentEventDates(earlier: string, later: string): boolean {
  return Date.parse(`${later}T00:00:00Z`) - Date.parse(`${earlier}T00:00:00Z`) === DAY_MS;
}

function shortDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return match === null ? date : `${Number(match[2])}/${Number(match[3])}`;
}

export function eventDayRanges(dates: readonly string[]): { first: string; last: string }[] {
  const ordered = [...new Set(dates)].sort();
  const ranges: { first: string; last: string }[] = [];
  for (let start = 0; start < ordered.length;) {
    let end = start;
    while (end + 1 < ordered.length && areAdjacentEventDates(ordered[end], ordered[end + 1])) end += 1;
    ranges.push({ first: ordered[start], last: ordered[end] });
    start = end + 1;
  }
  return ranges;
}

export function formatEventDayTitle(dates: readonly string[]): string {
  return eventDayRanges(dates).map(({ first, last }) => {
    const firstLabel = shortDate(first);
    return first === last ? firstLabel : `${firstLabel}–${shortDate(last)}`;
  }).join('、');
}
