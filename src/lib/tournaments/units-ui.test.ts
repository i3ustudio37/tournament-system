import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { TournamentUnitsFields } from '@/app/(app)/t/[id]/TournamentUnitsFields';

import { UNIT_CATEGORIES, UNIT_CATEGORY_LABELS, listTournamentUnits } from './units';

/** The `data-unit-category` values in document order. */
function categoryOrder(html: string): string[] {
  return [...html.matchAll(/data-unit-category="([^"]+)"/g)].map((match) => match[1]);
}

describe('listTournamentUnits', () => {
  it('lists filled categories in display order and leaves out empty ones', () => {
    const lines = listTournamentUnits({ sponsor: ['E 公司'], host: ['A 協會', 'B 協會'], supervisor: ['雲月運動推廣處'] });

    expect(lines.map((line) => line.category)).toEqual(['supervisor', 'host', 'sponsor']);
    expect(lines[1]).toEqual({ category: 'host', label: '主辦單位', names: ['A 協會', 'B 協會'] });
  });

  it('returns nothing when every category is empty', () => {
    expect(listTournamentUnits({})).toEqual([]);
    expect(listTournamentUnits({ host: [] })).toEqual([]);
  });
});

describe('settings form unit lists (#13)', () => {
  it('shows the five categories in tournament settings order', () => {
    const html = renderToStaticMarkup(createElement(TournamentUnitsFields, { units: {} }));

    expect(categoryOrder(html)).toEqual([...UNIT_CATEGORIES]);
    const legends = [...html.matchAll(/<legend>([^<]+)<\/legend>/g)].map((match) => match[1]);
    expect(legends).toEqual(UNIT_CATEGORIES.map((category) => UNIT_CATEGORY_LABELS[category]));
  });

  it('starts an empty category with no rows, only the add button', () => {
    const html = renderToStaticMarkup(createElement(TournamentUnitsFields, { units: {} }));

    expect(html).not.toContain('<input');
    expect(html.match(/新增單位/g)).toHaveLength(UNIT_CATEGORIES.length);
  });

  it('renders one repeated field per saved unit, in saved order, each removable', () => {
    const html = renderToStaticMarkup(createElement(TournamentUnitsFields, {
      units: { host: ['A 協會', 'B 協會'], sponsor: ['E 公司'] },
    }));

    const fields = [...html.matchAll(/<input[^>]*>/g)].map((match) => match[0]);
    expect(fields).toHaveLength(3);
    expect(fields.map((field) => field.match(/name="([^"]+)"/)?.[1])).toEqual(['units.host', 'units.host', 'units.sponsor']);
    expect(fields.map((field) => field.match(/value="([^"]+)"/)?.[1])).toEqual(['A 協會', 'B 協會', 'E 公司']);
    expect(html).toContain('aria-label="主辦單位第 2 個"');
    expect(html).toContain('aria-label="移除主辦單位第 2 個"');
    expect(fields.some((field) => field.includes('autofocus'))).toBe(false);
  });

  it('disables adding an eleventh unit and says why', () => {
    const ten = Array.from({ length: 10 }, (_, index) => `贊助 ${index + 1}`);
    const html = renderToStaticMarkup(createElement(TournamentUnitsFields, { units: { sponsor: ten } }));

    const sponsor = html.slice(html.indexOf('data-unit-category="sponsor"'));
    const button = sponsor.slice(sponsor.lastIndexOf('<button', sponsor.indexOf('新增單位')));
    expect(button).toMatch(/^<button[^>]*disabled/);
    expect(sponsor).toContain('已達 10 個上限');
    expect(html.match(/已達 10 個上限/g)).toHaveLength(1);
  });
});
