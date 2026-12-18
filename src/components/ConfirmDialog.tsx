'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Button, Checkbox, Dialog, DialogClose, Icon, Input } from '@/ds';
import { Callout } from './Callout';
import { isolateDialog } from './isolateDialog';
import { ProductDialog } from './ProductDialog';
import styles from './ConfirmDialog.module.css';

export interface ConfirmPayload { reason?: string; }

type ConfirmationLevel =
  | { level: 1 | 2 | 3; expectedName?: never; compareName?: never }
  | { level: 4; expectedName: string; compareName?: (entered: string, expected: string) => boolean };

type ConfirmationAction =
  | { confirmType?: 'button'; onConfirm: (payload: ConfirmPayload) => void }
  | { confirmType: 'submit'; onConfirm?: never };

export type ConfirmDialogProps = ConfirmationLevel & ConfirmationAction & {
  open: boolean;
  title: string;
  body?: ReactNode;
  impacts?: readonly string[];
  checkLabel?: string;
  confirmLabel: string;
  confirmIcon?: string;
  cancelLabel?: string;
  danger?: boolean;
  solidDanger?: boolean;
  busy?: boolean;
  confirmDisabled?: boolean;
  error?: string | null;
  maxLength?: number;
  /** Native form association supports both an outer form and a form ID. */
  form?: string;
  reasonName?: string;
  checkName?: string;
  nameFieldName?: string;
  children?: ReactNode;
  /** Change when another operation target reuses an already-open dialog. */
  resetKey?: string | number;
  /** Default keeps legacy ProductDialog output unchanged; `'sheet'` uses 494 DS Dialog layout. */
  variant?: 'default' | 'sheet';
  /** Render the `'sheet'` card inline without scrim or focus isolation (specimen page use). */
  inline?: boolean;
  /** Use the native DS checkbox in organizer confirmations. */
  nativeCheckbox?: boolean;
  onClose: () => void;
};

const LEVEL_LABELS = { 1: '一般確認', 2: '勾選確認', 3: '輸入原因＋勾選', 4: '輸入完整名稱' };
const SHEET_FOCUSABLE = 'button:not([disabled]), input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex="0"]';

/** Unmount the fields on close so reopening always needs fresh confirmation. */
export function ConfirmDialog(props: ConfirmDialogProps) {
  return props.open ? <ConfirmDialogContent key={`${props.resetKey ?? ''}:${props.level}:${props.title}:${props.expectedName ?? ''}`} {...props} /> : null;
}

function ConfirmDialogContent(props: ConfirmDialogProps) {
  if (props.variant === 'sheet') {
    return <ConfirmSheetContent {...props} />;
  }
  return <ConfirmDefaultContent {...props} />;
}

function ConfirmDefaultContent({
  level, title, body, impacts = [], checkLabel = '我了解上述影響',
  confirmLabel, confirmIcon, cancelLabel = '取消', danger = false, busy = false, confirmDisabled = false, error,
  expectedName, compareName, maxLength = 200, confirmType = 'button', form,
  reasonName = 'reason', checkName = 'confirmed', nameFieldName = 'confirmName',
  children, onClose, onConfirm,
}: ConfirmDialogProps) {
  const id = useId();
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);
  const [name, setName] = useState('');
  const hasCheck = level === 2 || level === 3;
  const reasonLength = reason.trim().length;
  const reasonOk = level !== 3 || (reasonLength >= 1 && reason.length <= maxLength);
  const nameOk = level !== 4 || (expectedName !== undefined && expectedName.length > 0
    && (compareName ? compareName(name, expectedName) : name === expectedName));
  const ready = !busy && !confirmDisabled && reasonOk && (!hasCheck || checked) && nameOk;

  function confirm(event: MouseEvent<HTMLButtonElement>) {
    if (!ready) { event.preventDefault(); return; }
    onConfirm?.(level === 3 ? { reason: reason.trim() } : {});
  }

  return (
    <ProductDialog
      open
      pending={busy}
      onClose={onClose}
      title={title}
      eyebrow={`強度 ${level} · ${LEVEL_LABELS[level]}`}
      descriptionId={body ? `${id}-body` : undefined}
      footer={(
        <>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>{cancelLabel}</Button>
          <Button
            type={confirmType}
            form={form}
            variant={danger ? 'danger' : 'primary'}
            iconLeft={confirmIcon}
            loading={busy}
            disabled={!ready}
            onClick={confirm}
          >{busy ? '處理中…' : confirmLabel}</Button>
        </>
      )}
    >
      {body && <div id={`${id}-body`} className={styles.body}>{body}</div>}
      {impacts.length > 0 && (
        <section className={styles.impacts} aria-labelledby={`${id}-impacts`}>
          <h3 id={`${id}-impacts`}>影響說明</h3>
          <ul>{impacts.map((impact, index) => <li key={index}>{impact.includes('無法復原') ? <strong>{impact}</strong> : impact}</li>)}</ul>
        </section>
      )}
      {children}
      {level === 3 && (
        <div className={styles.field}>
          <label htmlFor={`${id}-reason`}>原因（必填）</label>
          <textarea
            id={`${id}-reason`}
            name={reasonName}
            form={form}
            rows={3}
            required
            maxLength={maxLength}
            value={reason}
            disabled={busy}
            aria-describedby={`${id}-reason-hint`}
            onChange={(event) => setReason(event.currentTarget.value)}
          />
          <span id={`${id}-reason-hint`} className={styles.hint} aria-live="polite" aria-atomic="true">1–{maxLength} 字 · 目前 {reason.length} 字</span>
        </div>
      )}
      {level === 4 && (
        // A labelled block, not a DS input frame: no focus box around it, and no
        // error line appearing mid-typing — the confirm button stays disabled until the name matches.
        <div className={styles.field} data-plain-field>
          <label htmlFor={`${id}-name`}>請輸入完整名稱以確認</label>
          <span id={`${id}-name-hint`} className={styles.hint}>{expectedName}</span>
          <input
            id={`${id}-name`}
            name={nameFieldName}
            form={form}
            type="text"
            autoComplete="off"
            required
            value={name}
            disabled={busy}
            aria-describedby={`${id}-name-hint`}
            onChange={(event) => setName(event.currentTarget.value)}
          />
        </div>
      )}
      {hasCheck && (
        <label className={styles.check}>
          <input
            type="checkbox"
            name={checkName}
            form={form}
            value="yes"
            required
            checked={checked}
            disabled={busy}
            onChange={(event) => setChecked(event.currentTarget.checked)}
          />
          <span>{checkLabel}</span>
        </label>
      )}
      {error && <Callout tone="danger" title="操作未完成" body={error} />}
    </ProductDialog>
  );
}

function ConfirmSheetContent({
  level, title, body, impacts = [], checkLabel = '我了解上述影響',
  confirmLabel, confirmIcon, cancelLabel = '取消', danger = false, solidDanger = false, busy = false, confirmDisabled = false, error,
  expectedName, compareName, maxLength = 200, confirmType = 'button', form,
  reasonName = 'reason', checkName = 'confirmed', nameFieldName = 'confirmName',
  children, inline = false, nativeCheckbox = false, onClose, onConfirm,
}: ConfirmDialogProps) {
  const id = useId();
  const hostRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);
  const [name, setName] = useState('');
  const hasCheck = level === 2 || level === 3;
  const reasonLength = reason.trim().length;
  const reasonOk = level !== 3 || (reasonLength >= 1 && reason.length <= maxLength);
  const nameOk = level !== 4 || (expectedName !== undefined && expectedName.length > 0
    && (compareName ? compareName(name, expectedName) : name === expectedName));
  const ready = !busy && !confirmDisabled && reasonOk && (!hasCheck || checked) && nameOk;
  const close = busy ? undefined : onClose;

  useLayoutEffect(() => {
    if (inline) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = hostRef.current?.querySelector<HTMLElement>('[role="dialog"]');
    const restore = dialog ? isolateDialog(dialog) : undefined;
    (dialog?.querySelector<HTMLElement>(SHEET_FOCUSABLE) ?? dialog)?.focus();
    return () => { restore?.(); trigger?.focus(); };
  }, [inline]);

  useEffect(() => {
    if (inline) return;
    const dialog = hostRef.current?.querySelector<HTMLElement>('[role="dialog"]');
    const active = document.activeElement;
    if (!dialog?.contains(active) || active === dialog || active?.matches(':disabled')) {
      (dialog?.querySelector<HTMLElement>(SHEET_FOCUSABLE) ?? dialog)?.focus();
    }
  }, [inline, busy]);

  useEffect(() => {
    if (!inline && !busy && error) errorRef.current?.focus();
  }, [inline, busy, error]);

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (inline) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close?.();
      return;
    }
    if (event.key !== 'Tab') return;
    const items = [...(hostRef.current?.querySelectorAll<HTMLElement>(SHEET_FOCUSABLE) ?? [])];
    const first = items[0];
    const last = items.at(-1);
    if (!first) {
      event.preventDefault();
      hostRef.current?.querySelector<HTMLElement>('[role="dialog"]')?.focus();
      return;
    }
    if (!items.some((item) => item === document.activeElement)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
      return;
    }
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  function confirm(event: MouseEvent<HTMLButtonElement>) {
    if (!ready) { event.preventDefault(); return; }
    onConfirm?.(level === 3 ? { reason: reason.trim() } : {});
  }

  const sheetBody = (
    <div className={styles.sheetBody}>
      {body && <div id={`${id}-body`} className={styles.sheetBodyText}>{body}</div>}
      {impacts.length > 0 && (
        <section className={styles.sheetImpacts} aria-labelledby={`${id}-impacts`}>
          <h4 id={`${id}-impacts`}>影響說明</h4>
          <ul>{impacts.map((impact, index) => <li key={index}>{impact.includes('無法復原') ? <strong>{impact}</strong> : impact}</li>)}</ul>
        </section>
      )}
      {children}
      {level === 3 && (
        <div className={styles.sheetField}>
          <label htmlFor={`${id}-reason`}>原因（必填）</label>
          <textarea
            id={`${id}-reason`}
            name={reasonName}
            form={form}
            rows={3}
            required
            maxLength={maxLength}
            value={reason}
            disabled={busy}
            aria-describedby={`${id}-reason-hint`}
            onChange={(event) => setReason(event.currentTarget.value)}
          />
          <span id={`${id}-reason-hint`} className={styles.sheetHint} aria-live="polite" aria-atomic="true">1–{maxLength} 字 · 目前 {reason.length} 字</span>
        </div>
      )}
      {level === 4 && (
        <div className={styles.sheetField}>
          <label htmlFor={`${id}-name`}>請輸入完整名稱以確認</label>
          <span id={`${id}-name-hint`} className={styles.sheetHint}>{expectedName}</span>
          <Input
            id={`${id}-name`}
            size="lg"
            name={nameFieldName}
            form={form}
            type="text"
            autoComplete="off"
            required
            value={name}
            disabled={busy}
            aria-describedby={`${id}-name-hint`}
            onChange={(event) => setName(event.currentTarget.value)}
          />
        </div>
      )}
      {hasCheck && (
        <label htmlFor={`${id}-check`} className={styles.sheetCheck}>
          {nativeCheckbox ? (
            <Checkbox native
              id={`${id}-check`}
              name={checkName}
              form={form}
              value="yes"
              required
              checked={checked}
              disabled={busy}
              onChange={(event) => setChecked(event.currentTarget.checked)}
            />
          ) : (
            <span className={styles.sheetCheckBox} data-checked={checked || undefined}>
              <input
                id={`${id}-check`}
                type="checkbox"
                name={checkName}
                form={form}
                value="yes"
                required
                checked={checked}
                disabled={busy}
                onChange={(event) => setChecked(event.currentTarget.checked)}
              />
              {checked && <Icon name="check" size={14} color="var(--on-accent)" strokeWidth={3} />}
            </span>
          )}
          <span>{checkLabel}</span>
        </label>
      )}
      {error && (
        <div ref={errorRef} className={styles.sheetError} tabIndex={-1} data-dialog-error="">
          <Callout tone="danger" title="操作未完成" body={error} />
        </div>
      )}
    </div>
  );

  const footer = (
    <>
      <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>{cancelLabel}</Button>
      <Button
        type={confirmType}
        form={form}
        variant={danger && !solidDanger ? 'danger' : 'primary'}
        iconLeft={confirmIcon}
        loading={busy}
        disabled={!ready}
        style={!danger && !ready ? { boxShadow: 'none' } : undefined}
        onClick={confirm}
      >{busy ? '處理中…' : confirmLabel}</Button>
    </>
  );

  if (inline) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={body ? `${id}-body` : undefined}
        className={styles.sheetInlineDialog}
      >
        <div className={styles.sheetInlineHeader}>
          <h3 id={`${id}-title`} className={styles.sheetInlineTitle}>{title}</h3>
          <DialogClose className={styles.sheetInlineClose} label="關閉" disabled={busy} onClose={close} />
        </div>
        <div className={styles.sheetInlineBody}>{sheetBody}</div>
        <div className={styles.sheetInlineFooter}>{footer}</div>
      </div>
    );
  }

  return (
    <div ref={hostRef} className={styles.sheetHost} onKeyDown={keyboard}>
      <Dialog
        open
        onClose={close}
        title={title}
        width={440}
        compactClose
        closeDisabled={busy}
        footerCompact
        closeLabel="關閉"
        aria-describedby={body ? `${id}-body` : undefined}
        aria-busy={busy || undefined}
        tabIndex={-1}
        className={styles.sheetDialog}
        style={{ boxShadow: 'var(--shadow-surface-lg)' }}
        footer={footer}
      >
        {sheetBody}
      </Dialog>
    </div>
  );
}
