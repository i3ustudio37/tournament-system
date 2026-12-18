'use client';

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/ds';
import { BoardActionDialog } from '@/app/(board)/board/[id]/BoardActionDialog';
import type { swissRankSummary } from '@participant/model/rankColumns';
import styles from './SwissRankHeading.module.css';

export function SwissRankHeading({ rank }: { rank: ReturnType<typeof swissRankSummary> }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const order = rank.order.join(' → ');
  return (
    <div className={styles.heading}>
      <p data-rank-order>{order}</p>
      <Button type="button" variant="ghost" size="lg" aria-label="比序說明" aria-haspopup="dialog"
        style={{ width: 'var(--control-lg)', padding: 0 }}
        onClick={(event) => {
          const trigger = event.currentTarget;
          trigger.focus({ preventScroll: true });
          // An open native fullscreen dialog is in the browser's top layer.
          setHost(trigger.closest<HTMLElement>('dialog[open]') ?? document.body);
        }}>
        ？
      </Button>
      {host && createPortal(
        <div className={styles.dialogLayer}>
          <BoardActionDialog open title="比序說明" closeLabel="關閉比序說明" className={styles.dialog} onClose={() => setHost(null)}>
            {rank.explanations.length ? <dl className={styles.explanations}>
              {rank.explanations.map(({ short, label, detail }) => (
                <div key={short}><dt>{short}｜{label}</dt><dd>{detail}</dd></div>
              ))}
            </dl> : <p>{order}</p>}
          </BoardActionDialog>
        </div>,
        host,
      )}
    </div>
  );
}
