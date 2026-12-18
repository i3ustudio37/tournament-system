'use client';

import React from 'react';
import { Icon } from '../brand/Icon.jsx';
import { Switch } from '../forms/Switch.jsx';
import styles from './SortableChapterRow.module.css';

/**
 * SortableChapterRow — draggable chapter list item with grip handle, title/note,
 * and visibility toggle (`G02`, board 467).
 */
export function SortableChapterRow({
  title,
  note,
  selected = false,
  hidden = false,
  dragging = false,
  insertPosition = null,
  onSelect,
  onToggleHidden,
  handleProps,
  eyeLabel,
  disabled = false,
  variant = 'chapter',
  locked = false,
  number,
  description,
  className = '',
  ...rest
}) {
  if (variant === 'tiebreak') {
    return (
      <li
        className={[styles.row, styles.tiebreak, locked ? styles.tiebreakLocked : '', className].filter(Boolean).join(' ')}
        data-insert={insertPosition || undefined}
        data-unused={hidden || undefined}
        data-placeholder={dragging || undefined}
        {...rest}
      >
        {locked ? (
          <span className={styles.lock} title="固定，不能移動"><Icon name="lock" size={15} /></span>
        ) : (
          <button
            type="button"
            className={styles.handle}
            disabled={disabled}
            title="拖曳或按方向鍵調整順序"
            {...handleProps}
          >
            <Icon name="grip-vertical" size={16} />
          </button>
        )}
        <span className={styles.number} aria-hidden="true">{number}</span>
        <div className={styles.tiebreakContent}>
          <div className={styles.tiebreakTitle}>
            {title}
            {note && <span className={styles.abbreviation}>{note}</span>}
          </div>
          {description && <div className={styles.description}>{description}</div>}
        </div>
        {!locked && onToggleHidden && (
          <div className={styles.switch}>
            <Switch type="button" size="sm" checked={!hidden} disabled={disabled} aria-label={eyeLabel} onChange={onToggleHidden} />
          </div>
        )}
      </li>
    );
  }

  const rowClasses = [
    styles.row,
    selected ? styles.rowSelected : '',
    hidden ? styles.rowHidden : '',
    dragging ? styles.rowDragging : '',
    className,
  ].filter(Boolean).join(' ');

  const label = (
    <>
      <span className={styles.title}>{title}</span>
      {note ? <em className={styles.note}>{note}</em> : null}
    </>
  );

  return (
    <li
      className={rowClasses}
      data-insert={insertPosition || undefined}
      data-hidden={hidden || undefined}
      data-dragging={dragging || undefined}
      aria-current={selected ? 'true' : undefined}
      {...rest}
    >
      <button
        type="button"
        className={styles.handle}
        disabled={disabled}
        title="拖曳或按方向鍵調整順序"
        {...handleProps}
      >
        <Icon name="grip-vertical" size={16} />
      </button>
      {onSelect ? (
        <button
          type="button"
          className={styles.selectButton}
          onClick={onSelect}
          aria-pressed={selected}
        >
          {label}
        </button>
      ) : (
        <span className={styles.selectButton}>{label}</span>
      )}
      {onToggleHidden && (
        <button
          type="button"
          className={styles.eye}
          disabled={disabled}
          aria-pressed={hidden}
          aria-label={eyeLabel || (hidden ? `顯示「${title}」` : `隱藏「${title}」`)}
          title={hidden ? '目前隱藏，按一下顯示' : '按一下隱藏'}
          onClick={onToggleHidden}
        >
          <Icon name={hidden ? 'eye-off' : 'eye'} size={16} />
        </button>
      )}
    </li>
  );
}
