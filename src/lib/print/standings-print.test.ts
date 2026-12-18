// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PrintStandingsSheet } from '@/app/(app)/t/[id]/standings/PrintStandingsSheet';
import { printStandingsFixture } from '@/app/style-check/print/standings/fixture';

function sample(name: Parameters<typeof printStandingsFixture>[0]) {
  const template = document.createElement('template');
  template.innerHTML = renderToStaticMarkup(createElement(PrintStandingsSheet, printStandingsFixture(name)));
  return template.content;
}

it('uses the Starfield Swiss configuration on every printed page', () => {
  const html = sample('swiss');
  const pages = [...html.querySelectorAll('[data-print-page]')];
  expect(pages).toHaveLength(2);
  expect(html.querySelectorAll('tbody tr')).toHaveLength(40);
  expect(html.querySelectorAll('tr[data-print-separator]')).toHaveLength(1);
  for (const page of pages) {
    expect(page.textContent).toContain('比序：勝 → BHN → fBHN → 分差 → 得分 → 兩隊對戰');
    expect([...page.querySelectorAll('thead th')].map(th => th.textContent))
      .toEqual(['名次', '隊伍', '出賽', '勝', 'BHN', 'fBHN', '敗', '得分', '失分', '分差', '晉級狀態']);
    expect(page.querySelectorAll('.standings-print-legend')).toHaveLength(1);
  }
});

it('starts the tiebreak line with points and only adds draw columns when draws are allowed', () => {
  const roundRobin = sample('round-robin');
  expect(roundRobin.textContent).toContain('比序：積分 → 商率 → 加賽');
  expect(roundRobin.querySelectorAll('[data-print-page]')).toHaveLength(1);
  expect(roundRobin.querySelectorAll('.standings-print-legend')).toHaveLength(1);
  const html = sample('draws');
  expect(html.textContent).toContain('比序：積分 → 商率 → 加賽');
  expect([...html.querySelectorAll('thead:first-of-type tr:first-child th')].slice(0, 7).map(th => th.textContent))
    .toEqual(['名次', '隊伍', '出賽', '積分', '勝', '和', '敗']);
});
