'use client';

import { highlightSavedRow } from '../../../row-success';
import { useRef, useState } from 'react';
import { Button } from '@/ds';
import { Callout } from '@/components/Callout';
import { ProductDialog } from '@/components/ProductDialog';
import { MatchScoreCard, type MatchScoreCardProps } from '../scoring/MatchScoreCard';
import type { MatchAvailability } from '@/lib/stages/scoring';
import styles from './schedule.module.css';
import { scheduleScoreCardKey } from './score-card';

export interface ScheduleScoreControlProps {
  tournamentId: string;
  availability: MatchAvailability;
  scoreCardProps: MatchScoreCardProps | null;
}

export function ScheduleScoreControl(props: ScheduleScoreControlProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { availability, scoreCardProps } = props;
  const close = () => setOpen(false);
  if (availability.kind === 'waiting') return <>
    <Button className="no-print" type="button" variant="ghost" size="sm" iconLeft="hourglass" onClick={() => setOpen(true)}>等待結果</Button>
    <ProductDialog compactControls open={open} onClose={close} title="等待結果" footer={<Button type="button" variant="secondary" size="sm" onClick={close}>關閉</Button>}>
      <div className={styles.adjustBody}>
        <Callout tone="info" title="隊伍尚未確定" body={availability.reason} />
        {availability.dependencies.length > 0 && <ul className={styles.conflictList}>{availability.dependencies.map((dependency) => <li key={dependency.matchRef}>
          等待{dependency.label}
        </li>)}</ul>}
      </div>
    </ProductDialog>
  </>;
  if (availability.kind !== 'ready' && availability.kind !== 'done') return null;
  if (scoreCardProps === null) return null;
  const label = availability.kind === 'done' ? '更正比分' : '記分';
  return <>
    <Button className="no-print" type="button" variant="secondary" size="sm" iconLeft={availability.kind === 'done' ? 'pencil' : 'circle-dot'} aria-label={`${label} · ${scoreCardProps.fullLabel}`} onClick={(event) => { trigger.current = event.currentTarget; setOpen(true); }}>{label}</Button>
    <ProductDialog compactControls open={open} onClose={close} title={`${label} · ${scoreCardProps.fullLabel}`} footer={<Button type="button" variant="ghost" size="sm" onClick={close}>關閉</Button>}>
      <MatchScoreCard
        key={scheduleScoreCardKey(scoreCardProps)}
        {...scoreCardProps} onSaved={() => { highlightSavedRow(trigger.current); scoreCardProps.onSaved?.(); }} panel
      />
    </ProductDialog>
  </>;
}
