// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  adjustStageAndSchedule: vi.fn(),
  adjustStageDrawAtSetup: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import {
  applyStageAdjustSelection,
  adjustmentSuccessMessage,
  hasStageAdjustChanges,
  StageAdjustBoard,
  StageAdjustDialog,
  StageAdjustTrigger,
  stageAdjustmentWarningMessages,
  stageAdjustmentSections,
  undoStageAdjust,
} from '@/app/(app)/t/[id]/stages/StageAdjustDialog';
import { adjustStageAndSchedule } from '@/app/(app)/t/[id]/stages/actions';
import type { DrawSnapshot } from '@/lib/engine';
import { defaultStageConfig } from './config';
import type { StageRecord } from './types';

const teams = [
  { id: 'a', name: '北區石虎', org: '甲單位' },
  { id: 'b', name: '港都飛鷹', org: '甲單位' },
  { id: 'c', name: '山城白鷺', org: '乙單位' },
  { id: 'd', name: '海線黑熊', org: null },
  { id: 'e', name: '中城藍鵲', org: null },
  { id: 'f', name: '東岸山羌', org: null },
  { id: 'g', name: '南境水鹿', org: null },
] as const;

const groupsSnapshot: DrawSnapshot = {
  version: 1,
  kind: 'groups',
  method: 'random',
  sameUnit: 'allow',
  groupCount: 2,
  inputTeamIds: ['a', 'b', 'c', 'd'],
  groups: [['a', 'b'], ['c', 'd']],
};

const bracketSnapshot: DrawSnapshot = {
  version: 1,
  kind: 'bracket',
  inputTeamIds: ['a', 'b', 'c', 'd', 'e'],
  order: ['a', 'b', 'c', 'd', 'e'],
};

const groupDoubleElimSnapshot: DrawSnapshot = {
  version: 1,
  kind: 'group_double_elim',
  method: 'seed',
  sameUnit: 'allow',
  groupCount: 2,
  inputTeamIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
  groups: [['a', 'b', 'c', 'd', 'e'], ['f', 'g']],
  bracketOrders: [['a', 'b', 'c', 'd', 'e'], ['f', 'g']],
};

const stages: StageRecord[] = [
  {
    id: 'earlier',
    divisionId: 'division',
    stageOrder: 1,
    name: '預賽',
    format: 'round_robin',
    config: { ...defaultStageConfig('round_robin'), groupCount: 2 },
    status: 'active',
  },
  {
    id: 'current',
    divisionId: 'division',
    stageOrder: 2,
    name: '決賽',
    format: 'group_double_elim',
    config: { ...defaultStageConfig('group_double_elim'), groupCount: 2 },
    status: 'active',
  },
];

function boardMarkup(snapshot: DrawSnapshot, selectedTeamId?: string): string {
  return renderToStaticMarkup(createElement(StageAdjustBoard, {
    snapshot,
    teams,
    stages: [],
    stageId: 'current',
    selectedTeamId,
  }));
}

describe('stage adjustment UI model', () => {
  it('formats same-unit group and first-round warnings with the stage group letters', () => {
    const messages = stageAdjustmentWarningMessages(
      groupsSnapshot,
      teams.slice(0, 4),
      stages,
      'current',
    );

    expect(messages).toEqual([
      '北區石虎、港都飛鷹 同屬甲單位，同在 C 組。',
    ]);

    const firstRoundMessages = stageAdjustmentWarningMessages(
      {
        ...bracketSnapshot,
        inputTeamIds: ['a', 'b', 'c', 'd'],
        order: ['a', 'b', 'c', 'd'],
      },
      teams.slice(0, 4).map((team) => team.id === 'd' ? { ...team, org: '甲單位' } : team),
      [],
      'current',
    );
    expect(firstRoundMessages).toContain(
      '北區石虎、海線黑熊 同屬甲單位，在場次 1 第一輪碰頭。',
    );
  });

  it('renders group snapshots as named group rosters', () => {
    const sections = stageAdjustmentSections(groupsSnapshot, teams, [], 'current');
    const html = boardMarkup(groupsSnapshot);

    expect(sections.map((section) => section.kind)).toEqual(['group', 'group']);
    expect(html).toContain('A 組名單');
    expect(html).toContain('B 組名單');
    expect(html).toContain('北區石虎');
    expect(html).toContain('可交換');
    expect(html).not.toContain('首輪對戰');
  });

  it('marks all other team positions as exchange targets while one is selected', () => {
    const html = boardMarkup(groupsSnapshot, 'a');

    expect(html).toContain('北區石虎；可交換位置，已選取');
    expect(html).toContain('交換目標');
  });

  it('renders bracket first-round games in seed order and labels bye holders', () => {
    const html = boardMarkup(bracketSnapshot);
    const sections = stageAdjustmentSections(bracketSnapshot, teams, [], 'current');

    expect(sections).toHaveLength(1);
    expect(html).toContain('首輪第 1 場');
    expect(html).toContain('北區石虎');
    expect(html).toContain('輪空');
    expect(html).toContain('首輪第 2 場');
    expect(html).toContain('海線黑熊');
  });

  it('renders group double-elimination rosters and each group first round with byes', () => {
    const html = boardMarkup(groupDoubleElimSnapshot);
    const sectionKinds = stageAdjustmentSections(groupDoubleElimSnapshot, teams, [], 'current')
      .map((section) => section.kind);

    expect(sectionKinds).toEqual(['bracket', 'bracket']);
    expect(html).toContain('A 組 · 勝部第一輪對戰');
    expect(html).toContain('B 組 · 勝部第一輪對戰');
    expect(html).toContain('北區石虎');
    expect(html).toContain('輪空');
  });

  it('selects, cancels, swaps and undoes through pure model helpers', () => {
    const selected = applyStageAdjustSelection(groupsSnapshot, null, 'a');
    expect(selected).toMatchObject({ selectedTeamId: 'a', result: 'selected' });

    const cancelled = applyStageAdjustSelection(groupsSnapshot, 'a', 'a');
    expect(cancelled).toMatchObject({ selectedTeamId: null, result: 'cancelled' });

    const swapped = applyStageAdjustSelection(groupsSnapshot, 'a', 'c');
    expect(swapped.result).toBe('swapped');
    expect(swapped.snapshot.kind).toBe('groups');
    if (swapped.snapshot.kind !== 'groups') throw new Error('expected a groups snapshot');
    expect(swapped.snapshot.groups).toEqual([['c', 'b'], ['a', 'd']]);
    expect(hasStageAdjustChanges(swapped.snapshot, groupsSnapshot)).toBe(true);

    const undone = undoStageAdjust(swapped.snapshot, [groupsSnapshot]);
    expect(undone.snapshot).toEqual(groupsSnapshot);
    expect(undone.history).toEqual([]);
    expect(hasStageAdjustChanges(undone.snapshot, groupsSnapshot)).toBe(false);
  });

  it('does not render an adjustment trigger after publication', () => {
    const publishedMarkup = renderToStaticMarkup(createElement(StageAdjustTrigger, {
      published: true,
      onOpen: vi.fn(),
    }));
    const unpublishedMarkup = renderToStaticMarkup(createElement(StageAdjustTrigger, {
      published: false,
      onOpen: vi.fn(),
    }));

    expect(publishedMarkup).toBe('');
    expect(unpublishedMarkup).toContain('調整分組與對戰');
  });

  it('uses triggerLabel on StageAdjustDialog when provided while keeping default behavior without it', () => {
    const stages: StageRecord[] = [
      { id: 's1', divisionId: 'd1', stageOrder: 1, name: '預賽', format: 'round_robin', status: 'active', config: defaultStageConfig('round_robin') },
    ];
    const data = {
      stageId: 's1',
      stageOrder: 1,
      drawVersion: 1,
      format: 'round_robin' as const,
      snapshot: groupsSnapshot,
      teams: teams.slice(0, 4).map(({ id, name, org }) => ({ id, name, org })),
    };

    const defaultMarkup = renderToStaticMarkup(createElement(StageAdjustDialog, {
      tournamentId: 't1',
      divisionId: 'd1',
      stageName: '預賽',
      data,
      stages,
      published: false,
    }));
    const customMarkup = renderToStaticMarkup(createElement(StageAdjustDialog, {
      tournamentId: 't1',
      divisionId: 'd1',
      stageName: '預賽',
      data,
      stages,
      published: false,
      triggerLabel: '手動調整',
    }));

    expect(defaultMarkup).toContain('調整分組與對戰');
    expect(customMarkup).toContain('手動調整');
    expect(customMarkup).not.toContain('調整分組與對戰');
  });

  it('shows the required schedule-rebuild success message', () => {
    expect(adjustmentSuccessMessage(6)).toBe('已套用手動調整，並重新排定 6 場。');
  });

  it.each(['warning', 'blocked'] as const)('renders the schedule preview as %s', async (kind) => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const runtime = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = runtime.IS_REACT_ACT_ENVIRONMENT;
    runtime.IS_REACT_ACT_ENVIRONMENT = true;
    const message = '場次 2（公開組）與場次 1（樂活組）在場地 1 的佔用時間重疊。';
    vi.mocked(adjustStageAndSchedule).mockResolvedValueOnce(kind === 'blocked'
      ? { error: message, savedAt: null, matchCount: 0, scheduleBlocked: true }
      : {
          error: null, savedAt: null, matchCount: 0, status: 'needs_confirmation', revision: 7, warningKey: 'warning',
          warnings: [{ kind: 'court_buffer', refs: ['a', 'b'], message: '兩場的場地緩衝不足' }],
        });
    const click = async (button: Element) => act(() => (button as HTMLButtonElement).click());
    const button = (text: string) => [...document.querySelectorAll('button')].find((entry) => entry.textContent === text)!;
    try {
      await act(() => root.render(createElement(StageAdjustDialog, {
        tournamentId: 't1', divisionId: 'd1', stageName: '預賽', published: false, stages,
        data: {
          stageId: 'earlier', stageOrder: 1, drawVersion: 1, format: 'round_robin',
          snapshot: groupsSnapshot, teams: teams.slice(0, 4), scheduleConfirmation: { revision: 7, lockedMatches: [] },
        },
      })));
      await click(button('調整分組與對戰'));
      await click(document.querySelector('button[aria-label^="北區石虎；"]')!);
      await click(document.querySelector('button[aria-label^="山城白鷺；"]')!);
      await click(button('確認並重新排定…'));
      await click(button('確認並重新排定'));

      const dialog = document.querySelector('[role="dialog"]')!;
      expect(dialog.textContent).toContain('目前的調整提醒');
      expect(button('確認並重新排定').disabled).toBe(true);
      if (kind === 'blocked') {
        expect(dialog.textContent).toContain('操作未完成');
        expect(dialog.textContent).toContain(message);
        expect(dialog.querySelector('input[type="checkbox"]')).toBeNull();
      } else {
        expect(dialog.textContent).toContain('這樣排會有衝突');
        await click(dialog.querySelector('input[type="checkbox"]')!);
        expect(button('確認並重新排定').disabled).toBe(false);
      }
    } finally {
      await act(() => root.unmount());
      host.remove();
      runtime.IS_REACT_ACT_ENVIRONMENT = previous;
    }
  });
});
