'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import type { PublicTournamentV1 } from '@contract/v1';
import type { DisplayedMatch } from './match-display';

export function useMatchFeedback(snapshot: PublicTournamentV1, rows: DisplayedMatch[]) {
  const previous = useRef<{ snapshot: PublicTournamentV1; values: Map<string, string> } | null>(null);
  const [feedback, setFeedback] = useState(() => ({ ids: new Set<string>(), generation: 0 }));
  const comparison = JSON.stringify(rows.map(row => [row.id, JSON.stringify(row.value)]));
  useLayoutEffect(() => {
    const values = new Map<string, string>(JSON.parse(comparison));
    const before = previous.current;
    const changed = before && before.snapshot !== snapshot
      ? [...values].filter(([id, value]) => before.values.has(id) && before.values.get(id) !== value).map(([id]) => id)
      : [];
    const ids = new Set(changed.length > 6 ? [] : changed);
    previous.current = { snapshot, values };
    // Paint the new server snapshot and its overlay together before the browser frame.
    setFeedback(current => ({ ids, generation: current.generation + (ids.size > 0 ? 1 : 0) }));
  }, [snapshot, comparison]);
  return feedback;
}
