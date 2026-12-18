'use client';

import { StageTimeline } from '@/components/organizer/StageTimeline';
import { Icon } from '@/ds';
import { FIT_HELP } from '@/lib/stages/generate-panel-model';
import type { ScheduleDivision, ScheduleOverview } from '@/lib/stages/schedule-overview';
import { scheduleStepTimeline } from '@/lib/stages/timeline-model';
import styles from '../GeneratePanel.module.css';

export function ScheduleTimeline({ days, divisions, all, onHelp }: {
  days: ScheduleOverview['days']; divisions: ScheduleDivision[]; all: boolean; onHelp: (division: ScheduleDivision) => void;
}) {
  const model = scheduleStepTimeline(days, divisions);
  const rowStatus = new Map(divisions.filter(division => division.fit === 'unplaced' || (all && division.fit === 'fits')).map(division => [
    division.id,
    division.fit === 'fits' ? <span className={styles.timelineFit} role="img" aria-label="排得進"><Icon name="check" size={16} /></span>
      : <button key={division.id} className={styles.timelineHelp} type="button"
        aria-label={`${division.name}時間軸 · ${FIT_HELP}`} title={FIT_HELP} onClick={() => onHelp(division)}>!</button>,
  ]));

  return <StageTimeline model={model} showNames={all} showRounds rowStatus={rowStatus.size ? rowStatus : undefined} />;
}
