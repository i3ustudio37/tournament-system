'use client';

import { useState, type ComponentProps, type FocusEvent } from 'react';
import { Input } from '@/ds';
import { normalizeClockText, parseClockText } from '@/lib/clock-text';

type InputProps = ComponentProps<typeof Input>;

export interface ClockInputProps extends Omit<InputProps, 'type' | 'pattern' | 'inputMode'> {
  /** Accept `24:00` (typed as `2400`, `24` or `24:00`) for a day end. */
  allowEndOfDay?: boolean;
  /** Controlled fields receive the tidied `HH:MM` here when focus leaves. */
  onValueChange?: (value: string) => void;
}

const INVALID_MESSAGE = '請輸入有效時間，例如 0800、800 或 08:00。';
const INVALID_END_MESSAGE = '請輸入有效時間，例如 1800 或 18:00；可用 2400 表示 24:00。';

/**
 * A time field that accepts `0800`, `800`, `8`, `1230` or `08:00` and shows
 * `HH:MM` once focus leaves.  Impossible times stay as typed and are flagged;
 * the server parses with the same rules, so Enter-to-submit works too.
 */
export function ClockInput({ allowEndOfDay = false, onValueChange, onBlur, onChange, invalid, ...rest }: ClockInputProps) {
  const [badText, setBadText] = useState(false);
  const options = { allowEndOfDay };

  const handleBlur = (event: FocusEvent<HTMLInputElement>) => {
    const field = event.currentTarget;
    const text = field.value;
    const next = normalizeClockText(text, options);
    const bad = text.trim() !== '' && parseClockText(text, options) === null;

    setBadText(bad);
    field.setCustomValidity(bad ? (allowEndOfDay ? INVALID_END_MESSAGE : INVALID_MESSAGE) : '');

    if (next !== text) {
      if (onValueChange) onValueChange(next);
      else field.value = next;
    }
    onBlur?.(event);
  };

  return (
    <Input
      {...rest}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      invalid={invalid || badText}
      aria-invalid={invalid || badText || undefined}
      onChange={(event) => {
        if (badText) {
          setBadText(false);
          event.currentTarget.setCustomValidity('');
        }
        onChange?.(event);
      }}
      onBlur={handleBlur}
    />
  );
}
