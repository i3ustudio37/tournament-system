import type { PublicTournamentV1 } from '@contract/v1';

/** 「日期待定」在網址的寫法；寬版不認得，會照舊退回第一天。 */
export const TBD_DAY = 'tbd';

/** 網址 `?day=` 的值：賽事日的 `dayOrder`（1 起算，同整頁既有的 `day`）、日期待定，或沒指定。 */
export type DayParam = number | typeof TBD_DAY | null;

/** 手機寬賽程的比賽日在網址 `?day=`。 */
export function parseDayParam(value: string | null | undefined): DayParam {
  if (value === TBD_DAY) return TBD_DAY;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;

  const order = Number(value);

  return Number.isSafeInteger(order) ? order : null;
}

/** 網址的值對到的日期（日期待定是 `null`）；沒指定或不在賽事日裡就是 undefined。 */
export function dateOfDayParam(snapshot: PublicTournamentV1, param: DayParam): string | null | undefined {
  if (param === TBD_DAY) return null;
  return param === null ? undefined : snapshot.schedule.days.find((day) => day.dayOrder === param)?.date;
}

export function dayParamOfDate(snapshot: PublicTournamentV1, date: string | null): DayParam {
  return date === null ? TBD_DAY : snapshot.schedule.days.find((day) => day.date === date)?.dayOrder ?? null;
}

/** 把 href 的 `day` 換成這個值；`null` 就拿掉。其餘參數與 hash 原樣保留。 */
export function withDayParam(href: string, param: DayParam): string {
  const hashAt = href.indexOf('#');
  const hash = hashAt === -1 ? '' : href.slice(hashAt);
  const [path, search = ''] = (hashAt === -1 ? href : href.slice(0, hashAt)).split('?');
  const params = new URLSearchParams(search);

  if (param === null) params.delete('day');
  else params.set('day', String(param));

  const encoded = params.toString();

  return `${encoded.length === 0 ? path : `${path}?${encoded}`}${hash}`;
}
