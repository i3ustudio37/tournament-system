'use client';

import { Fragment, useEffect, useRef } from 'react';
import { Chip } from './Chip';
import styles from './schedule.module.css';

/** 可左右滑的單選階段流程；「全部」與第一階段之間沒有箭頭（同 App `StageFlow`）。 */
export function StageFlow({
  stages,
  value,
  onChange,
  showAll = true,
}: {
  stages: readonly { id: string; name: string }[];
  value: string | null;
  onChange: (value: string | null) => void;
  /** 排名分頁沒有「全部」（同 App `StageFlow` 的 `showAll`）。 */
  showAll?: boolean;
}) {
  const scroll = useRef<HTMLDivElement>(null);

  // 選中的階段捲到看得見的位置。
  useEffect(() => {
    const box = scroll.current;
    const chip = box?.querySelector<HTMLElement>('[aria-pressed="true"]');

    if (!box || !chip) return;

    const left = Math.max(0, chip.offsetLeft - 8);

    if (typeof box.scrollTo === 'function') box.scrollTo({ left });
    else box.scrollLeft = left;
  }, [value, stages]);

  return (
    <div ref={scroll} role="group" aria-label="階段" className={styles.flow}>
      {showAll && <Chip label="全部" selected={value === null} onClick={() => onChange(null)} />}
      {stages.map((stage, index) => (
        <Fragment key={stage.id}>
          {index > 0 && <span className={styles.arrow} aria-hidden="true">›</span>}
          <Chip label={stage.name} selected={value === stage.id} onClick={() => onChange(stage.id)} />
        </Fragment>
      ))}
    </div>
  );
}
