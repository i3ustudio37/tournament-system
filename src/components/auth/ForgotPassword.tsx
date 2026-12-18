'use client';

import { useId, useState } from 'react';
import styles from './auth.module.css';

export function ForgotPassword({ id, buttonClassName = styles.forgotButton, noteClassName = styles.forgotNote }: {
  id?: string;
  buttonClassName?: string;
  noteClassName?: string;
}) {
  const generatedId = useId();
  const noteId = id ?? generatedId;
  const [open, setOpen] = useState(false);

  return <>
    <button type="button" className={buttonClassName}
      aria-expanded={open} aria-controls={noteId} onClick={() => setOpen(true)}>
      忘記密碼
    </button>
    <p id={noteId} className={noteClassName} role="status" hidden={!open}>
      {open && '請聯絡系統管理員重設密碼'}
    </p>
  </>;
}
