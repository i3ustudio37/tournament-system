'use client';

import React from 'react';

const PLACEMENT_STYLES = {
  top: { bottom: 'calc(100% + 6px)', left: '50%', transform: 'translateX(-50%)' },
  bottom: { top: 'calc(100% + 6px)', left: '50%', transform: 'translateX(-50%)' },
  left: { right: 'calc(100% + 6px)', top: '50%', transform: 'translateY(-50%)' },
  right: { left: 'calc(100% + 6px)', top: '50%', transform: 'translateY(-50%)' },
};

/**
 * Tooltip — flat n-900 tooltip bubble supporting single-line and multi-line content (`D79`, `X5`).
 */
export function Tooltip({
  content,
  children,
  open,
  defaultOpen = false,
  placement = 'top',
  disabled = false,
  style,
  bubbleStyle,
  onKeyDown,
  ...rest
}) {
  const [internalOpen, setInternalOpen] = React.useState(defaultOpen);
  const tooltipId = React.useId();
  const isControlled = open !== undefined;
  const shown = !disabled && (isControlled ? open : internalOpen);

  const show = () => {
    if (!disabled && !isControlled) setInternalOpen(true);
  };

  const hide = () => {
    if (!isControlled) setInternalOpen(false);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Escape' && !disabled) {
      hide();
    }
    if (onKeyDown) onKeyDown(e);
  };

  const trigger = React.isValidElement(children)
    ? React.cloneElement(children, {
        'aria-describedby': shown ? tooltipId : children.props?.['aria-describedby'],
      })
    : (
      <span aria-describedby={shown ? tooltipId : undefined}>
        {children}
      </span>
    );

  const isStringContent = typeof content === 'string';
  const posStyle = PLACEMENT_STYLES[placement] || PLACEMENT_STYLES.top;

  return (
    <span
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      onKeyDown={handleKeyDown}
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        ...style,
      }}
      {...rest}
    >
      {trigger}
      {shown && content != null && (
        <span
          id={tooltipId}
          role="tooltip"
          style={{
            position: 'absolute',
            zIndex: 1100,
            pointerEvents: 'none',
            display: 'inline-flex',
            flexDirection: 'column',
            gap: 4,
            padding: '6px 10px',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--n-900)',
            color: 'var(--on-accent)',
            font: 'var(--fw-semibold) var(--fs-xs)/1.35 var(--font-sans)',
            whiteSpace: isStringContent ? 'nowrap' : 'normal',
            ...(isStringContent ? {} : { width: 'max-content', maxWidth: 240 }),
            boxShadow: 'none',
            ...posStyle,
            ...bubbleStyle,
          }}
        >
          {content}
        </span>
      )}
    </span>
  );
}
