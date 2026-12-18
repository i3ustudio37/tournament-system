/* eslint-disable no-restricted-syntax -- Assertions verify approved pixel breakpoints and measured CSS values. */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ViewerFrame } from '@/app/_viewer/ViewerFrame';
const css = readFileSync('src/app/_viewer/viewer.module.css', 'utf8');
const page = readFileSync('src/app/p/[slug]/page.tsx', 'utf8');

// Resolve the numeric geometry from the shipped CSS, rather than duplicating tokens.
function dimensions(width: number) {
  const minWidths = [...css.matchAll(/@media \(min-width: (\d+)px\) \{([^@]*?)(?=\n@media|$)/g)];
  let gutter = 16, sidebar = 0, gap = 0;
  for (const [, min, rules] of minWidths) {
    if (width < Number(min)) continue;
    gutter = Number(rules.match(/--viewer-gutter: (\d+)px/)?.[1] ?? gutter);
    sidebar = Number(rules.match(/--viewer-sidebar: (\d+)px/)?.[1] ?? sidebar);
    gap = Number(rules.match(/--viewer-gap: (\d+)px/)?.[1] ?? gap);
  }
  return { sidebar, content: Math.min(width, 1440) - gutter * 2 - sidebar - gap };
}
describe('S1 viewer frame', () => {
  it.each([[390, 0, 358], [768, 0, 720], [1024, 0, 976], [1280, 0, 1232], [1920, 0, 1392]])('resolves %ipx geometry from CSS', (width, sidebar, content) => {
    expect(dimensions(width)).toEqual({ sidebar, content });
  });
  it('keeps one column and the content container at every width', () => {
    expect(dimensions(899).sidebar).toBe(0);
    expect(dimensions(900).sidebar).toBe(0);
    expect(dimensions(1024).content).toBe(976);
    expect(css).not.toMatch(/sidebar|data-collapsed|data-home|grid-template-columns/);
    expect(css).toContain('container: viewer / inline-size');
  });
  it('uses one main without sidebar controls or auto-selected tournament', () => {
    const html = renderToStaticMarkup(createElement(ViewerFrame, null, createElement('main', null, '賽事')));
    expect(html.match(/<main/g)).toHaveLength(1);
    expect(html).toContain('data-viewer-content');
    expect(html).not.toMatch(/aside|button|aria-expanded|data-collapsed/);
    expect(html).not.toContain('href=');
  });
  it('mounts the frame after the rules-only and not-found branches', () => {
    expect(page.indexOf('<ViewerFrame')).toBeGreaterThan(page.indexOf('<PublicRulesMode'));
    expect(page.indexOf('<ViewerFrame')).toBeGreaterThan(page.indexOf('if (rules === null) notFound()'));
    expect(readFileSync('src/app/p/[slug]/rules/page.tsx', 'utf8')).not.toContain('ViewerFrame');
  });
});

const boardCss = readFileSync('src/app/p/[slug]/board.module.css', 'utf8');
const panelCss = readFileSync('src/app/p/[slug]/panels.module.css', 'utf8');
describe('S3–S5 viewer content queries', () => {
  it.each([[390, 1], [768, 2], [1024, 2], [1280, 3], [1920, 3]])('chooses cards from content space at %ipx', (width, columns) => {
    const content = dimensions(width).content;
    const queries = [...boardCss.matchAll(/@container viewer \(min-width: (\d+)px\) \{([^@]*?)(?=\n@|$)/g)];
    let result = 1;
    for (const [, min, body] of queries) {
      const count = body.match(/\.nowLive \.nowList[^}]*repeat\((\d+),/);
      if (content >= Number(min) && count) result = Number(count[1]);
    }
    expect(result).toBe(columns);
  });
  it('keeps the full content width and card thresholds independent at exact edges', () => {
    for (const width of [767, 768, 769, 899]) expect(dimensions(width).sidebar).toBe(0);
    for (const width of [900, 901, 1279]) expect(dimensions(width).sidebar).toBe(0);
    for (const width of [1280, 1281]) expect(dimensions(width).sidebar).toBe(0);
    expect(boardCss).toContain('@container viewer (min-width: 700px)');
    expect(boardCss).toContain('@container viewer (min-width: 1000px)');
    expect(panelCss).toContain('@container viewer (min-width: 700px)');
    expect(panelCss).toContain('@container viewer (min-width: 1000px)');
    expect(boardCss).not.toContain('repeat(4,');
  });
  it('provides full trees by viewport in the expanded content area', () => {
    expect(dimensions(1024).content).toBe(976);
    expect(panelCss).toMatch(/@media \(min-width: 640px\) \{\s*:global\(\[data-viewer-content\]\) \.desktopBracket/);
    expect(panelCss).toContain('.viewerTree { overflow: auto; max-height: min(70dvh, 680px)');
    expect(panelCss).toContain('.rrViews[data-view=');
    expect(boardCss).toContain('.viewerBoard .infoPanel { grid-template-columns: minmax(0, 1fr); }');
    expect(boardCss).toContain('.viewerBoard .infoSwitch [role=\'group\'] { flex-direction: row; flex-wrap: wrap;');
    expect(boardCss).toContain('.viewerBoard .rosterTable { min-width: 700px; }');
  });
});
