'use client';

import { useEffect, useRef, useState } from 'react';

/** Delay transient requests and keep visible feedback long enough to read. */
export function useDelayedFlag(flag: boolean, { delay = 150, min = 300 } = {}) {
  const [visible, setVisible] = useState(false);
  const shownAt = useRef<number | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (flag && shownAt.current === null) {
      timer = setTimeout(() => { shownAt.current = Date.now(); setVisible(true); }, delay);
    } else if (!flag && shownAt.current !== null) {
      timer = setTimeout(() => { shownAt.current = null; setVisible(false); }, Math.max(0, min - (Date.now() - shownAt.current)));
    }
    return () => clearTimeout(timer);
  }, [flag, delay, min]);
  return visible;
}
