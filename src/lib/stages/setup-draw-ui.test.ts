import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  clearStageDraw: vi.fn(),
  drawStageAtSetup: vi.fn(),
  redrawStage: vi.fn(),
  adjustStageAndSchedule: vi.fn(),
  adjustStageDrawAtSetup: vi.fn(),
}));
vi.mock('@/components/ProductDialog', () => ({
  ProductDialog: ({ children, footer, open }: { children: ReactNode; footer?: ReactNode; open: boolean }) =>
    open ? createElement('div', null, children, footer) : null,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { StageAdjustTrigger, adjustmentSuccessMessage } from '@/app/(app)/t/[id]/stages/StageAdjustDialog';
import { StageExpansion } from '@/app/(app)/t/[id]/stages/StageExpansion';
import {
  StageRedrawDialog,
  type StageSetupDrawData,
} from '@/app/(app)/t/[id]/stages/StageRedrawDialog';
import type { DrawSnapshot } from '@/lib/engine';
import { defaultStageConfig } from './config';
import { STAGE_DRAW_STALE_MESSAGE, type StageDrawState } from './setup-draw';
import type { StageRecord } from './types';

const STAGE: StageRecord = {
  id: 's1', divisionId: 'd1', stageOrder: 1, name: '預賽', format: 'single_elim',
  config: defaultStageConfig('single_elim'), status: 'active',
};
const TEAMS = ['a', 'b', 'c', 'd'].map((id, index) => ({ id, name: `隊伍${id}`, org: '單位', seed: index + 1 }));
const BRACKET: DrawSnapshot = { version: 1, kind: 'bracket', inputTeamIds: ['a', 'b', 'c', 'd'], order: ['a', 'c', 'b', 'd'] };

function dialog(drawState: StageDrawState, published = false): string {
  const data: StageSetupDrawData = {
    stageId: 's1', stageOrder: 1, format: 'single_elim', entrantCount: 4,
    drawVersion: drawState === 'none' ? null : 1,
    snapshot: drawState === 'current' ? BRACKET : null,
    teams: TEAMS.map(({ id, name }) => ({ id, name })),
    affectedStages: [], affectedMatchCount: 0, blockedMatchCount: 0, audits: [],
    beforeSchedule: { drawState },
  };
  return renderToStaticMarkup(createElement(StageRedrawDialog, {
    tournamentId: 't', divisionId: 'd1', stageName: '預賽', data, stages: [STAGE], published, onSuccess: vi.fn(),
  }));
}

describe('before-schedule draw controls', () => {
  it('offers only 抽籤 when nothing is drawn', () => {
    const html = dialog('none');
    expect(html).toContain('抽籤');
    expect(html).not.toContain('重新抽籤');
    expect(html).not.toContain('取消抽籤');
    expect(html).toContain('name="stageId"');
  });

  it.each(['current', 'stale'] as const)('offers 重新抽籤 and 取消抽籤 for a %s draw', (state) => {
    const html = dialog(state);
    expect(html).toContain('重新抽籤');
    expect(html).toContain('取消抽籤');
  });

  it('disables the actions once published', () => {
    expect(dialog('none', true)).toContain('已發布，請先取消比賽');
    expect(dialog('current', true)).toContain('disabled=""');
  });
});

describe('StageExpansion before the schedule exists', () => {
  const render = (props: Partial<Parameters<typeof StageExpansion>[0]>) => renderToStaticMarkup(createElement(StageExpansion, {
    tournamentId: 't', divisionOrder: 1, stage: STAGE, stages: [STAGE], entries: [], teams: TEAMS, matches: [],
    ...props,
  }));

  it('shows the bracket order of a current draw', () => {
    const html = render({ draw: BRACKET, drawState: 'current' });
    expect(html).toContain('籤表');
    expect(html.indexOf('隊伍a')).toBeLessThan(html.indexOf('隊伍c'));
    expect(html.indexOf('隊伍c')).toBeLessThan(html.indexOf('隊伍b'));
    expect(html).not.toContain(STAGE_DRAW_STALE_MESSAGE);
  });

  it('shows the yellow stale notice and no old draw', () => {
    const html = render({ drawState: 'stale' });
    expect(html).toContain(STAGE_DRAW_STALE_MESSAGE);
    expect(html).not.toContain('尚未抽籤');
  });

  it('points to the draw button when nothing is drawn, and keeps the old text elsewhere', () => {
    expect(render({ drawState: 'none' })).toContain('按上方的「抽籤」');
    expect(render({})).toContain('到「產生賽程」');
  });
});

describe('adjust dialog before the schedule exists', () => {
  it('labels the trigger and success message for the draw-only mode', () => {
    expect(renderToStaticMarkup(createElement(StageAdjustTrigger, { published: false, onOpen: vi.fn(), label: '手動調整' }))).toContain('手動調整');
    expect(adjustmentSuccessMessage(0, true)).toContain('尚未產生賽程');
    expect(adjustmentSuccessMessage(5)).toContain('5');
  });
});
