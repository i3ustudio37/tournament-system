import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { OverallPlacementsBlock } from '@/app/(app)/t/[id]/standings/OverallPlacementsBlock';
import { disqualifiedTeamIdsOf } from '@/lib/public/advancement-adjustments';

import type { OverallPlacements } from './overall';
import { awardPlacesLine, overallView } from './overall-view';

/** 1, 2, 3–4 (tied), 5, then a disqualified team. */
const OVERALL: OverallPlacements = {
  rule: 'bands-v1',
  complete: true,
  hasPendingTieResolution: false,
  places: [
    { place: 1, teamId: 'a', bandEnd: null },
    { place: 2, teamId: 'b', bandEnd: null },
    { place: 3, teamId: 'c', bandEnd: 4 },
    { place: 3, teamId: 'd', bandEnd: 4 },
    { place: 5, teamId: 'e', bandEnd: null },
  ],
  disqualified: ['x'],
};

const awarded = (x: number | null) => overallView(OVERALL, x).bands.map((band) => [band.label, band.awarded]);

describe('overallView — 頒獎名額', () => {
  it('without X every band is awarded and there is no line', () => {
    const view = overallView(OVERALL, null);
    expect(view.awardLine).toBeNull();
    expect(view.bands.every((band) => band.awarded)).toBe(true);
    expect(overallView(OVERALL).awardLine).toBeNull();
  });

  it('bands starting after X are 僅供參考', () => {
    expect(awarded(2)).toEqual([['第 1 名', true], ['第 2 名', true], ['第 3–4 名（並列）', false], ['第 5 名', false]]);
    expect(overallView(OVERALL, 2).awardLine).toBe('取 2 名頒獎，其餘名次僅供參考');
  });

  it('a tied band that straddles X is awarded as a whole', () => {
    // X = 3 cuts the 3–4 band in the middle: it starts at 3, so both teams are awarded.
    expect(awarded(3)).toEqual([['第 1 名', true], ['第 2 名', true], ['第 3–4 名（並列）', true], ['第 5 名', false]]);
    expect(awarded(4)[2]).toEqual(['第 3–4 名（並列）', true]);
  });

  it('X larger than the list awards everything; X = 1 awards only the first band', () => {
    expect(awarded(512).every(([, ok]) => ok)).toBe(true);
    expect(awarded(1)).toEqual([['第 1 名', true], ['第 2 名', false], ['第 3–4 名（並列）', false], ['第 5 名', false]]);
  });

  it('the disqualified are passed on, never inside a band, whatever X is', () => {
    for (const x of [null, 1, 100]) {
      const view = overallView(OVERALL, x);
      expect(view.disqualified).toEqual(['x']);
      expect(view.bands.flatMap((band) => band.teamIds)).not.toContain('x');
    }
  });

  it('the line text', () => {
    expect(awardPlacesLine(8)).toBe('取 8 名頒獎，其餘名次僅供參考');
  });
});

describe('disqualifiedTeamIdsOf — only 取消資格 leaves the list; 棄賽 does not', () => {
  it('reads kind, whichever side the records come from', () => {
    const ids = disqualifiedTeamIdsOf([
      { teamId: 'a', kind: 'disqualified' },
      { teamId: 'b', kind: 'withdrawn' },
      { teamId: 'c', kind: 'disqualified' },
    ]);
    expect([...ids].sort()).toEqual(['a', 'c']);
    expect(disqualifiedTeamIdsOf(undefined).size).toBe(0);
  });
});

describe('OverallPlacementsBlock', () => {
  const names = new Map([['a', '甲隊'], ['b', '乙隊'], ['c', '丙隊'], ['d', '丁隊'], ['e', '戊隊'], ['x', '己隊']]);
  const html = (awardPlaces: number | null) =>
    renderToStaticMarkup(createElement(OverallPlacementsBlock, { overall: OVERALL, teamNames: names, awardPlaces }));

  it('with X: the line above the list, 僅供參考 on the later bands, the disqualified row last', () => {
    const out = html(2);
    expect(out.indexOf('取 2 名頒獎，其餘名次僅供參考')).toBeGreaterThan(-1);
    expect(out.indexOf('取 2 名頒獎')).toBeLessThan(out.indexOf('<ol'));
    // 3–4 and 5 are reference only: two badges.
    expect(out.match(/僅供參考/g)!.length).toBe(1 + 2);
    expect(out.indexOf('取消資格')).toBeGreaterThan(out.indexOf('第 5 名'));
    expect(out).toContain('己隊');
    expect(out).toContain('主辦方調整・取消資格');
  });

  it('without X: no line and no 僅供參考, but the disqualified row is still last', () => {
    const out = html(null);
    expect(out).not.toContain('頒獎');
    expect(out).not.toContain('僅供參考');
    expect(out).toContain('取消資格');
    expect(out.lastIndexOf('己隊')).toBeGreaterThan(out.lastIndexOf('戊隊'));
  });

  it('a division where nobody has a place yet still lists the disqualified', () => {
    const out = renderToStaticMarkup(createElement(OverallPlacementsBlock, {
      overall: { ...OVERALL, complete: false, places: [] }, teamNames: names,
    }));
    expect(out).not.toContain('>名次待定。<');
    expect(out).toContain('己隊');
  });
});
