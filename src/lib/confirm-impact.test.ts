import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { withLockedMatchImpact } from '@/lib/stages/schedule-edit-model';
import {
  buildAfterScheduleRedrawConfirm,
  buildApplyStagePlanConfirm,
  buildClearDrawConfirm,
  buildDeleteDivisionConfirm,
  buildDeleteStageConfirm,
  buildDivisionAllocationConfirm,
  buildRegenerateImpactLines,
  buildReorderDivisionConfirm,
  buildSetupRedrawConfirm,
  buildStageStructureConfirm,
  shouldConfirmDivisionAllocation,
} from '@/lib/confirm-impact';

describe('locked matches in destructive confirmations', () => {
  const builders = {
    'delete division': (count?: number) => buildDeleteDivisionConfirm({ divisionName: 'U13', lockedMatchCount: count }),
    'clear schedule on division allocation': (count?: number) => buildDivisionAllocationConfirm({
      divisionName: '公開組', clearableMatchCount: 10, daysChanged: true, lockedMatchCount: count,
    }),
    'change stage structure': (count?: number) => buildStageStructureConfirm({
      stageOrder: 1, stageName: '預賽', affectedStages: '預賽、決賽', unaffectedStages: '',
      clearMatchCount: 10, blockedCount: 0, lockedMatchCount: count,
    }),
    'apply a stage plan': (count?: number) => buildApplyStagePlanConfirm({
      initialStages: [{ name: '預賽', existingStageId: 's1' }], nextStages: [], stageMatchCounts: { s1: 10 },
      clearsDraw: true, lockedMatchCount: count,
    }),
    'delete a stage': (count?: number) => buildDeleteStageConfirm({ stageName: '決賽', scoredMatchCount: 0, lockedMatchCount: count }),
    'redraw after generation': (count?: number) => buildAfterScheduleRedrawConfirm({
      stageName: '預賽', affectedLabels: ['預賽', '決賽'], affectedMatchCount: 10, blockedMatchCount: 0,
      nextVersionLabel: '第 2 次抽籤', lockedMatchCount: count,
    }),
    'clear schedule on reorder': (count?: number) => buildReorderDivisionConfirm({
      divisionName: '公開組', direction: 'up', matchCount: 10, lockedMatchCount: count,
    }),
  };
  it.each(Object.entries(builders))('adds exactly one impact for %s', (_, build) => {
    const baseline = build();
    expect(build(0)).toEqual(baseline);
    const actual = build(3);
    expect(actual.impacts.filter(line => line === '已鎖定 3 場')).toHaveLength(1);
    expect({ ...actual, impacts: actual.impacts.filter(line => line !== '已鎖定 3 場') }).toEqual(baseline);
  });

  it('appends the count to the client-rendered needs_confirmation impacts', () => {
    const impacts = ['會清除目前的賽程'];
    expect(withLockedMatchImpact(impacts)).toEqual(impacts);
    expect(withLockedMatchImpact(impacts, 0)).toEqual(impacts);
    expect(withLockedMatchImpact(impacts, 3)).toEqual([...impacts, '已鎖定 3 場']);
  });
});

describe('confirm-impact pure helpers', () => {
  it('only triggers allocation confirmation when an existing unlocked division clears matches', () => {
    expect(shouldConfirmDivisionAllocation({
      isNew: false, changedAllocation: true, structureLocked: false, clearableMatchCount: 55,
    })).toBe(true);
    expect(shouldConfirmDivisionAllocation({
      isNew: false, changedAllocation: true, structureLocked: false, clearableMatchCount: 0,
    })).toBe(false);
    expect(shouldConfirmDivisionAllocation({
      isNew: true, changedAllocation: true, structureLocked: false, clearableMatchCount: 10,
    })).toBe(false);
    expect(shouldConfirmDivisionAllocation({
      isNew: false, changedAllocation: false, structureLocked: false, clearableMatchCount: 10,
    })).toBe(false);
    expect(shouldConfirmDivisionAllocation({
      isNew: false, changedAllocation: true, structureLocked: true, clearableMatchCount: 10,
    })).toBe(false);
  });

  it('builds division allocation impact summary', () => {
    const spec = buildDivisionAllocationConfirm({
      divisionName: '全齡組',
      clearableMatchCount: 55,
      daysChanged: true,
    });
    expect(spec.level).toBe(1);
    expect(spec.title).toBe('修改全齡組的比賽日');
    expect(spec.impacts).toEqual([
      '55 場全齡組的賽程會清除',
      '修改後回「賽程」重新產生，或用「補進空檔」只排這一組。',
    ]);
    expect(spec.confirmLabel).toBe('清除並修改');
  });

  it('builds delete division impact summary with team, stage, match counts and 無法復原', () => {
    const spec = buildDeleteDivisionConfirm({
      divisionName: 'U13',
      teamCount: 12,
      stageCount: 1,
      unstartedMatchCount: 19,
    });
    expect(spec.level).toBe(4);
    expect(spec.title).toBe('刪除組別');
    expect(spec.body).toBe('確定要刪除「U13」嗎？完整名稱必須逐字相同，包含前後空白。');
    expect(spec.impacts).toEqual([
      '12 隊隊伍會刪除',
      '1 個賽制階段會刪除',
      '19 場賽程會刪除',
      '如果有進行中的比賽或已公布結果，就無法刪除',
      '無法復原',
    ]);
    expect(spec.danger).toBe(true);
  });

  it('builds stage structure and stage delete impact summaries', () => {
    const structureSpec = buildStageStructureConfirm({
      divisionName: '公開組',
      stageOrder: 1,
      stageName: '預賽',
      affectedStages: '階段 1「預賽」、階段 2「決賽」',
      clearMatchCount: 55,
      unaffectedStages: '其他組別',
      blockedCount: 0,
    });
    expect(structureSpec.level).toBe(2);
    expect(structureSpec.title).toBe('修改公開組階段 1 的賽制');
    expect(structureSpec.impacts[1]).toBe('55 場未開始的賽程會清除');
    expect(structureSpec.impacts[3]).toBe('修改後需要重新產生賽程。');
    expect(structureSpec.impacts.join('')).not.toContain('已有比分的場次會保留');
    expect(structureSpec.checkLabel).toBe('我了解會清除上述 55 場，修改後要到「產生賽程」重新產生');

    const deleteStageSpec = buildDeleteStageConfirm({
      stageName: '決賽',
      scoredMatchCount: 2,
      drawClearRequired: true,
    });
    expect(deleteStageSpec.confirmLabel).toBe('清除抽籤並刪除');
    expect(deleteStageSpec.impacts).toContain('目前的抽籤結果會一併清除');
    expect(deleteStageSpec.impacts.at(-1)).toContain('無法復原');
  });

  it('builds setup redraw, clear draw, and after-schedule redraw summaries', () => {
    const setupRedraw = buildSetupRedrawConfirm({
      stageName: '預賽',
      currentVersionLabel: '第 1 次抽籤',
      stale: false,
      staleMessage: '名單已變動',
    });
    expect(setupRedraw.level).toBe(1);
    expect(setupRedraw.impacts).toContain('會取代目前的抽籤（第 1 次抽籤）');

    const clearDraw = buildClearDrawConfirm({ stageName: '預賽' });
    expect(clearDraw.title).toBe('取消「預賽」的抽籤');
    expect(clearDraw.confirmLabel).toBe('取消抽籤');

    const afterRedraw = buildAfterScheduleRedrawConfirm({
      stageName: '預賽',
      affectedLabels: ['階段 1「預賽」12 場'],
      affectedMatchCount: 12,
      blockedMatchCount: 0,
      nextVersionLabel: '第 2 次抽籤',
    });
    expect(afterRedraw.level).toBe(3);
    expect(afterRedraw.checkLabel).toBe('我了解這 12 場賽程會清除，並產生新的第 2 次抽籤');
  });

  it('switches regeneration confirm between level 1 and level 2 (CF2) based on adjustedMatchCount', () => {
    const level1 = buildRegenerateImpactLines({
      baseImpacts: ['場次號重新計算'],
      adjustedMatchCount: 0,
      lockedMatchCount: 3,
    });
    expect(level1.level).toBe(1);
    expect(level1.checkLabel).toBeUndefined();
    expect(level1.impacts).toEqual(['3 場已鎖定，不動', '場次號重新計算']);

    const level2 = buildRegenerateImpactLines({
      baseImpacts: ['公開組的場次號會重新編'],
      adjustedMatchCount: 2,
      lockedMatchCount: 8,
    });
    expect(level2.level).toBe(2);
    expect(level2.checkLabel).toBe('我了解 2 場已調整的會被蓋掉');
    expect(level2.impacts).toEqual([
      '2 場已調整、沒鎖定，會被蓋掉',
      '8 場已鎖定，不動',
      '公開組的場次號會重新編',
    ]);
  });

  it('builds apply stage plan confirmation impacts from replaced stages, matches, and draws', () => {
    const replacing = buildApplyStagePlanConfirm({
      initialStages: [
        { existingStageId: 's1', name: '預賽' },
        { existingStageId: 's2', name: '決賽' },
      ],
      nextStages: [{ existingStageId: 's1', name: '預賽' }],
      stageMatchCounts: { s1: 12, s2: 4 },
      clearsDraw: true,
      clearedDrawStageNames: ['預賽'],
    });
    expect(replacing.level).toBe(2);
    expect(replacing.title).toBe('套用階段規劃');
    expect(replacing.body).toBe('即將套用 1 個階段。');
    expect(replacing.impacts).toEqual([
      '會取代目前的 2 個階段（刪除「決賽」），尚未儲存的修改會一併儲存',
      '目前的 16 場賽程會清除',
      '會清除目前的抽籤（預賽）',
    ]);

    const initialCreate = buildApplyStagePlanConfirm({
      initialStages: [],
      nextStages: [{ existingStageId: null, name: '單敗淘汰' }],
      clearsDraw: false,
    });
    expect(initialCreate.impacts).toEqual([
      '會新增 1 個階段，尚未儲存的修改會一併儲存',
      '只儲存階段設定，不會產生賽程',
    ]);
  });

  it('matches 494 / D38 / D11 / D30 / D71 CSS values and restores StageRedrawDialog summaryGrid', () => {
    const confirmCss = readFileSync(
      new URL('../components/ConfirmDialog.module.css', import.meta.url),
      'utf8',
    );
    const redrawCss = readFileSync(
      new URL('../app/(app)/t/[id]/stages/StageRedrawDialog.module.css', import.meta.url),
      'utf8',
    );
    const colorsCss = readFileSync(
      new URL('../ds/tokens/colors.css', import.meta.url),
      'utf8',
    );

    expect(confirmCss).toContain('box-shadow: var(--shadow-surface-lg);');
    expect(confirmCss).not.toContain('--shadow-light-md');
    expect(confirmCss).toContain('.sheetDialog > div:first-child h3');
    expect(confirmCss).toContain('line-height: 1.5 !important;');
    expect(confirmCss).toContain('var(--fw-semibold) var(--fs-lg)/1.5 var(--font-sans)');
    expect(confirmCss).toContain('--surface-inset: var(--surface-well);');
    expect(confirmCss).toContain('var(--fw-regular) var(--fs-xs)/normal var(--font-sans)');
    expect(colorsCss).toContain('--surface-well:');

    expect(redrawCss).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));');
    expect(redrawCss).toContain('gap: var(--space-5);');
  });

  it('builds reorder division confirmation impacts for GeneratePanel', () => {
    const withMatches = buildReorderDivisionConfirm({
      divisionName: '公開組',
      direction: 'up',
      matchCount: 55,
    });
    expect(withMatches.level).toBe(1);
    expect(withMatches.title).toBe('上移「公開組」');
    expect(withMatches.impacts[0]).toBe('全部 55 場尚未開始的賽程都會清除');
    expect(withMatches.confirmLabel).toBe('清除並調整');

    const withoutCount = buildReorderDivisionConfirm({
      divisionName: '女子組',
      direction: 'down',
    });
    expect(withoutCount.title).toBe('下移「女子組」');
    expect(withoutCount.impacts[0]).toBe('全部尚未開始的賽程都會清除');
  });
});
