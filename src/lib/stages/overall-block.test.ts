/** #187: 總名次 without any places is one line, and a tie is marked only by its （並列） label. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { OverallPlacementsBlock } from '@/app/(app)/t/[id]/standings/OverallPlacementsBlock';
import type { OverallPlacements } from '@/lib/stages/overall';

const empty: OverallPlacements = { rule: 'bands-v1', complete: false, hasPendingTieResolution: false, places: [], disqualified: [] };

describe('OverallPlacementsBlock presentation (issue 187)', () => {
  it('says in one line how the placements come about when none are known yet', () => {
    const html = renderToStaticMarkup(createElement(OverallPlacementsBlock, { overall: empty, teamNames: new Map() }));

    expect(html).toContain('總名次：各階段打完並送出晉級後產生');
    expect(html).not.toContain('名次待定');
  });

  it('drops the list and the explanatory note in that case, leaving only the one line', () => {
    const html = renderToStaticMarkup(createElement(OverallPlacementsBlock, { overall: empty, teamNames: new Map() }));

    expect(html.match(/standings-block/g)).toHaveLength(1);
    expect(html).not.toContain('<ol');
    expect(html).not.toContain('分段並列');
  });
});
