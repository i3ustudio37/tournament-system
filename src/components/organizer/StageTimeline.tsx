import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { formatClockMinute as clock } from '@/lib/clock-text';
import {
  timelinePosition, timelineRoundVisibility, timelineTicks, visibleTimelineTicks,
  type StageTimelineModel, type TimelineDay, type TimelineRound, type TimelineRow,
} from '@/lib/stages/timeline-model';
import styles from './StageTimeline.module.css';

const bandLabels = { preliminary: '預賽', final: '決賽', break: '休息時間' };
const percent = (ratio: number) => `${ratio * 100}%`;

function TimeAxis({ day }: { day: TimelineDay }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [metrics, setMetrics] = useState({ width: 0, labels: [] as number[] });
  const ticks = timelineTicks(day);
  const positions = ticks.map(({ minute }) => timelinePosition(day, minute));
  const visible = visibleTimelineTicks(positions, metrics.width, metrics.labels);

  useLayoutEffect(() => {
    const axis = ref.current;
    if (!axis || typeof ResizeObserver !== 'function') return;
    const labels = Array.from(axis.children);
    const measure = () => setMetrics({
      width: axis.getBoundingClientRect().width,
      labels: labels.map(label => label.getBoundingClientRect().width),
    });
    const observer = new ResizeObserver(measure);
    observer.observe(axis);
    labels.forEach(label => observer.observe(label));
    measure();
    return () => observer.disconnect();
  }, [day.start, day.end]);

  return <span ref={ref} className={styles.ticks} aria-hidden="true">
    {ticks.map(({ minute, label }, index) => <span key={minute} data-visible={visible[index] || undefined}
      style={{ left: percent(positions[index]) }}>{label}</span>)}
  </span>;
}

function Band({ day, kind, start, end }: {
  day: TimelineDay; kind: keyof typeof bandLabels; start: number; end: number;
}) {
  const left = timelinePosition(day, start);
  return <i data-kind={kind} style={{ left: percent(left), width: percent(timelinePosition(day, end) - left) }}>
    <span className="sr-only">{bandLabels[kind]} {clock(start)}–{clock(end)}</span>
  </i>;
}

function roundTitle({ label, minute }: TimelineRound) {
  return `${label} · ${clock(minute)}`;
}

function RoundLabels({ day, rounds }: { day: TimelineDay; rounds: readonly TimelineRound[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [metrics, setMetrics] = useState({ width: 0, label: 0 });
  const visible = timelineRoundVisibility(day, rounds, metrics.width, metrics.label);

  useLayoutEffect(() => {
    const group = ref.current;
    const sample = measureRef.current;
    if (!group || !sample || typeof ResizeObserver !== 'function') return;
    const measure = () => setMetrics({
      width: group.getBoundingClientRect().width,
      label: sample.getBoundingClientRect().width,
    });
    const observer = new ResizeObserver(measure);
    observer.observe(group);
    observer.observe(sample);
    measure();
    return () => observer.disconnect();
  }, []);

  return <div ref={ref} className={styles.roundLabels}
    style={{ '--round-label-inset': `${metrics.label / 2}px` } as CSSProperties}>
    <span ref={measureRef} className={styles.roundMeasure} aria-hidden="true">00:00</span>
    {rounds.map((round, index) => <span key={index} className={styles.roundLabel}
      data-visible={visible[index] || undefined}
      style={{ '--round-position': percent(timelinePosition(day, round.minute)) } as CSSProperties}
      title={roundTitle(round)}>{clock(round.minute)}</span>)}
  </div>;
}

function Track({ row, day, dayIndex, showRounds }: {
  row: TimelineRow; day: TimelineDay; dayIndex: number; showRounds: boolean;
}) {
  const spans = row.spans.filter(span => span.dayIndex === dayIndex);
  const breaks = row.breaks.filter(entry => entry.dayIndex === dayIndex);
  const rounds = row.rounds?.filter(round => round.dayIndex === dayIndex) ?? [];
  return <>
    <div className={styles.track}>
      {spans.map(({ kind, start, end }, index) => <Band key={index} day={day} kind={kind} start={start} end={end} />)}
      {breaks.map(({ start, end }) => <Band key={start} day={day} kind="break" start={start} end={end} />)}
      {rounds.map((round, index) => <span key={index} className={styles.roundTick}
        style={{ left: percent(timelinePosition(day, round.minute)) }} title={roundTitle(round)} />)}
    </div>
    {showRounds && <RoundLabels day={day} rounds={rounds} />}
  </>;
}

export function StageTimeline({ model, showNames = true, showRounds = false, rowStatus, framed = false }: {
  model: StageTimelineModel; showNames?: boolean; showRounds?: boolean; framed?: boolean;
  rowStatus?: ReadonlyMap<string, ReactNode>;
}) {
  const { days, rows } = model;
  if (days.length === 0 || rows.length === 0) return null;
  const showStatus = rowStatus !== undefined;
  const hasAxis = rows.some(row => row.note === undefined);

  return <div className={styles.timeline} data-framed={framed || undefined}>
    <div className={styles.scroll}>
      <div className={styles.grid} role="table" aria-label="分組時間軸"
        data-names={showNames || undefined} data-status={showStatus || undefined}
        style={{ '--day-count': days.length } as CSSProperties}>
        <div className={styles.row} role="row">
          {showNames && <span role="columnheader" aria-label="組別" />}
          {days.map(day => <strong key={day.title} role="columnheader">{day.title}</strong>)}
          {showStatus && <span role="columnheader" aria-label={framed ? '預估' : '排不進'} />}
        </div>
        {showRounds && days.some(day => day.breaks.length > 0) &&
          <div className={`${styles.row} ${styles.breakRow}`} role="presentation">
            {showNames && <span />}
            {days.map(day => <div className={styles.breakLabels} key={day.title}>
              {day.breaks.map(({ start, end }) => <span key={start}>{bandLabels.break} {clock(start)}–{clock(end)}</span>)}
            </div>)}
          </div>}
        {hasAxis && <div className={`${styles.row} ${styles.axis}`} role="presentation" aria-hidden="true">
          {showNames && <span />}
          {days.map(day => <TimeAxis key={day.title} day={day} />)}
        </div>}
        {rows.map(row => <div key={row.id} className={styles.row} role="row">
          {showNames && <strong role="rowheader" title={row.name}>{row.name}</strong>}
          {row.note !== undefined ? <span role="cell" aria-colspan={days.length} className={styles.note}
            data-over={row.status === 'unplaced' || undefined}>{row.note}</span> : days.map((day, dayIndex) => (
            <div role="cell" key={day.title}>
              {(row.dayIndexes === undefined || row.dayIndexes.includes(dayIndex)) &&
                <Track row={row} day={day} dayIndex={dayIndex} showRounds={showRounds} />}
            </div>
          ))}
          {showStatus && <span role="cell">{rowStatus.get(row.id)}</span>}
        </div>)}
      </div>
    </div>
    <div className={styles.legend}>
      {Object.entries(bandLabels).map(([kind, label]) => <span key={kind}><i data-kind={kind} />{label}</span>)}
      {showRounds && <span><i className={styles.roundSwatch} />每輪開打</span>}
    </div>
  </div>;
}
