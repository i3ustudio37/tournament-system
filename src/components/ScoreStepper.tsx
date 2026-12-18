'use client';

/**
 * One side's score for the scoring panel and schedule editor.
 *
 *  1. **The buttons are the primary input.** Controls use `--control-lg`
 *     and exceed the touch target floor.
 *  2. **The number is still typed if you want to.** A referee catching up three
 *     ends at once should not tap `+` eleven times, so the readout is a real
 *     numeric input, not a label. `inputMode="numeric"` brings up the digits
 *     keypad rather than the full keyboard.
 *  3. **It cannot leave the legal range.** `max` is the stage's own points cap
 *     so the stepper stops where the server would refuse. Clamping here is a
 *     courtesy, not the check — the Server Action validates every payload.
 *
 * Controlled so the form value and visible score stay in sync.
 */

import { Button, IconButton, Input } from '@/ds';
import styles from './ScoreStepper.module.css';

export interface ScoreStepperProps {
  /** Used for the input id and to tie the label to it. */
  id: string;
  /** Form field name. Omit for a control whose value is submitted elsewhere. */
  name?: string;
  /** Whose score this is — usually the team name. */
  label: string;
  value: number;
  onValueChange: (value: number) => void;
  min?: number;
  max: number;
  disabled?: boolean;
  /** The scoring desk uses a larger display-face score readout. */
  panelSize?: boolean;
  showShortcuts?: boolean;
}

export function ScoreStepper({
  id,
  name,
  label,
  value,
  onValueChange,
  min = 0,
  max,
  disabled = false,
  panelSize = false,
  showShortcuts = false,
}: ScoreStepperProps) {
  const clamp = (next: number): number => Math.min(max, Math.max(min, next));

  const handleText = (text: string): void => {
    if (text.trim() === '') {
      onValueChange(min);
      return;
    }

    if (!/^\d+$/.test(text.trim())) return;

    onValueChange(clamp(Number(text.trim())));
  };

  return (
    <div className={styles.stepper}>
      <label
        htmlFor={id}
        className={styles.label}
        title={label}
      >
        {label}
      </label>

      <div
        className={`${styles.controls}${panelSize ? ` ${styles.panelControls}` : ''}${showShortcuts ? ` ${styles.withShortcuts}` : ''}`}
      >
        <IconButton
          icon="minus"
          variant="secondary"
          size="lg"
          type="button"
          disabled={disabled || value <= min}
          aria-label={`${label} 減一分`}
          onClick={() => onValueChange(clamp(value - 1))}
          className={styles.adjustButton}
        />

        {/*
          `minWidth: 0` on a wrapper, not on the control. A grid item defaults to
          `min-width: auto`, which is its content's minimum — and `Input`'s own
          wrapper carries fixed padding plus a text field whose default `size`
          asks for twenty characters. Without this the middle column refuses to
          shrink, the row grows past the panel, and the `+` button ends up off
          the right-hand edge. The design system's `Input`
          applies `style` to the field itself, so the reset has to live here.
        */}
        <div className={`${styles.inputFrame}${panelSize ? ` ${styles.panelInputFrame}` : ''}`}>
          <Input
            id={id}
            name={name}
            size="lg"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            disabled={disabled}
            value={String(value)}
            onChange={(event: React.ChangeEvent<HTMLInputElement>) => handleText(event.target.value)}
            onFocus={(event: React.FocusEvent<HTMLInputElement>) => event.target.select()}
            className={styles.scoreInput}
            style={{
              textAlign: 'center',
              font: panelSize
                ? 'var(--fw-bold) var(--fs-3xl)/1 var(--font-display)'
                : 'var(--fw-bold) var(--fs-2xl)/1 var(--font-mono)',
              fontVariantNumeric: 'tabular-nums',
              width: '100%',
            }}
          />
        </div>

        <IconButton
          icon="plus"
          variant="secondary"
          size="lg"
          type="button"
          disabled={disabled || value >= max}
          aria-label={`${label} 加一分`}
          onClick={() => onValueChange(clamp(value + 1))}
          className={styles.adjustButton}
        />
        {showShortcuts && <div className={styles.shortcuts}>
          <Button type="button" variant="ghost" size="lg" disabled={disabled}
            aria-label={`${label} 設為 ${min}`} onClick={() => onValueChange(min)}>{min}</Button>
          <Button type="button" variant="ghost" size="lg" disabled={disabled}
            aria-label={`${label} 設為目標分數 ${max}`} onClick={() => onValueChange(max)}>{max}</Button>
        </div>}
      </div>
    </div>
  );
}
