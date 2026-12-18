// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { buildCharts } from '@participant/model/bracket';
import { RoundRobinDiagram } from './RoundRobinDiagram';
import { RoundRobinChart } from './RoundRobinChart';
import { roundRobin } from './test-utils';

it('renders hidden watermark text before edges and retains accessible controls', () => {
  const chart = buildCharts(roundRobin([4, 4]))[0];
  if (chart.kind !== 'round_robin') throw new Error('expected round robin');
  const html = renderToStaticMarkup(createElement(RoundRobinDiagram, { group: chart.groups[0], followed: new Set<string>(), onMatch() {}, onTeam() {} }));
  const root = document.createElement('div');
  root.innerHTML = html;
  const text = root.querySelector('[data-rr-watermark]')!;
  expect(text.textContent).toBe('A');
  expect(text.getAttribute('aria-hidden')).toBe('true');
  expect(text.parentElement?.firstElementChild).toBe(text);
  expect(root.querySelectorAll('[data-rr-legend] > span > span')).toHaveLength(4);
  expect(root.querySelectorAll('[role="button"]')).toHaveLength(10);
});
it('removes the wide heading only when a watermark fits and preserves two content children', () => {
  const chart = buildCharts(roundRobin([4, 4]))[0];
  if (chart.kind !== 'round_robin') throw new Error('expected round robin');
  const render = (title: string) => {
    const root = document.createElement('div');
    root.innerHTML = renderToStaticMarkup(createElement(RoundRobinChart, { groups: [{ ...chart.groups[0], title }], wide: true, stageControl: null, followed: new Set<string>(), roster: [], standings: [], standingsHref: '#', onToggleTeam: () => null }));
    return root;
  };
  const fitted = render('AA 組');
  expect(fitted.querySelector('[data-rr-card]')?.getAttribute('aria-label')).toBe('AA 組');
  expect(fitted.querySelector('h2')).toBeNull();
  expect(fitted.querySelector('[data-rr-adaptive-content]')?.children).toHaveLength(2);
  expect(fitted.querySelector('[class*="wideHeadDiagram"] [data-rr-legend]')).not.toBeNull();
  expect(fitted.querySelector('[class*="wideHeadDiagram"]')?.children).toHaveLength(1);
  expect(fitted.querySelector('[data-rr-diagram] [data-rr-legend]')).toBeNull();
  const fallback = render('超級長青全國公開名次賽');
  expect(fallback.querySelector('[data-rr-watermark]')).toBeNull();
  expect(fallback.querySelector('h2')?.textContent).toBe('超級長青全國公開名次賽');
});

for (const wide of [false, true]) {
  it.each(['長青組名次賽第二階段', '預賽'])('uses the ungrouped stage name %s with production group numbers (wide=' + wide + ')', (name) => {
    const snapshot = roundRobin([4]);
    snapshot.stages.find(stage => stage.id === 'stage-rr')!.name = name;
    snapshot.matches.filter(match => match.stageId === 'stage-rr').forEach(match => { match.groupNo = 1; });
    const chart = buildCharts(snapshot)[0];
    if (chart.kind !== 'round_robin') throw new Error('expected round robin');
    expect(snapshot.results.standings.find(table => table.stageId === 'stage-rr')!.groupNo).toBeNull();
    expect(chart.groups[0].title).toBe('第 1 組');
    const root = document.createElement('div');
    root.innerHTML = renderToStaticMarkup(createElement(RoundRobinChart, { groups: chart.groups, wide, stageControl: null, followed: new Set<string>(), roster: [], standings: [], standingsHref: '#', onToggleTeam: () => null }));
    expect(root.querySelector('[data-rr-card]')?.getAttribute('aria-label')).toBe(name);
    expect(root.textContent).not.toContain('第 1 組');
    if (name === '預賽') {
      expect(root.querySelector('[data-rr-watermark]')?.textContent).toBe(name);
      expect(root.querySelector('h2')).toBeNull();
    } else {
      expect(root.querySelector('[data-rr-watermark]')).toBeNull();
      expect(root.querySelector('h2')?.textContent).toBe(name);
    }
  });
}
