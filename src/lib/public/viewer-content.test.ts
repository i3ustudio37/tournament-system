/* eslint-disable no-restricted-syntax -- Assertions verify approved readable table widths. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('next/navigation', () => ({ useSearchParams: () => null }));
import { PublicBracket } from '@/app/p/[slug]/PublicBracket';
import { PublicStandings } from '@/app/p/[slug]/PublicStandings';
import { PublicRoster } from '@/app/p/[slug]/PublicRoster';
import { fixtureBracketBoard } from './contract-fixture-bracket';
import { fixtureBoard } from './contract-fixture';
import { fixtureSwissBoard } from './contract-fixture-swiss';
describe('S4/S5 scrollable viewer data', () => {
  it('gives single, double and grouped double elimination one scroller each, with all nodes preserved', () => {
    const board = fixtureBracketBoard();
    const props = { basePath: '/p/sample', stages: board.stages, matches: board.matches, teams: board.teams, entries: board.entries };
    const viewer = renderToStaticMarkup(createElement(PublicBracket, { ...props, viewer: true }));
    const preview = renderToStaticMarkup(createElement(PublicBracket, props));
    expect(viewer.match(/class="bracket-external/g)).toHaveLength(4);
    expect(viewer).not.toContain('class="bracket-scroll');
    expect(preview.match(/class="bracket-scroll/g)).toHaveLength(4);
    expect(viewer.match(/data-region-scroll="true" role="region"[^>]*tabindex="0"/g)).toHaveLength(4);
    expect(viewer.match(/bracket-node-box/g)?.length).toBe(preview.match(/bracket-node-box/g)?.length);
    expect(viewer.match(/查看完整隊名與對戰/g)).toHaveLength(4);
    expect(viewer).toContain('可左右與上下捲動查看完整賽程圖');
  });
  it('uses a readable width floor and keyboard scroll access for full ranking columns', () => {
    const board = fixtureBoard();
    const props = { stages: board.stages, matches: board.matches, teams: board.teams, entries: board.entries };
    const viewer = renderToStaticMarkup(createElement(PublicStandings, { ...props, viewer: true }));
    const preview = renderToStaticMarkup(createElement(PublicStandings, props));
    expect(viewer).toContain('min-width:768px');
    expect(preview).toContain('min-width:0');
    expect(viewer).toMatch(/role="region" aria-label="[^"]*完整排名，可左右捲動" tabindex="0"/);
  });
  it('adds space for Swiss criteria without dropping their values', () => {
    const board = fixtureSwissBoard();
    const html = renderToStaticMarkup(createElement(PublicStandings, { ...board, viewer: true }));
    const widths = [...html.matchAll(/min-width:(\d+)px/g)].map((match) => Number(match[1]));
    expect(widths.some((width) => width > 768)).toBe(true);
    expect(html).toContain('比序');
  });
  it('keeps all roster staff fields in a focusable regional table', () => {
    const board = fixtureBoard();
    const html = renderToStaticMarkup(createElement(PublicRoster, { teams: board.teams.map((team) => ({ ...team, divisionName: '公開組' })), divisionPills: [], groupByDivision: false }));
    expect(html).toContain('aria-label="完整隊職員名單，可左右捲動" tabindex="0"');
    expect(html.match(/<thead>[\s\S]*?<\/thead>/)?.[0].replace(/<[^>]+>/g, '')).toBe('單位隊伍名稱領隊管理教練隊員');
  });
});
