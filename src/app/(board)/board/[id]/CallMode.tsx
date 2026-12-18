'use client';

import { useDelayedFlag } from '@/lib/board/use-delayed-flag';

import { useEffect, useRef, useSyncExternalStore, useState, type CSSProperties, type ReactNode } from 'react';
import { Button, Checkbox, Icon, Tag, SegmentedControl } from '@/ds';
import { isolateDialog } from '@/components/isolateDialog';
import { callReasonText, shortMatchNo, type BoardData, type BoardMatch } from '@/lib/board/model';
import { readCallSort, writeCallSort, type CallSort, callSubmit, conflictText, courtTiles, preflightCalls, sortedCallEntries, type CallModeAction, type CallModeState } from '@/lib/board/call-mode';
import { WarningList } from '@/app/(app)/t/[id]/stages/StageAdjustDialog';
import type { LiveBufferConfirmation } from '@/lib/board/live-buffer';
import styles from './board.module.css';

export function LiveRestCheck({ warning, action, checked, disabled, onChange }: {
  warning: LiveBufferConfirmation;
  action: '叫場' | '開始';
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const label = `我已確認以上情況，仍要${action}`;
  return <div style={{ marginTop: 'var(--space-4)' }}>
    <WarningList title="休息提醒" messages={warning.warnings.map(({ message }) => message)} />
    <div className={styles.check} style={{ marginTop: 'var(--space-4)' }}>
      <input type="checkbox" aria-label={label} checked={checked} disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)} />
      <span className={styles.checkBox} aria-hidden="true"><Checkbox checked={checked} disabled={disabled} /></span>
      <span>{label}</span>
    </div>
  </div>;
}

const subscribeSort = (notify: () => void) => {
  window.addEventListener('storage', notify);
  return () => window.removeEventListener('storage', notify);
};
const serverSort = (): CallSort => 'court';

type Props = { groupOrder: readonly BoardMatch[]; data: BoardData; state: CallModeState; dispatch: (action: CallModeAction) => void; day: string; pending: boolean; offline: boolean; error: string | null; warning?: LiveBufferConfirmation; checked?: boolean; setChecked?: (checked: boolean) => void; submit: () => void };
export function CallMode({ groupOrder, data, state, dispatch, day, pending, offline, error, warning, checked, setChecked, submit }: Props) {
  const deviceSort = useSyncExternalStore(subscribeSort, readCallSort, serverSort);
  const [chosenSort, setSort] = useState<CallSort | null>(null);
  const sort = chosenSort ?? deviceSort;
  const [previousEntries, setPreviousEntries] = useState(state.entries);
  const [added, setAdded] = useState<string[]>([]);
  if (previousEntries !== state.entries) {
    setAdded(state.entries.filter((entry) => !previousEntries.some((old) => old.matchId === entry.matchId)).map((entry) => entry.matchId));
    setPreviousEntries(state.entries);
  }
  const loading = useDelayedFlag(pending);
  const conflicts = preflightCalls(data, state);
  const button = callSubmit(data, state, offline);
  const source = state.entries.find((e) => e.matchId === state.picking);
  const target = data.matches.find((m) => m.id === state.swapAsk);
  const swapOpen = Boolean(source && target);
  const swapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!swapOpen || !swapRef.current) return;
    const dialog = swapRef.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const restore = isolateDialog(dialog);
    dialog.focus();
    return () => { restore(); if (previous && previous.isConnected && !previous.matches(':disabled')) previous.focus(); };
  }, [swapOpen]);
  const rows = sortedCallEntries(state, sort, groupOrder);
  return <div className={styles.callBody}>
    <section className={styles.callCourts} aria-label="叫場場地">
      <div className={styles.pickHint} aria-live="polite">{state.picking ? '點一個場地' : ''}</div>
      <div className={styles.courtSquares} data-courts style={{ '--court-count': data.courts.length, '--square-rows': Math.ceil(data.courts.length / 2) } as CSSProperties}>
        {courtTiles(data, state).map((court) => {
          const selected = state.picking && source?.courtNo === court.courtNo;
          const reserved = data.matches.find((m) => m.id === court.reserved?.matchId);
          return <button key={court.courtNo} data-court={court.courtNo} data-state={court.disabled ? 'ps' : court.status} disabled={pending || !court.pickable} aria-label={`場地 ${court.courtNo}`} className={`${styles.courtSquare} ${styles[court.disabled ? 'ps' : court.status]} ${court.dim ? styles.squareDim : ''} ${reserved ? styles.reservedSquare : ''} ${state.picking && court.pickable ? styles.pickableSquare : ''} ${selected ? styles.pickedSquare : ''} ${target?.court === court.courtNo ? styles.askSquare : ''}`} onClick={(event) => { event.stopPropagation(); dispatch({ type: 'court', courtNo: court.courtNo, day }); }}>
            {!court.disabled && court.match && <Icon name={court.status === 'lv' ? 'play' : 'pause'} className={styles.squareIcon} size={60} />}
            <b>{court.courtNo}</b>{reserved && <small>{shortMatchNo(reserved)}</small>}
          </button>;
        })}
      </div>
    </section>
    <section className={styles.callMiddle} aria-label="叫場清單">
      <header className={styles.callTitle}><h2>叫場</h2><SegmentedControl className={styles.callSort} size="sm" tone="ink" staticIndicator role="group" aria-label="叫場排序" options={[{ value: 'court', label: '場地' }, { value: 'match', label: '場次' }, { value: 'group', label: '組別' }]} value={sort} onChange={(value) => { const mode = value as CallSort; setSort(mode); writeCallSort(mode); }} /></header>
      {warning && setChecked && <div className={styles.callRest}><LiveRestCheck warning={warning} action="叫場" checked={checked ?? false} disabled={pending || offline} onChange={setChecked} /></div>}
      <div className={styles.callContent}>
        {rows.length === 0 ? <p className={styles.callEmpty}>在右邊點場次加入</p> : <div>{rows.map((entry) => {
          const match = data.matches.find((m) => m.id === entry.matchId);
          if (!match) return null;
          const reasons = conflicts.filter((c) => c.matchId === entry.matchId && c.kind === entry.kind).flatMap((c) => c.reasons);
          return <CallListRow key={entry.matchId} animate={added.includes(entry.matchId)}><div data-call-entry={entry.matchId} className={`${styles.callRow} ${state.picking === entry.matchId ? styles.pickingRow : ''} ${state.picking && state.picking !== entry.matchId ? styles.dimCallRow : ''}`}>
            <button className={`${styles.callCourt} ${entry.courtNo === null ? styles.noCourt : ''} ${entry.courtNo !== entry.originalCourtNo && entry.courtNo !== null ? styles.changedCourt : ''} ${state.picking === entry.matchId ? styles.pickingCourt : ''}`} aria-label={`${shortMatchNo(match)} 選場地`} disabled={pending} onClick={(event) => { event.stopPropagation(); dispatch({ type: 'pick', matchId: entry.matchId }); }}>{entry.courtNo === null ? '選場地' : <b>{entry.courtNo}</b>}</button>
            <span className={styles.callNumber}><b>{shortMatchNo(match)}</b>{entry.courtNo !== entry.originalCourtNo && entry.courtNo !== null && entry.originalCourtNo !== null && <small>原 {entry.originalCourtNo}</small>}</span>
            <div className={styles.callGroup}><span>{match.divisionName}</span><span>{match.roundLabel}</span></div>
            <div className={styles.callTeams}><span>{match.teamA}</span><span>{match.teamB}</span></div>
            <span className={styles.callWhy}>{reasons.length ? <span role="status">{conflictText(data, match.id, reasons, entry.courtNo) || callReasonText[reasons[0]]}</span> : entry.kind === 'move' ? <Tag className={`${styles.statusTag} ${styles.wt}`}>已叫場</Tag> : null}</span>
            <button className={styles.removeCall} disabled={pending} aria-label={`移除 ${shortMatchNo(match)}`} onClick={() => dispatch({ type: 'remove', matchId: entry.matchId })}><Icon name="x" size={20} /></button>
          </div></CallListRow>;
        })}</div>}
      </div>
      {error && <p className={styles.callError} role="alert">{error}</p>}
      <footer className={styles.callFooter}><Button variant="secondary" size="lg" disabled={pending} onClick={() => dispatch({ type: 'leave' })}>取消</Button><Button size="lg" block loading={loading} disabled={pending || !button.enabled || (warning !== undefined && !checked)} onClick={submit}>{button.label}</Button></footer>
      {source && target && <div className={styles.swapOverlay} />}
      {source && target && <div ref={swapRef} className={styles.swapAsk} role="dialog" aria-modal="true" aria-labelledby="swap-title" tabIndex={-1} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!pending) dispatch({ type: 'cancel-swap' }); }
        if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey) {
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),[tabindex="0"]')];
          const index = items.indexOf(document.activeElement as HTMLElement);
          if (index < 0 || (!event.shiftKey && index === items.length - 1) || (event.shiftKey && index === 0)) {
            event.preventDefault(); (event.shiftKey ? items.at(-1) : items[0])?.focus();
          }
        }
      }}>
        <div className={styles.swapHeader}><h3 id="swap-title">互換場地？</h3><button type="button" className={styles.swapClose} aria-label="關閉" disabled={pending} onClick={() => dispatch({ type: 'cancel-swap' })}><Icon name="x" size={20} /></button></div>
        <div className={styles.swapCards}>{[ { match: target, from: target.court, to: source.courtNo, called: true }, { match: data.matches.find((m) => m.id === source.matchId)!, from: source.courtNo, to: target.court, called: source.kind === 'move' } ].map(({ match, from, to, called }) => <SwapCard key={match.id} match={match} from={from} to={to} called={called} />)}</div>
        <div className={styles.swapActions}><Button variant="secondary" disabled={pending} onClick={() => dispatch({ type: 'cancel-swap' })}>取消</Button><Button disabled={pending} onClick={() => dispatch({ type: 'confirm-swap' })}>互換</Button></div>
      </div>}
    </section>
  </div>;
}
function SwapCard({ match, from, to, called }: { match: BoardMatch; from: number | null; to: number | null; called: boolean }) {
  return <div className={`${styles.callRow} ${styles.swapCard}`}>
    <span className={styles.swapCourts}><span className={`${styles.callCourt} ${called ? styles.calledCourt : ''}`}><b>{from}</b></span><Icon name="arrow-right" size={18} /><span className={`${styles.callCourt} ${styles.changedCourt}`}><b>{to}</b></span></span>
    <span className={styles.callNumber}><b>{shortMatchNo(match)}</b></span><div className={styles.callGroup}><span>{match.divisionName}</span><span>{match.roundLabel}</span></div><div className={styles.callTeams}><span>{match.teamA}</span><span>{match.teamB}</span></div><span className={styles.callWhy}>{called && <Tag className={`${styles.statusTag} ${styles.wt}`}>已叫場</Tag>}</span>
  </div>;
}

/** Mount-only: sorting and court edits keep the same keyed row without replaying. */
function CallListRow({ animate, children }: { animate: boolean; children: ReactNode }) {
  const [entering, setEntering] = useState(animate);
  return <div className={`${styles.callRowSlot} ${entering ? styles.callRowEntering : ''}`} onAnimationEnd={(event) => { if (event.target === event.currentTarget && event.animationName.includes('callRowHighlight')) setEntering(false); }}><div className={styles.callRowClip}>{children}</div></div>;
}
