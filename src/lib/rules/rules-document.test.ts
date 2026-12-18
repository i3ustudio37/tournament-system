import { readFileSync } from 'node:fs';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { deriveAutoBlocks, type RulesSourceInput } from '@/lib/rules/derive';
import { createDefaultRulesDocument } from '@/lib/rules/model';
import { buildRenderedRules } from '@/lib/rules/render-model';

import { RulesDocument, formatRulesUpdatedAt } from '@/components/rules/RulesDocument';

const awardRule = [{ minTeams: 3, places: 1 }, { minTeams: 6, places: 2 }];
const source: RulesSourceInput = {
  tournament: { name: '春季盃', venue: '台北滾球場', units: { host: ['A 協會'] } },
  registration: null,
  awardRule,
  eventDays: null,
  divisions: [
    { order: 1, name: '公開組', teamCap: null, playFormat: null, playFormatCustom: null, targetDistance: null, days: [], stages: [], teamCount: 8 },
  ],
};

function render(mutate: (document: ReturnType<typeof createDefaultRulesDocument>) => void, organizerExtras = false) {
  const document = createDefaultRulesDocument();
  mutate(document);
  const rules = buildRenderedRules({ document, auto: deriveAutoBlocks(source), title: '春季盃', updatedAt: '2026-10-07T17:00:00Z', awardRule });

  return renderToStaticMarkup(createElement(RulesDocument, { rules, organizerExtras }));
}

describe('RulesDocument', () => {
  it('shows the name, 競賽規程 and the Taipei update date', () => {
    const html = render(() => {});

    expect(html).toContain('春季盃');
    expect(html).toContain('競賽規程');
    // 17:00 UTC on the 7th is already the 8th in Taipei.
    expect(html).toContain('最後更新：2026 年 10 月 8 日');
    expect(formatRulesUpdatedAt(null)).toBeNull();
    expect(formatRulesUpdatedAt('nope')).toBeNull();
  });

  it('leaves out hidden chapters, numbers the rest and keeps appendices unnumbered', () => {
    const html = render((document) => {
      document.sections.find((section) => section.key === 'purpose')!.body = '推廣滾球';
      document.sections.find((section) => section.key === 'organizers')!.hidden = true;
      document.sections.find((section) => section.key === 'coHosts')!.body = '協辦：B 協會';
      document.sections.push({ key: 'custom:7f3a9c21', hidden: false, title: '附件：同意書', body: '內容' });
      document.sections.push({ key: 'custom:7f3a9c22', hidden: true, title: '附件：隱藏', body: 'x' });
    });

    expect(html).not.toContain('主辦單位');
    expect(html).not.toContain('A 協會');
    expect(html).not.toContain('附件：隱藏');
    expect(html).toContain('一、目的');
    expect(html).toContain('二、協辦單位');
    expect(html).toContain('>附件：同意書<');
    expect(html).not.toContain('、附件');
    expect(html.match(/data-rules-chapter="custom:7f3a9c21"/g)).toHaveLength(1);
    // Empty built-in chapters (no text, no system data) are left out entirely.
    expect(html).not.toContain('罰則');
    expect(html).not.toContain('data-rules-chapter="penalties"');
  });

  it('renders text as escaped text nodes', () => {
    const html = render((document) => {
      document.sections[0].body = '<script>alert(1)</script>\n第二行';
    });

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;\n第二行');
  });

  it('draws the award rule as a table and shows per-division lines only for organizers', () => {
    const publicHtml = render(() => {});
    const organizerHtml = render(() => {}, true);

    expect(publicHtml).toContain('<table');
    expect(publicHtml).toContain('3–5 隊');
    expect(publicHtml).not.toContain('本組 8 隊');
    expect(organizerHtml).toContain('公開組：本組 8 隊，取前 2 名');
  });

  it('keeps the whole awards chapter on one printed page (#93 W8)', () => {
    const html = render(() => {}, true);
    const sectionClass = (key: string) => new RegExp(`<section class="([^"]+)" data-rules-chapter="${key}"`).exec(html)?.[1];
    const css = readFileSync(new URL('../../components/rules/RulesDocument.module.css', import.meta.url), 'utf8');

    expect(sectionClass('awards')?.split(' ')).toHaveLength(2);
    expect(sectionClass('venue')?.split(' ')).toHaveLength(1);
    expect(css).toMatch(/\.keep\s*\{\s*break-inside: avoid;\s*\}/);
  });
});

describe('rules print page (#93 W9)', () => {
  it('prints on a white page even with background graphics on', () => {
    const page = readFileSync(new URL('../../app/(app)/t/[id]/rules/print/RulesPrintView.tsx', import.meta.url), 'utf8');

    expect(page).toMatch(/@media print \{ html:has\(\[data-rules-print-page\]\), body:has\(\[data-rules-print-page\]\) \{ --bg: var\(--n-0\);[^}]*background: var\(--n-0\) !important; \}/);
  });
});
