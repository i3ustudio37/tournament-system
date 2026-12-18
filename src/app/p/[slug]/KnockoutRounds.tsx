'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import styles from './panels.module.css';

export interface KnockoutRoundPanel {
  id: string;
  label: string;
  /** `8 強 · 4 場`, shown above the round's matches. */
  summary: string;
  content: ReactNode;
}

/**
 * A single elimination draw on a phone, one round at a time.
 *
 * Every round is drawn side by side in a track that snaps to one round per
 * screen width, so a swipe moves to the next round; the pills above jump to a
 * round and follow the swipe. Tablets and up get the full `BracketTree`
 * instead, so this only ever shows below 40rem.
 */
export function KnockoutRounds({ rounds, initial, ariaLabel }: {
  rounds: readonly KnockoutRoundPanel[];
  initial: number;
  ariaLabel: string;
}) {
  const id = useId();
  const track = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(initial);

  const activeRef = useRef(active);
  useLayoutEffect(() => { activeRef.current = active; }, [active]);

  // Keep the track on the active round whenever its width changes: on load
  // (the server draws it at its start), and when a stage panel that hid it
  // (zero width) is opened later. A swipe never changes the width.
  useEffect(() => {
    const element = track.current;
    if (element === null) return;
    let width = 0;
    const align = () => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      if (width > 0) element.scrollLeft = activeRef.current * width;
    };
    align();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(align);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, []);

  // The track is as tall as the round on screen, not the longest round.
  useLayoutEffect(() => {
    const element = track.current;
    const panel = element?.children[active];
    if (element === null || !(panel instanceof HTMLElement)) return;
    const fit = () => { element.style.height = `${panel.offsetHeight}px`; };
    fit();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    observer?.observe(panel);
    return () => observer?.disconnect();
  }, [active]);

  const show = (index: number) => {
    setActive(index);
    const element = track.current;
    if (element === null) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    element.scrollTo({ left: index * element.clientWidth, behavior: reduce ? 'auto' : 'smooth' });
  };

  const followSwipe = () => {
    const element = track.current;
    if (element === null || element.clientWidth === 0) return;
    const index = Math.round(element.scrollLeft / element.clientWidth);
    if (index !== active && index >= 0 && index < rounds.length) setActive(index);
  };

  const keyboard = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = event.key === 'ArrowRight' ? Math.min(rounds.length - 1, index + 1)
      : event.key === 'ArrowLeft' ? Math.max(0, index - 1)
        : event.key === 'Home' ? 0 : event.key === 'End' ? rounds.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    show(next);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };

  return (
    <div className={styles.knockoutRounds}>
      <div role="tablist" aria-label={ariaLabel} className={`no-print ${styles.roundTabs}`}>
        {rounds.map((round, index) => (
          <button key={round.id} type="button" role="tab" id={`${id}-tab-${index}`}
            aria-selected={index === active} aria-controls={`${id}-panel-${index}`}
            tabIndex={index === active ? 0 : -1} className={styles.roundTab}
            onClick={() => show(index)} onKeyDown={(event) => keyboard(event, index)}>
            {round.label}
          </button>
        ))}
      </div>
      <div ref={track} data-region-scroll className={styles.roundTrack} onScroll={followSwipe} data-round-track>
        {rounds.map((round, index) => (
          <section key={round.id} role="tabpanel" id={`${id}-panel-${index}`} aria-labelledby={`${id}-tab-${index}`}
            className={styles.roundPanel} data-round={round.id}>
            <p className={styles.roundSummary}>
              <span>{round.summary}</span>
              {rounds.length > 1 && <span aria-hidden="true">← 左右滑動換輪 →</span>}
            </p>
            {round.content}
          </section>
        ))}
      </div>
    </div>
  );
}
