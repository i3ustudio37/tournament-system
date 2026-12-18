'use client';

import { useEffect, useRef, useState } from 'react';

import styles from './PublicRules.module.css';

/**
 * 「全部展開／全部收合」for the chapter list around it. Only toggles the
 * `<details>` already on the page: no state outside the DOM, no requests.
 */
export function RulesExpandAll({ initiallyAllOpen }: { initiallyAllOpen: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const [allOpen, setAllOpen] = useState(initiallyAllOpen);

  function chapters(): HTMLDetailsElement[] {
    const root = button.current?.closest('[data-public-rules]');

    return root === null || root === undefined ? [] : [...root.querySelectorAll('details')];
  }

  useEffect(() => {
    const root = button.current?.closest('[data-public-rules]');

    if (root === null || root === undefined) return;

    const sync = () => {
      const list = [...root.querySelectorAll('details')];
      setAllOpen(list.length > 0 && list.every((item) => item.open));
    };

    // `toggle` does not bubble; listen in the capture phase.
    root.addEventListener('toggle', sync, true);

    return () => root.removeEventListener('toggle', sync, true);
  }, []);

  return (
    <button
      ref={button}
      type="button"
      className={styles.expandAll}
      onClick={() => {
        const next = !allOpen;

        for (const item of chapters()) item.open = next;
        setAllOpen(next);
      }}
    >
      {allOpen ? '全部收合' : '全部展開'}
    </button>
  );
}
