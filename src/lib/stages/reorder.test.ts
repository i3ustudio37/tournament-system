import { describe, expect, it } from 'vitest';

import {
  moveLeavesGroupDoubleElimLast,
  REORDER_PARKING_ORDER,
  renumberAfterDelete,
  reorderSteps,
} from './reorder';
import type { StageRecord } from './types';

function stage(id: string, divisionId: string, stageOrder: number): StageRecord {
  return {
    id,
    divisionId,
    stageOrder,
    name: `第 ${stageOrder} 階段`,
    format: 'round_robin',
    config: {
      format: 'round_robin',
      pointsToWin: 13,
      groupCount: 1,
      advanceCount: null,
      time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    },
    status: 'draft',
  };
}

/**
 * 兩個組別，各自有自己的第 1、2、3 階段。
 *
 * `0003_divisions.sql` 把 `unique (tournament_id, stage_order)` 收窄成
 * `unique (division_id, stage_order)` 之後，這種資料是完全合法的——而且是這裡每
 * 一條測試的重點：拿整場賽事的清單去算順序，算出來的東西會動到另一個組別。
 */
const STAGES: StageRecord[] = [
  stage('a1', 'div-a', 1),
  stage('a2', 'div-a', 2),
  stage('a3', 'div-a', 3),
  stage('b1', 'div-b', 1),
  stage('b2', 'div-b', 2),
  stage('b3', 'div-b', 3),
];

describe('renumberAfterDelete', () => {
  it('closes the gap inside the deleted stage’s division only', () => {
    // 刪掉 A 組的第 1 階段：A 組的 2、3 往前補成 1、2，B 組一動也不動。
    expect(renumberAfterDelete(STAGES, 'a1')).toEqual([
      { id: 'a2', order: 1 },
      { id: 'a3', order: 2 },
    ]);
  });

  it('writes nothing for the stages whose number is already right', () => {
    // 刪掉最後一個，前面的號碼全部不變——一次沒有意義的來回也不發。
    expect(renumberAfterDelete(STAGES, 'a3')).toEqual([]);
  });

  it('renumbers in ascending order, which is the only order the key allows', () => {
    const steps = renumberAfterDelete(STAGES, 'a1');

    // 每一列都搬進前一列剛剛空出來的號碼。倒過來做，第一步就會撞上
    // `unique (division_id, stage_order)`。
    expect(steps.map((step) => step.order)).toEqual([1, 2]);
  });

  it('does nothing when the stage is not in the list', () => {
    // 手上的清單和資料庫已經不同步；此時猜它屬於哪個組別，等於在一個不確定的範
    // 圍裡重編號。
    expect(renumberAfterDelete(STAGES, 'nope')).toEqual([]);
  });
});

describe('reorderSteps', () => {
  it('swaps with the neighbour in the same division, parking one first', () => {
    expect(reorderSteps(STAGES, 'a2', 'up')).toEqual([
      { id: 'a2', order: REORDER_PARKING_ORDER },
      { id: 'a1', order: 2 },
      { id: 'a2', order: 1 },
    ]);
  });

  it('moves down the same way', () => {
    expect(reorderSteps(STAGES, 'a2', 'down')).toEqual([
      { id: 'a2', order: REORDER_PARKING_ORDER },
      { id: 'a3', order: 2 },
      { id: 'a2', order: 3 },
    ]);
  });

  it('never picks a neighbour from another division', () => {
    // B 組的第 1 階段往上：B 組裡它已經是第一個，所以不能動。用整場賽事的清單找
    // 鄰居，這裡會挑到 A 組的第 3 階段，然後把兩個組別的順序一起弄壞。
    expect(reorderSteps(STAGES, 'b1', 'up')).toBeNull();
  });

  it('refuses to move the last stage of a division down', () => {
    expect(reorderSteps(STAGES, 'b3', 'down')).toBeNull();
  });

  it('parks above every real order, because the column refuses a negative one', () => {
    // `check (stage_order > 0)` 排除了慣用的負數暫存位。
    expect(REORDER_PARKING_ORDER).toBeGreaterThan(0);
    expect(REORDER_PARKING_ORDER).toBeGreaterThan(
      Math.max(...STAGES.map((entry) => entry.stageOrder)),
    );
  });

  it('returns null for a stage that is not in the list', () => {
    expect(reorderSteps(STAGES, 'nope', 'up')).toBeNull();
  });

  it('works on a division whose numbering starts above 1', () => {
    // 重編號還沒跑完、或是別的地方留下的洞：換位靠的是相鄰的兩個號碼，不是
    // 「第幾個」，所以照樣成立。
    const holey = [stage('x', 'div-c', 4), stage('y', 'div-c', 9)];

    expect(reorderSteps(holey, 'y', 'up')).toEqual([
      { id: 'y', order: REORDER_PARKING_ORDER },
      { id: 'x', order: 9 },
      { id: 'y', order: 4 },
    ]);
  });
});

describe('moveLeavesGroupDoubleElimLast', () => {
  const gde = (id: string, divisionId: string, stageOrder: number): StageRecord => ({
    ...stage(id, divisionId, stageOrder),
    format: 'group_double_elim',
  });
  // 第 1 循環、第 2 分組雙敗、第 3 單敗；另一個組別不受影響。
  const PLAN: StageRecord[] = [
    stage('a1', 'div-a', 1),
    gde('a2', 'div-a', 2),
    stage('a3', 'div-a', 3),
    stage('b1', 'div-b', 1),
    stage('b2', 'div-b', 2),
  ];

  it('flags moving the group double elimination stage down to the end', () => {
    expect(moveLeavesGroupDoubleElimLast(PLAN, 'a2', 'down')).toBe(true);
  });

  it('flags moving the final stage up past the group double elimination stage', () => {
    expect(moveLeavesGroupDoubleElimLast(PLAN, 'a3', 'up')).toBe(true);
  });

  it('allows moves that keep another stage last', () => {
    expect(moveLeavesGroupDoubleElimLast(PLAN, 'a2', 'up')).toBe(false);
    expect(moveLeavesGroupDoubleElimLast(PLAN, 'a1', 'down')).toBe(false);
  });

  it('only looks at the moving stage’s own division', () => {
    const withOtherGde = [...PLAN, gde('b3', 'div-b', 3)];
    expect(moveLeavesGroupDoubleElimLast(withOtherGde, 'a1', 'down')).toBe(false);
  });

  it('does nothing for an impossible move', () => {
    expect(moveLeavesGroupDoubleElimLast(PLAN, 'a3', 'down')).toBe(false);
  });
});
