import React from 'react';

export interface DialogProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  open: boolean;
  onClose?: () => void;
  title?: React.ReactNode;
  /** Optional mono uppercase eyebrow rendered above `title`. */
  eyebrow?: React.ReactNode;
  /** Footer node, typically action Buttons. */
  footer?: React.ReactNode;
  width?: number;
  /** Use the compact 28×28 close icon button (D74). */
  compactClose?: boolean;
  /** Use compact 8px footer gap / 40px action alignment (D72). */
  footerCompact?: boolean;
  closeLabel?: string;
  /** Prevent interaction with the compact close button while pending. */
  closeDisabled?: boolean;
  children?: React.ReactNode;
}

export function DialogClose(props: {
  label: string;
  onClose?: () => void;
  disabled?: boolean;
  className?: string;
  style?: React.CSSProperties;
}): JSX.Element;

export function Dialog(props: DialogProps): JSX.Element | null;
