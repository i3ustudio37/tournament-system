'use client';

import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { appRankSummary } from '@participant/model/appRankColumns';
import { BoardActionDialog } from '@/app/(board)/board/[id]/BoardActionDialog';
import { CircleHelpIcon } from '@/components/CircleHelpIcon';
import helpStyles from '@/components/SwissRankHeading.module.css';
import { useLivePause } from '../live-context';
import styles from './standings.module.css';

export function RankOrder({ summary }: { summary: ReturnType<typeof appRankSummary> }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const { paused } = useLivePause();
  if (paused && host !== null) setHost(null);
  const order = summary.order.join(' → ');
  return (
    <div className={styles.order}>
      <p data-rank-order title={order}>{order}</p>
      <button type="button" className={styles.orderHelp} aria-label="比序說明" aria-haspopup="dialog"
        onClick={(event) => {
          const trigger = event.currentTarget;
          trigger.focus({ preventScroll: true });
          setHost(trigger.closest<HTMLElement>('dialog[open]') ?? document.body);
        }}>
        <CircleHelpIcon />
      </button>
      {host && createPortal(
        <div className={helpStyles.dialogLayer}>
          <BoardActionDialog open title="比序說明" closeLabel="關閉比序說明" className={helpStyles.dialog} onClose={() => setHost(null)}>
            <h3 className={styles.explanationHeading}>比序</h3>
            <p className={styles.fullOrder}>{summary.fullOrder.join(' → ')}</p>
            <h3 className={styles.explanationHeading}>項目說明</h3>
            <dl className={styles.explanations}>
              {summary.explanations.map(({ name, detail }) => (
                <div key={name}><dt>{name}</dt><dd>{detail}</dd></div>
              ))}
            </dl>
          </BoardActionDialog>
        </div>,
        host,
      )}
    </div>
  );
}
