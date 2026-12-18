/** Basic board shortcuts leave native form editing and modified keys alone. */
export function boardShortcutAllowed(event: { metaKey: boolean; ctrlKey: boolean; altKey: boolean; isComposing?: boolean }, editing: boolean) {
  return !editing && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing;
}
export interface ScoreDigit { digit: number; at: number }
export function scoreDigit(previous: ScoreDigit | null, digit: number, at: number, maximum: number) {
  const pair = previous ? previous.digit * 10 + digit : digit;
  const combined = previous !== null && at - previous.at < 1000 && at >= previous.at && pair <= maximum;
  return { value: combined ? pair : digit, previous: combined ? null : { digit, at } };
}

export const BOARD_EDITING = 'input,textarea,select,[contenteditable]:not([contenteditable="false"])';
/** Escape may dismiss from choice controls without changing their other shortcuts. */
export const BOARD_ESCAPE_EDITING = 'input:not([type="checkbox"]):not([type="radio"]),textarea,select,[contenteditable]:not([contenteditable="false"])';
export const BOARD_INTERACTIVE = 'button,a[href],input,textarea,select,summary,audio[controls],video[controls],[contenteditable]:not([contenteditable="false"]),[tabindex]:not([tabindex="-1"]),[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="switch"],[role="tab"],[role="menuitem"],[role="slider"],[role="spinbutton"],[role="combobox"],[role="listbox"],[role="option"],[role="textbox"]';

/** Neutral focus confirms; controls retain native Enter except match score buttons. */
export function boardEnterConfirms(focus: { editing: boolean; interactive: boolean; scoreButton: boolean }, scoreShortcut = false) {
  return !focus.editing && (!focus.interactive || (scoreShortcut && focus.scoreButton));
}

/** Score stops lead; every remaining control follows, with close last. */
export function boardScoreTabOrder<T>(controls: readonly T[], scores: readonly T[], close: T | undefined): T[] {
  return [...scores, ...controls.filter((item) => !scores.includes(item) && item !== close), ...(close === undefined ? [] : [close])];
}
