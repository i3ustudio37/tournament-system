'use client';

import React from 'react';
import { Icon } from '../brand/Icon.jsx';
import styles from './CourtRow.module.css';

/**
 * CourtRow — single inline court editor row with mono number, transparent 32px
 * input, and delete button (`G11`, board 466).
 */
export function CourtRow({
  courtNo,
  value,
  onChange,
  onBlur,
  placeholder = '未命名',
  maxLength,
  inputId,
  inputLabel,
  invalid = false,
  disabled = false,
  deleteDisabled = false,
  deleteLabel,
  onDelete,
  status,
  className = '',
  ...rest
}) {
  return (
    <div className={`${styles.root} ${className}`.trim()} {...rest}>
      <div className={styles.row}>
        <span className={styles.number} aria-hidden="true">{courtNo}</span>
        <input
          id={inputId}
          type="text"
          className={styles.input}
          value={value}
          onChange={onChange}
          onBlur={onBlur}
          placeholder={placeholder}
          maxLength={maxLength}
          disabled={disabled}
          aria-label={inputLabel || `場地 ${courtNo} 名稱`}
          aria-invalid={invalid || undefined}
        />
        <button
          type="button"
          className={styles.deleteButton}
          disabled={deleteDisabled}
          aria-label={deleteLabel || `刪除場地 ${courtNo}`}
          onClick={onDelete}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
      {status ? <div className={styles.status}>{status}</div> : null}
    </div>
  );
}
