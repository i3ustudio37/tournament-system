/** #193: the loser of a decided match reads grey; the winner keeps ✓勝 and bold. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { MatchCard } from '@/components/MatchCard';

function card(teams: [{ name: string; winner?: boolean }, { name: string; winner?: boolean }]) {
  return renderToStaticMarkup(createElement(MatchCard, { no: 1, status: 'done', teams }));
}

describe('MatchCard loser styling (issue 193)', () => {
  it('marks only the side that did not win', () => {
    const html = card([{ name: '甲隊', winner: true }, { name: '乙隊', winner: false }]);
    const loserRow = html.match(/<div class="([^"]*loser[^"]*)"[^>]*>[\s\S]*?乙隊/);
    expect(loserRow).not.toBeNull();
    expect(html.match(/loser/g)).toHaveLength(1);
    expect(html).toContain('勝</span>');
  });

  it('marks nobody while the match is undecided', () => {
    expect(card([{ name: '甲隊' }, { name: '乙隊' }])).not.toContain('loser');
  });
});
