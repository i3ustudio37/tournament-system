'use client';

import { SegmentIndicator, useSegmentIndicator } from '@/components/SegmentIndicator';
import { Icon } from '@/ds';

import { Children, Fragment, createContext, useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePhoneOverlay } from './PhoneChrome';
import styles from './capsules.module.css';

export function FollowDot({ testId = 'follow-dot' }: { testId?: string }) {
  return <span aria-hidden="true" data-testid={testId} className={styles.dot} />;
}

function Chevron({ up = false }: { up?: boolean }) {
  return <Icon name={up ? '5071-chevron-up' : '5071-chevron-down'} size={20} color="var(--text-muted)" className={up ? styles.bigChevron : undefined} />;
}

export function CapsuleButton({ label, onClick, dot, expanded = false, controls, accessibilityLabel }: {
  label: string; onClick: () => void; dot?: boolean; expanded?: boolean; controls?: string; accessibilityLabel?: string;
}) {
  return <button type="button" className={styles.small} onClick={event => { event.currentTarget.focus({ preventScroll: true }); onClick(); }} aria-label={accessibilityLabel ?? label}
    aria-expanded={expanded} aria-controls={controls} aria-haspopup="dialog">
    {label}<Chevron />{dot && <FollowDot />}
  </button>;
}

export interface CapsuleRow {
  key: string;
  label: string;
  arrows?: boolean;
  arrowsFrom?: number;
  options: readonly { value: string; label: string; dot?: boolean }[];
  value: string;
  onChange: (value: string) => void;
}

type CapsuleConfig = { title: string; rows: readonly CapsuleRow[]; id?: string; width?: number; anchor?: 'right' };
const CapsuleOwner = createContext<null | { open: boolean; show: (config: CapsuleConfig) => void; sync: (config: CapsuleConfig) => void }>(null);
export const useCapsuleOwner = () => useContext(CapsuleOwner);

/** Own the expanded panel above chart keys, so choosing a stage can replace the
 * underlying diagram without unmounting its open filters. */
export function CapsuleHost({ children }: { children: ReactNode }) {
  const current = useRef<CapsuleConfig | null>(null);
  const [payload, setPayload] = useState<{ signature: string; config: CapsuleConfig } | null>(null);
  const prepare = useCallback((config: CapsuleConfig) => {
    current.current = config;
    return { signature: JSON.stringify(config), config: { ...config, rows: config.rows.map(row => ({ ...row,
      onChange: (value: string) => current.current?.rows.find(item => item.key === row.key)?.onChange(value),
    })) } };
  }, []);
  const show = useCallback((config: CapsuleConfig) => setPayload(prepare(config)), [prepare]);
  const sync = useCallback((config: CapsuleConfig) => {
    const next = prepare(config);
    setPayload(previous => previous === null || previous.signature === next.signature ? previous : next);
  }, [prepare]);
  const close = useCallback(() => setPayload(null), []);
  const owner = useMemo(() => ({ open: payload !== null, show, sync }), [payload, show, sync]);
  return <CapsuleOwner.Provider value={owner}>{children}{payload && <BigCapsule open {...payload.config} onClose={close} />}</CapsuleOwner.Provider>;
}

/** 放在 position:relative 的內容容器內；遮罩與面板不占控制列空間。 */
export function BigCapsule({ open, title, rows, onClose, id, closeOnSelect = false, width, anchor }: {
  open: boolean; title: string; rows: readonly CapsuleRow[]; onClose: () => void; id?: string; closeOnSelect?: boolean; width?: number; anchor?: 'right';
}) {
  const panel = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState(false);
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  const geometry = useRef<{ top: number; from?: DOMRect } | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestClose = useRef(onClose);
  useLayoutEffect(() => { latestClose.current = onClose; }, [onClose]);
  const finish = useCallback(() => {
    if (closeTimer.current !== null) { clearTimeout(closeTimer.current); closeTimer.current = null; latestClose.current(); }
  }, []);
  const close = useCallback(() => {
    if (closeTimer.current !== null) return;
    setLeaving(true);
    closeTimer.current = setTimeout(finish, window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 120 : 320);
  }, [finish]);
  useEffect(() => () => { if (closeTimer.current !== null) clearTimeout(closeTimer.current); }, []);
  usePhoneOverlay(open);
  useLayoutEffect(() => {
    if (!open) return;
    const element = layer.current;
    if (!element) return;
    const modal = element.closest('dialog');
    const board = element.closest('.public-board');
    const body = element.closest('[data-phone-bracket], [data-phone-schedule], [data-phone-standings]');
    const edge = body?.querySelector<HTMLElement>('[data-phone-division-row]') ?? board?.querySelector<HTMLElement>('[data-phone-header]');
    const trigger = document.activeElement instanceof HTMLElement && document.activeElement.tagName === 'BUTTON' ? document.activeElement : id ? [...document.querySelectorAll<HTMLElement>('[aria-controls]')].find(button => button.getAttribute('aria-controls') === id) : null;
    const from = geometry.current?.from ?? trigger?.getBoundingClientRect();
    const measure = () => {
      if (board || modal || portalHost) {
        element.dataset.fixed = '';
        const boundary = geometry.current?.top ?? (modal ? modal.querySelector('[data-fullscreen-header]')?.getBoundingClientRect().bottom ?? modal.getBoundingClientRect().top : edge?.getBoundingClientRect().bottom ?? 0);
        geometry.current = { top: boundary, from };
        element.style.setProperty('--capsule-top', `${Math.max(0, boundary) + 16}px`);
      }
      if (panel.current && from) {
        if (anchor === 'right') element.style.setProperty('--capsule-right', `${Math.max(16, window.innerWidth - from.right)}px`);
        const target = panel.current.getBoundingClientRect();
        element.style.setProperty('--capsule-inset', `inset(${from.top - target.top}px ${target.right - from.right}px ${target.bottom - from.bottom}px ${from.left - target.left}px round 18px)`);
        element.style.setProperty('--capsule-x', `${from.left - target.left - 16}px`);
        element.style.setProperty('--capsule-y', `${from.top - target.top - 6}px`);
      }
      if (!portalHost && (board || modal)) setPortalHost(modal ?? document.body);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, anchor, id, portalHost]);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    panel.current?.focus({ preventScroll: true });
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key === 'Tab') {
        const buttons = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
        const first = buttons[0]; const last = buttons.at(-1);
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', keydown);
    return () => {
      document.removeEventListener('keydown', keydown);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [open, close]);
  if (!open) return null;
  const content = <div ref={layer} className={styles.overlay} data-phone-capsule-layer data-leaving={leaving || undefined}>
    <button type="button" className={styles.scrim} data-phone-capsule-scrim aria-label="關閉篩選" tabIndex={-1} onClick={close} />
    <div ref={panel} data-capsule-panel onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } }} onAnimationEnd={(event) => { if (event.target === event.currentTarget && leaving) finish(); }} tabIndex={-1} id={id} className={styles.big} style={anchor === 'right' ? { left: 'auto', right: 'var(--capsule-right, var(--space-4))', width, maxWidth: 'calc(100% - var(--space-4) * 2)', transformOrigin: 'top right' } : undefined} role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" className={styles.header} aria-label={`收合${title}`} onClick={close}>{title}<Chevron up /></button>
      <button type="button" className={styles.complete} aria-label="完成" onClick={close}><Icon name="5071-check" size={20} /></button>
      {rows.map((row) => <div className={styles.row} key={row.key}>
        <span className={styles.meta}>{row.label}</span>
        <div className={styles.chips} role="group" aria-label={row.label}>
          {row.options.map((option, index) => <Fragment key={option.value}>
            {row.arrows && index >= (row.arrowsFrom ?? 1) && <span aria-hidden="true" className={styles.arrow}>›</span>}
            <button type="button" className={styles.option} aria-pressed={row.value === option.value}
              onClick={() => { row.onChange(option.value); if (closeOnSelect) close(); }}>
              {option.label}{option.dot && <FollowDot testId={`capsule-dot-${row.key}-${option.value}`} />}
            </button>
          </Fragment>)}
        </div>
      </div>)}
    </div>
  </div>;
  return portalHost ? createPortal(content, portalHost) : content;
}

export function Segmented<T extends string>({ options, value, onChange, accessibilityLabel }: {
  options: readonly [{ value: T; label: string }, { value: T; label: string }, ...{ value: T; label: string }[]]; value: T; onChange: (value: T) => void; accessibilityLabel: string;
}) {
  const { trackRef, indicatorRef, ready } = useSegmentIndicator(value);
  return <div ref={trackRef} data-indicator-ready={ready || undefined} className={styles.segmented} role="group" aria-label={accessibilityLabel}>
    <SegmentIndicator indicatorRef={indicatorRef} className={styles.indicator} />
    {options.map((option) => <button key={option.value} type="button" className={styles.segment}
      data-visual-selected={!ready && option.value === value} aria-pressed={option.value === value} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>;
}

export function FollowOnlyChip({ value, onChange }: { value: boolean; onChange: (value: boolean) => void }) {
  return <button type="button" className={`${styles.small} ${styles.followToggle}`} aria-label="只看追蹤" aria-pressed={value} onClick={() => onChange(!value)}>
    <Icon name={value ? '5071-star-filled' : '5071-star'} size={20} color={value ? 'var(--info)' : undefined} />只看追蹤
  </button>;
}

export function ControlRow({ floating = false, children }: { floating?: boolean; children: ReactNode }) {
  return <div className={styles.controls} data-phone-control-row data-floating={floating || undefined}>{Children.toArray(children).slice(0, 2)}</div>;
}
