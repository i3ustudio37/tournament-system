'use client';

import { useEffect } from 'react';

import { followedTeamsHighlightFor, installMyTeamHighlight } from '@/lib/public/my-team';

import { useBoardFollows } from './BoardFollows';

/**
 * Marks every followed team on every tab of the public board (#123).
 *
 * Renders nothing. The tabs only carry `data-team-id`; this adds the one style
 * rule that gives the followed ids a steel blue background, and removes it when
 * the follows change. See `@/lib/public/my-team` for why the ids are checked
 * before they reach CSS.
 */
export function MyTeamHighlight({ teamIds }: { teamIds: readonly string[] }) {
  const { followedIds } = useBoardFollows();

  useEffect(() => {
    if (typeof CSS === 'undefined' || typeof CSS.escape !== 'function') return;

    const css = followedTeamsHighlightFor(followedIds, teamIds, CSS.escape);

    if (css === null) return;

    return installMyTeamHighlight<HTMLStyleElement>(css, {
      document,
      CSSStyleSheet: typeof CSSStyleSheet === 'undefined' ? undefined : CSSStyleSheet,
    });
  }, [followedIds, teamIds]);

  return null;
}
