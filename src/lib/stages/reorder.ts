/**
 * 階段順序 — 刪除後的重編號，以及上下移動的換位。
 *
 * 這兩件事都在繞同一個限制：`stages` 上有 `unique (division_id, stage_order)`，
 * 而它是**逐條敘述**檢查的，不是等交易結束才檢查。所以「把第 2 和第 3 對調」不
 * 能寫成兩個 UPDATE，中間必然有一瞬間兩列都叫第 2；刪掉第 2 之後的補位也不能任
 * 意順序，只能由小到大，讓每一個階段搬進前一個剛剛空出來的位置。
 *
 * `0003_divisions.sql` 把這個唯一鍵從 `(tournament_id, stage_order)` 收窄成
 * `(division_id, stage_order)`。收窄之後這兩套動作**仍然可以動**，但如果拿整場
 * 賽事的階段清單去算，算出來的東西會是錯的：兩個組別各有自己的第 1、2、3 階段，
 * 把它們排在一起重編號，會把別的組別的階段一路改成 4、5、6。所以分組是這裡的
 * 第一步，不是防禦性的額外過濾。
 *
 * 純函式，沒有 Supabase，所以 `./reorder.test.ts` 直接驗它們。
 */

import type { StageRecord } from './types';

/**
 * 換位時暫時停放的位置。
 *
 * `unique (division_id, stage_order)` 讓直接對調不可能成立，所以其中一列要先躲
 * 到一個沒人用的號碼；`check (stage_order > 0)` 又排除了慣用的負數，只好往上找
 * 一個大到不會撞的數字。
 */
export const REORDER_PARKING_ORDER = 100000;

/** 一次 `stages.stage_order` 的寫入。 */
export interface OrderStep {
  id: string;
  order: number;
}

/**
 * 刪掉一個階段之後，同組別剩下的階段該補到第幾。
 *
 * 只回傳真的需要動的那幾列——號碼已經對了的階段寫回同一個值，是一次沒有意義的
 * 來回。順序是由小到大，這是必要的：每一列都搬進前一列剛剛空出來的號碼，換成任
 * 何其他順序都會撞上唯一鍵。
 *
 * 找不到被刪的那個階段就回傳空陣列。這代表呼叫端手上的清單和資料庫已經不同步，
 * 而此時猜它屬於哪個組別，等於在一個不確定的範圍裡重編號。
 */
export function renumberAfterDelete(
  existing: readonly StageRecord[],
  stageId: string,
): OrderStep[] {
  const removed = existing.find((stage) => stage.id === stageId);

  if (removed === undefined) return [];

  return existing
    .filter((stage) => stage.divisionId === removed.divisionId && stage.id !== stageId)
    .sort((x, y) => x.stageOrder - y.stageOrder)
    .flatMap((stage, index) =>
      stage.stageOrder === index + 1 ? [] : [{ id: stage.id, order: index + 1 }],
    );
}

/**
 * 把一個階段和同組別的鄰居對調，寫成三次寫入。
 *
 * 三次而不是兩次：先把要移動的那一個停到 `REORDER_PARKING_ORDER`，讓鄰居可以搬
 * 進它的號碼，最後它再搬進鄰居原本的號碼。
 *
 * 「鄰居」是**同組別裡**的前一個或後一個。用整場賽事的清單找鄰居，會在多組別的
 * 賽事裡挑到另一個組別的階段，然後把兩個組別的順序一起弄壞。
 *
 * 已經在最前面或最後面時回傳 `null`，由呼叫端說那句話——這裡不知道要用什麼語氣。
 */
export function reorderSteps(
  existing: readonly StageRecord[],
  stageId: string,
  direction: 'up' | 'down',
): OrderStep[] | null {
  const moving = existing.find((stage) => stage.id === stageId);

  if (moving === undefined) return null;

  const ordered = existing
    .filter((stage) => stage.divisionId === moving.divisionId)
    .sort((x, y) => x.stageOrder - y.stageOrder);

  const index = ordered.findIndex((stage) => stage.id === stageId);
  const neighbourIndex = direction === 'up' ? index - 1 : index + 1;

  if (neighbourIndex < 0 || neighbourIndex >= ordered.length) return null;

  const neighbour = ordered[neighbourIndex];

  return [
    { id: moving.id, order: REORDER_PARKING_ORDER },
    { id: neighbour.id, order: moving.stageOrder },
    { id: moving.id, order: neighbour.stageOrder },
  ];
}

/** 分組雙敗淘汰不產生總冠軍，所以它不能是組別的最後一個階段（S9c 追加契約第 8 點）。 */
export const GROUP_DOUBLE_ELIM_LAST_STAGE_ERROR =
  '分組雙敗淘汰不能是最後一個階段，請在後面加上決賽階段。';

/**
 * 依 `reorderSteps` 的換位結果推算移動後的順序，回答「移動之後，這個組別的最後一個
 * 階段是不是分組雙敗淘汰」。資料庫在寫賽程與計分時也會擋，這裡是讓主辦在移動當下
 * 就看到原因，而不是等到產生賽程才碰壁。
 */
export function moveLeavesGroupDoubleElimLast(
  existing: readonly StageRecord[],
  stageId: string,
  direction: 'up' | 'down',
): boolean {
  const steps = reorderSteps(existing, stageId, direction);
  const moving = existing.find((stage) => stage.id === stageId);
  if (steps === null || moving === undefined) return false;

  const finalOrder = new Map<string, number>();
  for (const step of steps) finalOrder.set(step.id, step.order);

  const last = existing
    .filter((stage) => stage.divisionId === moving.divisionId)
    .map((stage) => ({ stage, order: finalOrder.get(stage.id) ?? stage.stageOrder }))
    .sort((x, y) => x.order - y.order)
    .at(-1);
  return last?.stage.format === 'group_double_elim';
}
