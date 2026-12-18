'use client';

import { useEffect, useEffectEvent, useId, useRef, type ReactNode } from 'react';

import { IconButton } from '../core/IconButton.jsx';

import styles from './HelpPopover.module.css';

interface HelpPopoverProps {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children?: ReactNode;
}

/** Anchored help for a setting. The caller can share one open state across fields. */
export function HelpPopover({ label, open, onOpenChange, children }: HelpPopoverProps) {
  const id = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const dismiss = useEffectEvent(() => {
    onOpenChange(false);
    trigger.current?.focus();
  });

  useEffect(() => {
    if (!open) return;
    panel.current?.focus();

    function handleClick(event: MouseEvent) {
      if (event.target instanceof Node && !anchor.current?.contains(event.target)) dismiss();
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        dismiss();
      }
    }

    document.addEventListener('click', handleClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('click', handleClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div className={styles.anchor} ref={anchor}>
      <IconButton
        ref={trigger}
        type="button"
        icon="circle-question-mark"
        variant="ghost"
        size="sm"
        round
        style={{ width: 'var(--space-6)', height: 'var(--space-6)' }}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          onOpenChange(!open);
          if (open) trigger.current?.focus();
        }}
      />
      <div
        id={id}
        role={open ? 'dialog' : undefined}
        aria-label={open ? label : undefined}
        tabIndex={-1}
        ref={panel}
        hidden={!open}
        className={styles.panel}
      >
        {children}
      </div>
    </div>
  );
}
