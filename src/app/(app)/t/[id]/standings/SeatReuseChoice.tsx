'use client';

import { useId } from 'react';
import { Radio } from '@/ds';
import type { SeatReusePreview } from '@/lib/board/advancement-preview';
import { RANK_CONFIRM_COPY } from '@/lib/board/rank-confirm';
import { SEAT_REUSE_COPY } from '@/lib/stages/seat-reuse-copy';
import styles from './SeatReuseChoice.module.css';

export type SeatMode = 'reuse' | 'redraw';

export function SeatReuseChoice({ result, value, onChange, disabled = false, organizerStyle = false }: {
  result: SeatReusePreview;
  value: SeatMode | undefined;
  onChange: (value: SeatMode) => void;
  disabled?: boolean;
  organizerStyle?: boolean;
}) {
  const name = useId();
  if (result.kind === 'none' || result.error) return null;
  const modes: SeatMode[] = result.kind === 'reuse' ? ['reuse', 'redraw'] : ['redraw'];
  return <div className={styles.choice}>
    {result.kind === 'blocked' && result.reason && <p>{SEAT_REUSE_COPY.blocked[result.reason]}</p>}
    <div className={styles.options}>
      {modes.map((mode) => <label key={mode} className={styles.option}>
        {organizerStyle
          ? <Radio native tone="ink" name={name} value={mode} checked={value === mode} disabled={disabled}
              onChange={() => onChange(mode)} />
          : <input type="radio" name={name} value={mode} checked={value === mode} disabled={disabled}
              onChange={() => onChange(mode)} />}
        <span>{SEAT_REUSE_COPY[mode]}</span>
      </label>)}
    </div>
    {result.kind === 'reuse' && value === 'reuse' && (result.swaps.length
      ? <ul>{result.swaps.map((swap, index) => <li key={index}>{RANK_CONFIRM_COPY.swap(swap.outTeam, swap.inTeam)}</li>)}</ul>
      : <p>{SEAT_REUSE_COPY.unchanged}</p>)}
  </div>;
}
