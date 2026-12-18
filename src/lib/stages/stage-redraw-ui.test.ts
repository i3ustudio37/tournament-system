// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  redrawStage: vi.fn(),
  drawStageAtSetup: vi.fn(),
  clearStageDraw: vi.fn(),
}));
vi.mock('@/components/ProductDialog', () => ({
  ProductDialog: ({ children }: { children: ReactNode }) => children,
}));

import {
  drawSummary,
  redrawVersionLabels,
  StageRedrawDialog,
  StageRedrawConfirmButton,
  type StageRedrawData,
} from '@/app/(app)/t/[id]/stages/StageRedrawDialog';
import { defaultStageConfig } from './config';
import { groupLetter } from './labels';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ready = {
  formId: 'redraw-test',
  reason: '名單更正',
  acknowledged: true,
  blockedMatchCount: 0,
  pending: false,
  published: false,
};

const redrawWithoutMatches: StageRedrawData = {
  stageId: '50000000-0000-4000-8000-000000000001',
  stageOrder: 1,
  format: 'round_robin',
  entrantCount: 2,
  drawVersion: 3,
  snapshot: {
    version: 1,
    kind: 'groups',
    method: 'random',
    sameUnit: 'separate',
    groupCount: 1,
    inputTeamIds: [
      '50000000-0000-4000-8000-000000000002',
      '50000000-0000-4000-8000-000000000003',
    ],
    groups: [[
      '50000000-0000-4000-8000-000000000002',
      '50000000-0000-4000-8000-000000000003',
    ]],
  },
  teams: [
    { id: '50000000-0000-4000-8000-000000000002', name: '北投石虎' },
    { id: '50000000-0000-4000-8000-000000000003', name: '內湖追風' },
  ],
  affectedStages: [{ stageOrder: 1, name: '分組預賽', matchCount: 0 }],
  affectedMatchCount: 0,
  blockedMatchCount: 0,
  audits: [],
};

const groupedDoubleEliminationRedraw: StageRedrawData = {
  ...redrawWithoutMatches,
  format: 'group_double_elim',
  entrantCount: 4,
  snapshot: {
    version: 1,
    kind: 'group_double_elim',
    method: 'seed',
    sameUnit: 'separate',
    groupCount: 2,
    inputTeamIds: [
      '50000000-0000-4000-8000-000000000002',
      '50000000-0000-4000-8000-000000000003',
      '50000000-0000-4000-8000-000000000006',
      '50000000-0000-4000-8000-000000000007',
    ],
    groups: [
      ['50000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000003'],
      ['50000000-0000-4000-8000-000000000006', '50000000-0000-4000-8000-000000000007'],
    ],
    bracketOrders: [
      ['50000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000003'],
      ['50000000-0000-4000-8000-000000000006', '50000000-0000-4000-8000-000000000007'],
    ],
  },
  teams: [
    { id: '50000000-0000-4000-8000-000000000002', name: '北投石虎' },
    { id: '50000000-0000-4000-8000-000000000003', name: '內湖追風' },
    { id: '50000000-0000-4000-8000-000000000006', name: '南港白鷺' },
    { id: '50000000-0000-4000-8000-000000000007', name: '大安飛鷹' },
  ],
};

function buttonMarkup(overrides: Partial<typeof ready> = {}): string {
  return renderToStaticMarkup(createElement(StageRedrawConfirmButton, {
    ...ready,
    ...overrides,
  }));
}

let activeRoot: Root | null = null;
let activeHost: HTMLDivElement | null = null;

afterEach(() => {
  if (activeRoot) {
    act(() => activeRoot?.unmount());
    activeRoot = null;
  }
  activeHost?.remove();
  activeHost = null;
});

describe('stage redraw confirmation', () => {
  it('uses the persisted draw version for current and next draw labels', () => {
    expect(redrawVersionLabels(4)).toEqual({ current: '第 4 次抽籤', next: '第 5 次抽籤' });
  });

  it('keeps the redraw trigger available for a retained snapshot with no current matches', () => {
    const html = renderToStaticMarkup(createElement(StageRedrawDialog, {
      tournamentId: '50000000-0000-4000-8000-000000000004',
      divisionId: '50000000-0000-4000-8000-000000000005',
      stageName: '分組預賽',
      data: redrawWithoutMatches,
      stages: [],
      published: false,
      onSuccess: vi.fn(),
    }));

    expect(html).toContain('重新抽籤');
    expect(html).not.toContain('disabled=""');
  });

  it('associates the redraw acknowledgement checkbox with its visible text when opened', () => {
    activeHost = document.createElement('div');
    document.body.append(activeHost);
    activeRoot = createRoot(activeHost);

    act(() => {
      activeRoot!.render(createElement(StageRedrawDialog, {
        tournamentId: '50000000-0000-4000-8000-000000000004',
        divisionId: '50000000-0000-4000-8000-000000000005',
        stageName: '分組預賽',
        data: redrawWithoutMatches,
        stages: [],
        published: false,
        onSuccess: vi.fn(),
      }));
    });

    const trigger = activeHost.querySelector<HTMLButtonElement>('button')!;
    act(() => {
      trigger.click();
    });

    const checkbox = activeHost.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const checkboxId = checkbox?.id;
    const acknowledgementLabel = checkboxId
      ? activeHost.querySelector<HTMLLabelElement>(`label[for="${checkboxId}"]`)
      : null;

    expect(checkboxId).toBeTruthy();
    expect(acknowledgementLabel).toBeTruthy();
    expect(acknowledgementLabel?.textContent).toContain('我了解不會清除任何場次，並會產生新的第 4 次抽籤');
  });

  it('shows GDE draw settings and each group bracket order in the redraw summary', () => {
    const summary = drawSummary(groupedDoubleEliminationRedraw.snapshot, groupedDoubleEliminationRedraw.teams);

    expect(summary.settings).toContainEqual(['分組方式', '依種子分組（蛇形）']);
    expect(summary.settings).toContainEqual(['同單位隊伍', '盡量不同組']);
    expect(summary.settings).toContainEqual(['組內籤位', '依種子位置安排；輪空由高種子取得']);
    expect(summary.groups).toEqual([
      { label: 'A 組', names: '北投石虎、內湖追風' },
      { label: 'B 組', names: '南港白鷺、大安飛鷹' },
    ]);
  });

  it('continues group letters in redraw summaries while retaining local snapshot group indexes', () => {
    const snapshot = groupedDoubleEliminationRedraw.snapshot;
    if (snapshot.kind !== 'group_double_elim') throw new Error('expected grouped draw snapshot');
    const firstStage = {
      id: 'first-groups', divisionId: 'division', stageOrder: 1, name: '預賽分組',
      format: 'round_robin' as const,
      config: { ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: 4 },
      status: 'active' as const,
    };
    const currentStage = {
      id: groupedDoubleEliminationRedraw.stageId, divisionId: 'division', stageOrder: 2,
      name: '分組雙敗', format: 'group_double_elim' as const,
      config: { ...defaultStageConfig('group_double_elim'), groupCount: 2 },
      status: 'active' as const,
    };
    const stages = [firstStage, currentStage];
    const summary = drawSummary(
      snapshot,
      groupedDoubleEliminationRedraw.teams,
      (localGroupNo) => groupLetter(stages, currentStage.id, localGroupNo),
    );

    expect(summary.groups.map((group) => group.label)).toEqual(['E 組', 'F 組']);
    expect(snapshot.groups).toHaveLength(2);
    expect(snapshot.bracketOrders).toHaveLength(2);
    expect(summary.groups[0]?.names).toContain('北投石虎');
  });

  it('disables confirmation when the reason is empty or whitespace', () => {
    expect(buttonMarkup({ reason: '' })).toContain('disabled=""');
    expect(buttonMarkup({ reason: '   ' })).toContain('disabled=""');
  });

  it('disables confirmation when an affected match has a result or has started', () => {
    expect(buttonMarkup({ blockedMatchCount: 1 })).toContain('disabled=""');
  });

  it('disables confirmation until the acknowledgement is checked', () => {
    expect(buttonMarkup({ acknowledged: false })).toContain('disabled=""');
  });

  it('disables confirmation after publication', () => {
    expect(buttonMarkup({ published: true })).toContain('disabled=""');
  });

  it('enables the danger confirmation only when every requirement is satisfied', () => {
    const html = buttonMarkup();
    expect(html).toContain('重新抽籤');
    expect(html).not.toContain('disabled=""');
  });
});
