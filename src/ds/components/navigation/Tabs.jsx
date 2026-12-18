'use client';

import React from 'react';
import { Icon } from '../brand/Icon.jsx';

/**
 * Tabs — underline tab bar. Active tab gets crimson label + indicator.
 * items: [{value,label,icon?}]
 */
export function Tabs({ items = [], value, onChange, style, ...rest }) {
  const list = items.map((t) => (typeof t === 'string' ? { value: t, label: t } : t));
  const generatedId = React.useId();
  const tabsId = rest.id ?? `tabs-${generatedId}`;

  function tabId(tabValue) {
    const safeValue = String(tabValue).replace(/[^a-zA-Z0-9_-]/g, '-');
    return `${tabsId}-tab-${safeValue}`;
  }

  function panelId(tabValue) {
    const safeValue = String(tabValue).replace(/[^a-zA-Z0-9_-]/g, '-');
    return `${tabsId}-panel-${safeValue}`;
  }

  function handleKeyDown(event, index) {
    let nextIndex = index;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % list.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + list.length) % list.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = list.length - 1;
    else return;

    event.preventDefault();
    const nextTab = event.currentTarget.parentElement?.querySelectorAll('[role="tab"]')[nextIndex];
    nextTab?.focus();
    if (list[nextIndex]) onChange?.(list[nextIndex].value);
  }

  return (
    <div style={{
      display: 'flex', gap: 4,
      borderBottom: '1px solid var(--border)',
      ...style,
    }} {...rest} id={tabsId} role="tablist" aria-orientation="horizontal">
      {list.map((t, index) => {
        const active = t.value === value;
        return (
          <button
            key={t.value}
            id={tabId(t.value)}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={panelId(t.value)}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange && onChange(t.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            style={{
              position: 'relative',
              display: 'inline-flex', alignItems: 'center', gap: 7,
              padding: '12px 14px', border: 'none', background: 'transparent',
              cursor: 'pointer',
              color: active ? 'var(--text)' : 'var(--text-subtle)',
              font: 'var(--fw-semibold) var(--fs-sm)/1 var(--font-sans)',
              transition: 'color var(--dur-fade-fast) var(--ease-standard)',
            }}
          >
            {t.icon && <Icon name={t.icon} size={16} color={active ? 'var(--accent)' : 'currentColor'} />}
            {t.label}
            <span style={{
              position: 'absolute', left: 8, right: 8, bottom: -1, height: 2,
              background: 'var(--accent)', borderRadius: 2,
              transform: active ? 'scaleX(1)' : 'scaleX(0)',
              transition: 'transform var(--dur-base) var(--ease-out)',
            }} />
          </button>
        );
      })}
    </div>
  );
}
