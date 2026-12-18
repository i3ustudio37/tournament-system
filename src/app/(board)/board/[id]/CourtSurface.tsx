'use client';

import { useEffect, useRef, useState } from 'react';
import { SCORE_FEEDBACK_MS } from '@/lib/board/score-feedback';
import styles from './board.module.css';

type CourtPaint = 'gy' | 'wt' | 'lv' | 'pv' | 'saved';
/** Keep the old paint under the new sweep; particles and text stay above both. */
function paint(state: CourtPaint) { return state === 'saved' ? 'color-mix(in srgb, var(--green-600) 9%, var(--surface))' : `var(--court-${state})`; }
export function CourtSurface({ state }: { state: CourtPaint }) {
  const [seen, setSeen] = useState(state);
  const [previous, setPrevious] = useState<CourtPaint>(state === 'saved' ? 'gy' : state);
  const sweep = useRef<HTMLSpanElement>(null);
  if (seen !== state) { setPrevious(seen); setSeen(state); }
  useEffect(() => {
    const element = sweep.current;
    const visibility = () => { if (element) element.style.animationPlayState = document.hidden ? 'paused' : 'running'; };
    visibility();
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, [state]);
  return <><span className={styles.courtPaint} style={{ background: paint(previous) }} aria-hidden="true" /><span key={state} ref={sweep} className={`${styles.courtPaint} ${styles.courtSweep}`} style={{ background: paint(state) }} aria-hidden="true" /></>;
}

/** Capture elapsed time once so clock ticks cannot restart or accelerate the bar. */
export function SavedCountdown({ savedAt, now }: { savedAt: number; now: number }) {
  const [delay] = useState(() => -Math.max(0, now - savedAt));
  return <span aria-hidden="true" className={styles.savedCountdown} style={{ animationDuration: `${SCORE_FEEDBACK_MS}ms`, animationDelay: `${delay}ms` }} />;
}
