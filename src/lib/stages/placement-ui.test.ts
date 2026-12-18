import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  applyStagePlan: vi.fn(),
  changeStageStructure: vi.fn(),
  editStage: vi.fn(),
  previewStageStructureChange: vi.fn(),
  removeStage: vi.fn(),
  reorderStage: vi.fn(),
}));

import { advanceLabel, decidedPlacesLabel } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { FinalPlacementsBlock } from '@/app/(app)/t/[id]/standings/FinalPlacementsBlock';

describe('S8a placement and advance UI helpers', () => {
  it('lists every place decided by the games that are played', () => {
    expect(decidedPlacesLabel('single_elim', 1)).toBe('決定冠軍');
    expect(decidedPlacesLabel('single_elim', 2)).toBe('決定第 1–2 名');
    expect(decidedPlacesLabel('single_elim', 3)).toBe('決定第 1–4 名');
    expect(decidedPlacesLabel('single_elim', 5)).toBe('決定第 1–8 名');
    expect(decidedPlacesLabel('double_elim', 4)).toBe('決定第 1–4 名');
    // 5 隊選 5：只分得出第 1–5 名。
    expect(decidedPlacesLabel('single_elim', 5, 5)).toBe('決定第 1–5 名');
    expect(decidedPlacesLabel('single_elim', 8, 6)).toBe('決定第 1–6 名');
    expect(decidedPlacesLabel('single_elim', 3, 16)).toBe('決定第 1–4 名');
  });

  it('labels grouped advancement per group when it divides evenly', () => {
    expect(advanceLabel(2, 2)).toBe('每組前 1 名晉級（共 2 隊）');
    expect(advanceLabel(4, 3)).toBe('前 4 隊晉級');
    expect(advanceLabel(4, 1)).toBe('前 4 隊晉級');
  });

  it('keeps GDE placement rows grouped, including tied and match-decided ranks beyond scope', () => {
    const html = renderToStaticMarkup(createElement(FinalPlacementsBlock, {
      stageName: '分組雙敗',
      stageId: 'placement-stage',
      scope: 2,
      groupCount: 2,
      advanceCount: 2,
      placements: {
        scope: 2,
        complete: false,
        placements: [
          { group: 1, rank: 1, teamId: 'a1', decidedBy: 'gde:g1:wb:r1:m1' },
          { group: 1, rank: 2, teamId: 'a2', decidedBy: 'gde:g1:lb:r1:m1' },
          { group: 1, rank: 2, teamId: 'a3', decidedBy: 'gde:g1:lb:r1:m1' },
          { group: 1, rank: 3, teamId: 'a4', decidedBy: 'gde:g1:pl:p3-4' },
          { group: 2, rank: 1, teamId: 'b1', decidedBy: 'gde:g2:wb:r1:m1' },
          { group: 2, rank: 2, teamId: null, decidedBy: null },
        ],
      },
      teamNames: new Map([
        ['a1', 'A 組冠軍'], ['a2', 'A 組亞軍'], ['a3', 'A 組並列隊'], ['a4', 'A 組第 4 名'], ['b1', 'B 組冠軍'],
      ]),
      outstanding: 2,
    }));

    expect(html).toContain('A 組最終名次');
    expect(html).toContain('B 組最終名次');
    expect(html).toContain('A 組第 4 名');
    expect(html).toContain('並列第 2 名');
    expect(html).toContain('B 組冠軍');
    expect(html).not.toContain('B 組亞軍');
  });
});
