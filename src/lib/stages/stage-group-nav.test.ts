/** #192: stages on the first row, the open stage's groups on a second row only when it has several. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useSearchParams: () => null }));

import { StageGroupNav, type StageNavItem } from '@/components/StageGroupNav';

const groups = [{ groupNo: 1, label: 'A' }, { groupNo: 2, label: 'B' }];
const stages: StageNavItem[] = [
  { id: 'pool', label: '小組賽・分組雙敗', groups },
  { id: 'final', label: '決賽・單敗淘汰', groups: [] },
];

function nav(items: readonly StageNavItem[], defaultStageId?: string) {
  const props: Parameters<typeof StageGroupNav>[0] = {
    stages: items,
    defaultStageId,
    children: items.map((stage) => createElement('p', null, stage.label)),
  };
  return renderToStaticMarkup(createElement(StageGroupNav, props));
}

describe('StageGroupNav two rows (issue 192)', () => {
  it('lists every stage in one row with the same style, the open one not special', () => {
    const html = nav(stages, 'pool');
    const stageRow = html.match(/<div role="tablist" aria-label="階段"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? '';
    const buttons = [...stageRow.matchAll(/<button[^>]*role="tab"[^>]*>([^<]+)<\/button>/g)];

    expect(buttons.map((found) => found[1])).toEqual(['小組賽・分組雙敗', '決賽・單敗淘汰']);
    const classes = [...stageRow.matchAll(/class="([^"]*)"/g)].map((found) => found[1]);
    expect(new Set(classes.filter((value) => value.includes('stageButton')))).toHaveLength(1);
    expect(stageRow).not.toContain('<div');
  });

  it('shows the groups of the open stage on a second row after the stage row', () => {
    const html = nav(stages, 'pool');
    const stageRowEnd = html.indexOf('決賽・單敗淘汰</button>');
    const groupRow = html.indexOf('aria-label="小組賽・分組雙敗小組"');

    expect(html).toContain('aria-label="小組賽・分組雙敗小組"');
    expect(groupRow).toBeGreaterThan(stageRowEnd);
    expect(html.match(/aria-label="小組賽・分組雙敗小組"/g)).toHaveLength(1);
  });

  it('shows no group row when the open stage has one group or none', () => {
    const html = nav(stages, 'final');
    expect(html).not.toContain('小組賽・分組雙敗小組');
  });
});
