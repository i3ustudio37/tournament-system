'use client';

import type { ReactNode } from 'react';
import { formatDay } from '@participant/model/format';
import { BottomSheet } from '../BottomSheet';
import { Chip } from './Chip';
import { StageFlow } from './StageFlow';
import type { useScheduleView } from './useScheduleView';
import styles from './schedule.module.css';

function FilterRow({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className={styles.filterRow}>
      {label && <span className={styles.filterLabel}>{label}</span>}
      {children}
    </div>
  );
}

/** 篩選面板的列與順序同 App `ScheduleTab`：階段、小組、日期、場地、只看追蹤，各自在不需要時不出現。 */
export function ScheduleFilterSheet({
  view,
  onClose,
}: {
  view: ReturnType<typeof useScheduleView>;
  onClose: () => void;
}) {
  return <BottomSheet title="篩選" onClose={onClose}><ScheduleFilters view={view} /></BottomSheet>;
}

/** Same controls and handlers, inline on wide screens and inside the compact sheet. */
export function ScheduleFilters({ view }: { view: ReturnType<typeof useScheduleView> }) {
  const { pref, stages, groups, days, courts, day, followed, change, setDay } = view;

  return (
      <div className={styles.rows}>
        {stages.length > 1 && (
          <FilterRow label="階段">
            <StageFlow stages={stages} value={pref.stageId} onChange={(stageId) => change({ stageId, groupNo: null })} />
          </FilterRow>
        )}
        {groups.length > 1 && (
          <FilterRow label="小組">
            <div className={styles.chips}>
              <Chip label="全部小組" selected={pref.groupNo === null} onClick={() => change({ groupNo: null })} />
              {groups.map((group) => (
                <Chip key={group.value} label={group.label} selected={pref.groupNo === group.value} onClick={() => change({ groupNo: group.value })} />
              ))}
            </div>
          </FilterRow>
        )}
        {days.length > 1 && (
          <FilterRow label="日期">
            <div className={styles.chips} role="group" aria-label="比賽日">
              {days.map((value) => (
                <Chip key={value ?? 'tbd'} label={value === null ? '日期待定' : formatDay(value)} selected={day === value} onClick={() => setDay(value)} />
              ))}
            </div>
          </FilterRow>
        )}
        {courts.length > 1 && (
          <FilterRow label="場地">
            <div className={styles.chips}>
              <Chip label="全部場地" selected={pref.courtNo === null} onClick={() => change({ courtNo: null })} />
              {courts.map((courtNo) => (
                <Chip key={courtNo} label={String(courtNo)} selected={pref.courtNo === courtNo} onClick={() => change({ courtNo })} />
              ))}
            </div>
          </FilterRow>
        )}
        {followed.size > 0 && (
          <FilterRow>
            <div className={styles.chips}>
              <Chip label="只看追蹤" selected={pref.followedOnly} onClick={() => change({ followedOnly: !pref.followedOnly })} />
            </div>
          </FilterRow>
        )}
      </div>
  );
}
