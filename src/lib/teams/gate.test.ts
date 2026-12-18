import { describe, expect, it } from 'vitest';

import {
  capExceededError,
  eventCapExceededError,
  importBlockReason,
  overwriteBlockedError,
  type DivisionImportTarget,
} from './gate';
import { MAX_EVENT_TEAMS, MAX_TEAMS } from './types';

/** 一個這次匯入會寫到的組別。沒指定的欄位都是「乾淨的空組別」。 */
function division(over: Partial<DivisionImportTarget> = {}): DivisionImportTarget {
  return {
    name: '男子雙人',
    stageCount: 0,
    existingCount: 0,
    incomingCount: 10,
    ...over,
  };
}

function context(over: Partial<Parameters<typeof importBlockReason>[0]> = {}) {
  return {
    mode: 'append' as const,
    divisions: [division()],
    eventExistingCount: 0,
    ...over,
  };
}

describe('importBlockReason — overwrite against a schedule', () => {
  it('refuses an overwrite when the division it would replace has a stage', () => {
    // The reason this rule exists: `matches.team_a_id` references `teams` with
    // `on delete set null`, so an overwrite would succeed and silently empty
    // every slot in the drawn schedule.
    const reason = importBlockReason(
      context({ mode: 'overwrite', divisions: [division({ stageCount: 1 })] }),
    );

    expect(reason).toBe(overwriteBlockedError(['男子雙人']));
  });

  it('refuses regardless of how many stages that division has', () => {
    expect(
      importBlockReason(
        context({ mode: 'overwrite', divisions: [division({ stageCount: 3 })] }),
      ),
    ).toBe(overwriteBlockedError(['男子雙人']));
  });

  it('allows an overwrite when the division has no stage yet', () => {
    expect(
      importBlockReason(
        context({ mode: 'overwrite', divisions: [division({ stageCount: 0 })] }),
      ),
    ).toBeNull();
  });

  /**
   * 這條是這次改動的重點，也是原本錯得最安靜的地方。
   *
   * 男子雙人早上排好賽程了，下午要匯入女子三人的名單。原本的 `stageCount > 0` 是
   * 賽事層級的，所以一個從頭到尾空的組別會被一個和它毫無關係的組別擋下來——而那是
   * 多組別賽事每天都在做的事。
   *
   * 之所以可以放行，是因為覆寫只刪 `divisions` 裡的那幾組（見 `ImportMode`）：男
   * 子雙人一列都不會少，它的賽程裡自然也不會多出任何一個空格。
   */
  it('does not block an empty B division because a different A division has stages', () => {
    const reason = importBlockReason(
      context({
        mode: 'overwrite',
        // 檔案只提到女子三人，所以只有女子三人會被清空。
        divisions: [division({ name: '女子三人', stageCount: 0, existingCount: 0 })],
        // 男子雙人的 3 隊還在賽事裡，而且它有賽程——但這次匯入碰不到它。
        eventExistingCount: 3,
      }),
    );

    expect(reason).toBeNull();
  });

  it('names every mentioned division that is blocked, not only the first', () => {
    const reason = importBlockReason(
      context({
        mode: 'overwrite',
        divisions: [
          division({ name: '男子雙人', stageCount: 2 }),
          division({ name: '女子三人', stageCount: 0 }),
          division({ name: '青少年組', stageCount: 1 }),
        ],
      }),
    );

    expect(reason).toBe(overwriteBlockedError(['男子雙人', '青少年組']));
    // 沒有階段的那一組不該被指名——主辦方會跑去那一組找一個不存在的賽程刪。
    expect(reason).not.toContain('女子三人');
  });

  it('tells the director what to do instead of only that they cannot', () => {
    const reason = overwriteBlockedError(['男子雙人']);

    expect(reason).toContain('附加');
    expect(reason).toContain('刪除');
  });

  it('does not block an append when a stage exists', () => {
    // Appending adds teams; it deletes none, so no match slot can be emptied.
    expect(
      importBlockReason(context({ mode: 'append', divisions: [division({ stageCount: 2 })] })),
    ).toBeNull();
  });
});

describe('importBlockReason — the per-division cap', () => {
  it('allows an append that lands exactly on the cap', () => {
    expect(
      importBlockReason(
        context({
          divisions: [division({ existingCount: MAX_TEAMS - 10, incomingCount: 10 })],
          eventExistingCount: MAX_TEAMS - 10,
        }),
      ),
    ).toBeNull();
  });

  it('refuses an append that goes one past the cap', () => {
    const reason = importBlockReason(
      context({
        divisions: [division({ existingCount: MAX_TEAMS - 10, incomingCount: 11 })],
        eventExistingCount: MAX_TEAMS - 10,
      }),
    );

    expect(reason).toBe(capExceededError('男子雙人', MAX_TEAMS - 10, 11));
    expect(reason).toContain(String(MAX_TEAMS));
  });

  it('counts the existing roster, which the file itself cannot see', () => {
    // 180 + 40 is under the cap in the file and over it in the database.
    expect(
      importBlockReason(
        context({
          divisions: [division({ existingCount: 180, incomingCount: 40 })],
          eventExistingCount: 180,
        }),
      ),
    ).not.toBeNull();

    expect(
      importBlockReason(
        context({ divisions: [division({ existingCount: 0, incomingCount: 40 })] }),
      ),
    ).toBeNull();
  });

  it('names the division as well as both numbers', () => {
    const reason = importBlockReason(
      context({
        divisions: [division({ name: '青少年組', existingCount: 180, incomingCount: 40 })],
        eventExistingCount: 180,
      }),
    );

    expect(reason).toContain('青少年組');
    expect(reason).toContain('180');
    expect(reason).toContain('40');
  });

  /**
   * 上限是**組別**的，所以兩組各 150 隊、共 300 隊完全合法。
   *
   * 這一條就是「per division, not per event」在閘門這一端的樣子：把兩組加起來拿去
   * 和 200 比，會擋掉一份資料庫完全接受的名單（`unique (division_id, name)`）。
   */
  it('caps each division separately, so two divisions may each approach the cap', () => {
    expect(
      importBlockReason(
        context({
          divisions: [
            division({ name: '男子雙人', existingCount: 0, incomingCount: 150 }),
            division({ name: '女子三人', existingCount: 0, incomingCount: 150 }),
          ],
          eventExistingCount: 0,
        }),
      ),
    ).toBeNull();
  });

  it('fires on the offending division even when the others are fine', () => {
    const reason = importBlockReason(
      context({
        divisions: [
          division({ name: '男子雙人', existingCount: 0, incomingCount: 10 }),
          division({ name: '女子三人', existingCount: MAX_TEAMS, incomingCount: 1 }),
        ],
        eventExistingCount: MAX_TEAMS,
      }),
    );

    expect(reason).toBe(capExceededError('女子三人', MAX_TEAMS, 1));
  });

  it('never applies the per-division cap to an overwrite, which replaces rather than adds', () => {
    // `validateRows` already refuses a file with more than MAX_TEAMS rows in one
    // division, and nothing in that division survives an overwrite, so the
    // roster afterwards is just the file.
    expect(
      importBlockReason(
        context({
          mode: 'overwrite',
          divisions: [division({ existingCount: MAX_TEAMS, incomingCount: MAX_TEAMS })],
          eventExistingCount: MAX_TEAMS,
        }),
      ),
    ).toBeNull();
  });

  it('allows an empty import rather than inventing a reason to stop it', () => {
    // An empty file is refused later, with a message about the file.
    expect(
      importBlockReason(context({ divisions: [division({ incomingCount: 0 })] })),
    ).toBeNull();
  });

  it('allows an import that mentions no division at all', () => {
    expect(importBlockReason(context({ divisions: [] }))).toBeNull();
  });
});

describe('importBlockReason — the event-wide cap', () => {
  it('allows an append that lands exactly on the event cap', () => {
    // 五個滿編組別：5 × 200 = 1000 = MAX_EVENT_TEAMS。每一組都剛好在
    // MAX_TEAMS 上而不是超過，所以擋下來的只可能是賽事上限，而它也剛好沒被超過。
    expect(MAX_EVENT_TEAMS).toBe(MAX_TEAMS * 5);

    expect(
      importBlockReason(
        context({
          divisions: Array.from({ length: 5 }, (_unused, index) =>
            division({ name: `第 ${index + 1} 組`, existingCount: 0, incomingCount: MAX_TEAMS }),
          ),
          eventExistingCount: 0,
        }),
      ),
    ).toBeNull();
  });

  it('refuses an append that goes one past the event cap', () => {
    // 五組滿編（1000）之後再加一隊 = 1001，超過 1000。每一個組別自己都在上限之
    // 內——第六組只有 1 隊——所以會擋下來的只有賽事上限這一條。
    const reason = importBlockReason(
      context({
        divisions: [
          ...Array.from({ length: 5 }, (_unused, index) =>
            division({ name: `第 ${index + 1} 組`, existingCount: 0, incomingCount: MAX_TEAMS }),
          ),
          division({ name: '第 6 組', existingCount: 0, incomingCount: 1 }),
        ],
        eventExistingCount: 0,
      }),
    );

    expect(reason).toBe(eventCapExceededError(0, MAX_EVENT_TEAMS + 1));
    expect(reason).toContain(String(MAX_EVENT_TEAMS));
  });

  it('counts divisions the file never mentions, because they survive the import', () => {
    // 賽事裡已經有 995 隊（分散在檔案沒提到的組別），檔案再帶 6 隊進來 = 1001。
    const reason = importBlockReason(
      context({
        divisions: [division({ name: '新組別', existingCount: 0, incomingCount: 6 })],
        eventExistingCount: 995,
      }),
    );

    expect(reason).toBe(eventCapExceededError(995, 6));
  });

  /**
   * 覆寫時，被覆蓋掉的隊伍不能算兩次。
   *
   * 手算：賽事現有 995 隊，其中男子雙人佔 200 隊。檔案只提到男子雙人，帶進 200
   * 隊。匯入後的總數 = (995 − 200) + 200 = 995，沒有超過 1000。若把
   * `eventExistingCount` 直接加上 incoming（995 + 200 = 1195）就會擋下一個完全合
   * 法的匯入。
   */
  it('does not double-count the teams an overwrite is about to delete', () => {
    expect(
      importBlockReason(
        context({
          mode: 'overwrite',
          divisions: [
            division({ name: '男子雙人', existingCount: 200, incomingCount: 200 }),
          ],
          eventExistingCount: 995,
        }),
      ),
    ).toBeNull();
  });

  it('still refuses an overwrite that grows the event past the cap', () => {
    // 手算：賽事 995 隊，男子雙人 200 隊被換成 206 隊。
    // (995 − 200) + 206 = 1001 > 1000。存活的 795 隊是訊息裡的第一個數字。
    const reason = importBlockReason(
      context({
        mode: 'overwrite',
        divisions: [division({ name: '男子雙人', existingCount: 200, incomingCount: 206 })],
        eventExistingCount: 995,
      }),
    );

    expect(reason).toBe(eventCapExceededError(795, 206));
  });
});
