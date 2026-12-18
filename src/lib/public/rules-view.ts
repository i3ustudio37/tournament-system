/**
 * 規程模式頁首用的純函式（#14 §7.1）。只讀 `get_public_rules_v1` 已經過濾過的資料。
 */

import type { RulesDocument } from '@/lib/rules/model';
import type { RulesSourceInput } from '@/lib/rules/derive';
import { formatEventDate } from '@/lib/tournaments/format';

/**
 * `2026 年 8 月 1 日 – 2026 年 8 月 2 日` from the RPC's event days, only when
 * chapter 四（比賽日期）is visible; null otherwise. `eventDays` is also sent when
 * only chapter 五 is visible, so the chapter itself is the gate.
 */
export function rulesModeDateLabel(rules: { document: RulesDocument; source: Pick<RulesSourceInput, 'eventDays'> }): string | null {
  const days = rules.source.eventDays;

  if (days === null || days.length === 0 || !rules.document.sections.some((section) => section.key === 'dates')) {
    return null;
  }

  const dates = days.map((day) => day.date).sort();
  const first = formatEventDate(dates[0]);
  const last = formatEventDate(dates[dates.length - 1]);

  if (first === null) return null;

  return dates.length > 1 && last !== null && last !== first ? `${first} – ${last}` : first;
}
