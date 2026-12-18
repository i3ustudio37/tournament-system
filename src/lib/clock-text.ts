/**
 * Typed wall-clock text, shared by every organizer time field.
 *
 * Organizers type times on phones and numeric keypads, so the colon is
 * optional: `8`, `800`, `0800` and `08:00` all mean 08:00.  An impossible time
 * is never guessed into a different one — the caller shows its own error.
 */

export const END_OF_DAY_MINUTE = 24 * 60;

export interface ClockTextOptions {
  /** Accept `24:00` (and `2400`, `24`) as the end of the day. */
  allowEndOfDay?: boolean;
}

const FULL_WIDTH_DIGIT = /[０-９]/g;

function toHalfWidth(text: string): string {
  return text
    .replace(FULL_WIDTH_DIGIT, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0))
    .replace(/：/g, ':');
}

/** Minutes from midnight for typed clock text, or `null` when it is not a time. */
export function parseClockText(raw: unknown, options: ClockTextOptions = {}): number | null {
  if (typeof raw !== 'string') return null;

  const text = toHalfWidth(raw.trim());
  let hourText: string;
  let minuteText: string;

  const colon = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (colon) {
    [, hourText, minuteText] = colon;
  } else if (/^\d{1,2}$/.test(text)) {
    hourText = text;
    minuteText = '00';
  } else if (/^\d{3,4}$/.test(text)) {
    hourText = text.slice(0, -2);
    minuteText = text.slice(-2);
  } else {
    return null;
  }

  const hours = Number(hourText);
  const minutes = Number(minuteText);

  if (hours === 24 && minutes === 0) return options.allowEndOfDay ? END_OF_DAY_MINUTE : null;
  if (hours > 23 || minutes > 59) return null;

  return hours * 60 + minutes;
}

/** `HH:MM` for minutes from midnight; the end-of-day sentinel stays `24:00`. */
export function formatClockMinute(minute: number): string {
  if (minute === END_OF_DAY_MINUTE) return '24:00';

  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

/**
 * Typed text tidied to `HH:MM` for display after the field loses focus.
 * Blank and unparseable text come back unchanged so the error stays visible.
 */
export function normalizeClockText(raw: string, options: ClockTextOptions = {}): string {
  const minute = parseClockText(raw, options);

  return minute === null ? raw : formatClockMinute(minute);
}
