'use client';

import { Button, Icon } from '@/ds';
import { divisionRailSummary } from '@/lib/divisions/board';
import type { Court, Division, EventDay } from '@/lib/divisions/types';
import styles from './DivisionWorkspace.module.css';

export function DivisionRailPanel({
  divisions,
  days,
  courts,
  selectedId,
  addDisabled,
  adding,
  onSelect,
  onAdd,
}: {
  divisions: readonly Division[];
  days: readonly EventDay[];
  courts: readonly Court[];
  selectedId: string | null;
  addDisabled: boolean;
  adding: boolean;
  onSelect: (division: Division) => void;
  onAdd: () => void;
}) {
  return (
    <nav className={styles.rail} aria-label="組別">
      {divisions.map((division) => {
        const summary = divisionRailSummary(division, days, courts);
        const selected = division.id === selectedId;

        return (
          <button
            key={division.id}
            type="button"
            className={`${styles.railRow}${selected ? ` ${styles.railRowSelected}` : ''}`}
            aria-current={selected ? 'true' : undefined}
            onClick={() => onSelect(division)}
          >
            <span
              className={`${styles.dot} ${summary.complete ? styles.dotDone : styles.dotPending}`}
              aria-hidden="true"
            >
              {summary.complete ? <Icon name="check" size={14} strokeWidth={2} /> : null}
            </span>
            <span className={styles.railName}>{division.name}</span>
            <span className={styles.railCount} />
            <span className={`${styles.railMeta}${summary.complete ? ` ${styles.railMetaFilled}` : ''}`}>
              {summary.summary}
            </span>
          </button>
        );
      })}

      <div className={styles.railAddWrap}>
        <Button
          type="button"
          variant="secondary"
          block
          iconLeft="plus"
          disabled={addDisabled || adding}
          loading={adding}
          onClick={onAdd}
        >
          新增組別
        </Button>
      </div>
    </nav>
  );
}
