'use client';

import { Fragment, useLayoutEffect, useRef } from 'react';
import type { StageChart } from '@participant/model/bracket';
import { Chip } from '../schedule/Chip';
import styles from './bracket.module.css';

/**
 * 階段選擇（同 App `BracketTab` 的 `stageControl`）：多於一個圖時是橫向 Chip 列、之間用「›」，選中的自動捲進視野；
 * 只有一個圖時是純標題。
 */
export function StageControl({ charts, current, onChange }: {
  charts: StageChart[];
  current: StageChart;
  onChange: (key: string) => void;
}) {
  const row = useRef<HTMLDivElement>(null);

  // 選中的階段捲到視野內（不用計時器）：左邊多留 16。
  useLayoutEffect(() => {
    const container = row.current;
    const selected = container?.querySelector<HTMLElement>('[aria-pressed="true"]');

    if (container === null || container === undefined || selected === null || selected === undefined) return;
    container.scrollLeft = Math.max(0, selected.offsetLeft - 16);
  }, [current.key]);

  if (charts.length < 2) {
    return <div className={styles.stages}><p className={styles.stageTitle}>{current.title}</p></div>;
  }

  return (
    <div ref={row} className={styles.stages} role="group" aria-label="選擇階段" data-stage-row>
      {charts.map((chart, index) => (
        <Fragment key={chart.key}>
          {index > 0 && <span className={styles.stageArrow} aria-hidden="true">›</span>}
          <Chip label={chart.title} selected={chart.key === current.key} onClick={() => onChange(chart.key)} />
        </Fragment>
      ))}
    </div>
  );
}
