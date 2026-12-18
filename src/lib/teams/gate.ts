/**
 * Team roster import — the rules that stop an otherwise valid file.
 *
 * `validateRows` decides whether the *file* is acceptable. These decide whether
 * the *tournament* can take it, which is a different question and one that file
 * cannot answer:
 *
 *   1. An overwrite is refused once a stage exists. `matches.team_a_id` and
 *      `matches.team_b_id` reference `teams` with `on delete set null`, so
 *      replacing the roster does not fail — it quietly empties every slot in an
 *      already-drawn schedule and leaves a bracket of blanks. Deleting the
 *      schedule first is a deliberate, visible act; a silent cascade is not.
 *
 *   2. An append is refused when it would push a roster past its cap.
 *      `validateRows` caps the file on its own but cannot see the teams already
 *      in the tournament: 180 existing plus 40 new is under the cap in the file
 *      and over it in the database.
 *
 * 組別是這個檔案裡唯一真正危險的改動，所以講清楚它錯在哪裡：
 *
 * 規則 1 原本問的是「這場**賽事**有沒有階段」。在多組別的賽事裡那個問句是錯的，
 * 而且錯得很安靜——男子雙人早上就排好賽程了，主辦方下午要匯入女子三人的名單，一
 * 個從頭到尾空的組別，卻被一個和它毫無關係的組別擋下來。而那正是多組別賽事每天都
 * 在做的事。
 *
 * 所以規則 1 現在問的是：**這個檔案要覆蓋掉的那幾個組別裡，有沒有哪一個已經有階
 * 段了。** 這條界線之所以是對的，是因為它和實際會被刪掉的東西完全一致：覆寫只刪
 * 檔案提到的組別（見 `ImportMode` 的說明），沒被提到的組別一列都不會少，它們的賽
 * 程自然也不會多出任何一個空格。
 *
 * 規則 2 同樣分成兩層：`MAX_TEAMS` 是**組別**的上限，所以要一個組別一個組別地
 * 算；`MAX_EVENT_TEAMS` 是賽事的上限，要把檔案沒提到的組別也算進去，因為它們還
 * 在。
 *
 * Pure and free of any Supabase import, so `./gate.test.ts` can exercise the
 * rules without a stage row, a roster, or a request.
 */

import { MAX_EVENT_TEAMS, MAX_TEAMS, type ImportMode } from './types';

/**
 * 一個**這次匯入會寫到的**組別。
 *
 * 「會寫到的」是重點：沒有出現在這個清單裡的組別，這次匯入碰都不會碰它，所以它有
 * 幾個階段、有幾隊，對這幾條規則來說都不構成理由。
 */
export interface DivisionImportTarget {
  /** 組別名稱，錯誤訊息要指名道姓，主辦方才知道去哪一組處理。 */
  name: string;
  /** 這個組別已經建立的賽制階段數。 */
  stageCount: number;
  /** 這個組別目前的隊伍數。 */
  existingCount: number;
  /** 這次匯入要寫進這個組別的隊數。 */
  incomingCount: number;
}

export function overwriteBlockedError(names: readonly string[]): string {
  return (
    `「${names.join('」「')}」已經建立賽制階段，無法用覆蓋方式匯入：` +
    '既有賽程的對戰組合會指向被刪除的隊伍。' +
    '請先刪除這些組別的賽程與賽制階段，或改用「附加」方式匯入。'
  );
}

export function capExceededError(
  divisionName: string,
  existingCount: number,
  incomingCount: number,
): string {
  return (
    `「${divisionName}」已有 ${existingCount} 隊，再匯入 ${incomingCount} 隊會超過 ` +
    `一個組別 ${MAX_TEAMS} 隊的上限。請減少檔案中的列數，或改用覆蓋方式匯入。`
  );
}

export function eventCapExceededError(existingCount: number, incomingCount: number): string {
  return (
    `本賽事匯入後會有 ${existingCount + incomingCount} 隊，超過一場賽事 ` +
    `${MAX_EVENT_TEAMS} 隊的上限。請減少檔案中的列數，或分次匯入。`
  );
}

export interface ImportContext {
  mode: ImportMode;
  /** 只列出這個檔案提到的組別。 */
  divisions: readonly DivisionImportTarget[];
  /**
   * 這場賽事目前的**總**隊數，含檔案沒提到的組別。
   *
   * 賽事上限唯一需要的那個數字。它不能從 `divisions` 加總出來，因為那份清單刻意
   * 只有檔案提到的組別——而沒被提到的那些隊伍，匯入之後仍然在賽事裡佔著位置。
   */
  eventExistingCount: number;
}

/**
 * Why this import cannot proceed, or `null` if it can.
 *
 * Returning the sentence rather than a code keeps the caller from having to
 * know which rule fired in order to say something useful about it.
 */
export function importBlockReason({
  mode,
  divisions,
  eventExistingCount,
}: ImportContext): string | null {
  const incomingTotal = divisions.reduce((sum, division) => sum + division.incomingCount, 0);

  if (mode === 'overwrite') {
    // 只看即將被清空的那幾組。別的組別有多少階段，和這次匯入沒有關係。
    const blocked = divisions
      .filter((division) => division.stageCount > 0)
      .map((division) => division.name);

    if (blocked.length > 0) return overwriteBlockedError(blocked);

    // 組別上限不必再看：覆寫之後那個組別剩下的就是檔案本身，而檔案已經被
    // `validateRows` 擋在 `MAX_TEAMS` 以內了。
    //
    // 賽事上限則相反，非看不可。覆寫只清掉檔案提到的組別，所以匯入後的總數是
    //「沒被提到的組別留下的」加上「檔案帶進來的全部」——把整場賽事的現況直接相加
    // 會把即將被刪掉的那些隊伍重複計算一次。
    const replacedCount = divisions.reduce((sum, division) => sum + division.existingCount, 0);
    const survivingCount = eventExistingCount - replacedCount;

    return survivingCount + incomingTotal > MAX_EVENT_TEAMS
      ? eventCapExceededError(survivingCount, incomingTotal)
      : null;
  }

  // 附加：一個組別一個組別地看，因為上限是組別的。第一個超過的就足以停下來——一次
  // 講一件要處理的事，比一次列出五件好。
  for (const division of divisions) {
    if (division.existingCount + division.incomingCount > MAX_TEAMS) {
      return capExceededError(division.name, division.existingCount, division.incomingCount);
    }
  }

  return eventExistingCount + incomingTotal > MAX_EVENT_TEAMS
    ? eventCapExceededError(eventExistingCount, incomingTotal)
    : null;
}
