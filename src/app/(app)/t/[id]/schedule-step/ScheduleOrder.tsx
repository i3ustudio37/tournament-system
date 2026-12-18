import type { ReactNode } from 'react';
import { Button, Icon } from '@/ds';
import { FIRST_GENERATED_HINT, FIT_HELP, SHARING_SEQUENCE, type ScheduleButton } from '@/lib/stages/generate-panel-model';
import type { ScheduleDivision } from '@/lib/stages/schedule-overview';
import styles from '../GeneratePanel.module.css';

/** D89 visual key to the order in which the shared courts are allocated. */
export function SharingSequence({ mode, selected }: { mode: keyof typeof SHARING_SEQUENCE; selected: boolean }) {
  return <span aria-hidden="true" className={styles.sequence} data-selected={selected || undefined}>
    {SHARING_SEQUENCE[mode].map((order, index) => <span key={index}>{order}</span>)}
  </span>;
}

export function ScheduleOrder({ divisions, statuses, buttons, onHelp, onMove, reorderDisabled, renderButton, notice }: {
  divisions: ScheduleDivision[];
  statuses: string[];
  buttons: ScheduleButton[];
  onHelp: (division: ScheduleDivision) => void;
  onMove: (index: number, direction: 'up' | 'down') => void;
  reorderDisabled: boolean;
  renderButton: (entry: ScheduleButton) => ReactNode;
  notice?: ReactNode;
}) {
  return <section className={styles.card}>
    <header className={styles.cardHeading}>
      <h3>組別先後</h3>
      {divisions.some(division => division.generation.state !== 'generated') &&
        <span className={styles.orderHint}><Icon name="info" size={16} />{FIRST_GENERATED_HINT}</span>}
    </header>
    <div className={styles.orderBody}>
      {notice}
      <ol className={styles.order}>
        {divisions.map((division, index) => <li key={division.id}>
          <span className={styles.moves}>
            <button type="button" aria-label={`上移「${division.name}」`} disabled={reorderDisabled || index === 0}
              onClick={() => onMove(index, 'up')}><Icon name="chevron-up" size={14} /></button>
            <button type="button" aria-label={`下移「${division.name}」`} disabled={reorderDisabled || index === divisions.length - 1}
              onClick={() => onMove(index, 'down')}><Icon name="chevron-down" size={14} /></button>
          </span>
          <span className={styles.orderNumber}>{division.divisionOrder}</span>
          <span className={styles.orderName} title={division.name}>{division.name}</span>
          <span className={styles.orderCount}>{division.matchCount} 場</span>
          <span className={styles.orderStatus} data-fit={division.fit} data-generated={division.generation.state === 'generated'}>
            {division.fit === 'unplaced' && <button className={styles.exclamation} type="button" title={FIT_HELP}
              aria-label={`${division.name} · ${FIT_HELP}`} onClick={() => onHelp(division)}>!</button>}
            {division.fit !== 'unplaced' && division.generation.state === 'generated' && <Icon name="check" size={14} />}
            <span>{statuses[index]}</span>
          </span>
          <span className={styles.orderAction}>{renderButton(buttons[index])}</span>
        </li>)}
      </ol>
    </div>
  </section>;
}

export function ScheduleGenerateButton({ entry, onClick, small, loading }: {
  entry: ScheduleButton; onClick: (entry: ScheduleButton) => void; small?: boolean; loading?: boolean;
}) {
  return <Button type="button" variant={small || entry.regenerate ? 'secondary' : 'primary'}
    size={small ? 'sm' : 'md'} iconLeft={entry.regenerate ? 'refresh-cw' : 'star'} iconSize={small ? 14 : 16} style={{ boxShadow: 'none' }}
    className={styles.generateButton}
    disabled={entry.disabled} loading={loading} onClick={() => onClick(entry)}>
    <span>{entry.label}</span>
  </Button>;
}
