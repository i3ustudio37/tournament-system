/**
 * 規程的「自動帶入」區塊（#14）：由系統資料即時推導，不存進規程文件。
 *
 * 主辦端（自己的 repository）與公開端（`get_public_rules_v1` 的 JSON，見
 * `./public-input`）都先組成 `RulesSourceInput`，再呼叫同一個 `deriveAutoBlocks`。
 * 某一類輸入是 `null`（公開端因章節隱藏而沒有輸出）時，對應章節沒有帶入區塊。
 *
 * 第九章取賽制摘要的 `formatLine`、`items`、`grandFinal.label`，另帶入自訂棄權比分，絕不輸出比序
 * （ADR 0003：比序屬於階段賽制，規程需要寫比序請主辦方自己寫在文字裡）。
 */

import { formatClockMinute } from '@/lib/clock-text';
import type { DivisionPlayFormat } from '@/lib/divisions/validate';
import { buildDivisionSummaries, byeScoreItem, FINAL_PLACEMENT, FINAL_STAGE_ADVANCEMENT, forfeitScoreItem } from '@/lib/stages/summary';
import type { StageRecord } from '@/lib/stages/types';
import { formatEventDate } from '@/lib/tournaments/format';
import { UNIT_CATEGORY_LABELS, type TournamentUnits, type UnitCategory } from '@/lib/tournaments/units';

import { describeAwardRuleLines, describeDivisionAward, type AwardTier } from './awards';
import type { BuiltinKey } from './model';
import type { RegistrationContact } from './validate';

/** The stage fields the summary reads; the caller does not need a real status. */
export type StageRecordLike = Pick<
  StageRecord,
  'id' | 'divisionId' | 'stageOrder' | 'name' | 'format' | 'config'
>;

export interface RulesDayWindow {
  /** Minutes from midnight. */
  start: number;
  end: number;
}

export interface RulesDivisionInput {
  order: number;
  name: string;
  teamCap: number | null;
  playFormat: DivisionPlayFormat | null;
  playFormatCustom: string | null;
  targetDistance: { min: number; max: number } | null;
  /** The days this division plays and the windows it plays in (the venue window when unrestricted). */
  days: { date: string; windows: RulesDayWindow[] }[];
  stages: StageRecordLike[];
  /** The organizer's own count; `null` on the public side (the rules page never discloses it). */
  teamCount: number | null;
}

export interface RulesSourceInput {
  tournament: { name: string; venue: string | null; units: TournamentUnits };
  /** `null` = chapter 八 hidden (public side). */
  registration: {
    deadline: string | null;
    url: string | null;
    contacts: RegistrationContact[];
    entryFee: string | null;
  } | null;
  awardRule: AwardTier[] | null;
  /** `null` = chapters 四 and 五 both hidden (public side). */
  eventDays: { date: string; startMinute: number; endMinute: number }[] | null;
  /** `null` = no chapter that needs divisions is visible (public side). */
  divisions: RulesDivisionInput[] | null;
}

export interface AutoBlock {
  lines: string[];
}

export type AutoBlocks = Record<BuiltinKey, AutoBlock | null>;

const WEEKDAY_SHORT = ['日', '一', '二', '三', '四', '五', '六'];

function weekdayIndex(date: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);

  if (match === null) return null;

  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay();
}

/** `2026 年 11 月 28 日（六）` — the one date style across the rules (#93 W7). */
function fullDate(date: string): string {
  const day = weekdayIndex(date);
  const text = formatEventDate(date) ?? date;

  return day === null ? text : `${text}（${WEEKDAY_SHORT[day]}）`;
}

/** `11 月 28 日（六）`. */
function shortDate(date: string): string {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(date);
  const day = weekdayIndex(date);

  if (match === null || day === null) return date;

  return `${Number(match[1])} 月 ${Number(match[2])} 日（${WEEKDAY_SHORT[day]}）`;
}

function block(lines: string[]): AutoBlock | null {
  return lines.length === 0 ? null : { lines };
}

function unitLines(units: TournamentUnits, categories: readonly UnitCategory[]): AutoBlock | null {
  return block(
    categories.flatMap((category) => {
      const names = units[category] ?? [];

      return names.length > 0 ? [`${UNIT_CATEGORY_LABELS[category]}：${names.join('、')}`] : [];
    }),
  );
}

function byOrder(divisions: readonly RulesDivisionInput[]): RulesDivisionInput[] {
  return [...divisions].sort((a, b) => a.order - b.order);
}

function datesBlock(input: RulesSourceInput): AutoBlock | null {
  if (input.eventDays === null || input.eventDays.length === 0) return null;

  const days = [...input.eventDays].sort((a, b) => a.date.localeCompare(b.date));
  const first = days[0].date;
  const last = days[days.length - 1].date;
  const lines = [first === last ? fullDate(first) : `${fullDate(first)} 至 ${fullDate(last)}`];

  for (const day of days) {
    const names = byOrder(input.divisions ?? [])
      .filter((division) => division.days.some((entry) => entry.date === day.date))
      .map((division) => division.name);

    if (names.length > 0) lines.push(`${shortDate(day.date)}：${names.join('、')}`);
  }

  return { lines };
}

function windowsText(windows: readonly RulesDayWindow[]): string {
  return [...windows]
    .sort((a, b) => a.start - b.start)
    .map((window) => `${formatClockMinute(window.start)}–${formatClockMinute(window.end)}`)
    .join('、');
}

function timesBlock(input: RulesSourceInput): AutoBlock | null {
  if (input.eventDays === null || input.eventDays.length === 0) return null;

  const days = [...input.eventDays].sort((a, b) => a.date.localeCompare(b.date));

  return {
    lines: days.map((day) => {
      // A division with its own windows that differ from the whole venue day is listed.
      const special = byOrder(input.divisions ?? []).flatMap((division) => {
        const entry = division.days.find((item) => item.date === day.date);

        if (entry === undefined || entry.windows.length === 0) return [];

        const [only] = entry.windows;
        const sameAsVenue =
          entry.windows.length === 1 && only.start === day.startMinute && only.end === day.endMinute;

        return sameAsVenue ? [] : [`${division.name} ${windowsText(entry.windows)}`];
      });

      return (
        `${shortDate(day.date)} ${formatClockMinute(day.startMinute)} 開始` +
        (special.length > 0 ? `（${special.join('；')}）` : '')
      );
    }),
  };
}

function playFormatText(division: RulesDivisionInput): string | null {
  switch (division.playFormat) {
    case 'doubles':
      return '2 對 2';
    case 'triples':
      return '3 對 3';
    case 'custom':
      return division.playFormatCustom;
    default:
      return null;
  }
}

function distanceText(distance: { min: number; max: number }): string {
  return distance.min === distance.max
    ? `目標球距離 ${distance.min} 公尺`
    : `目標球距離 ${distance.min}～${distance.max} 公尺`;
}

const DIVISION_NUMERALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

export function eligibilityLines(divisions: readonly RulesDivisionInput[]) {
  let shown = 0;

  return byOrder(divisions).flatMap((division) => {
    const parts = [
      playFormatText(division),
      division.teamCap === null ? null : `上限 ${division.teamCap} 隊`,
      division.targetDistance === null ? null : distanceText(division.targetDistance),
    ].filter((part): part is string => part !== null);

    if (parts.length === 0) return [];

    shown += 1;

    // Numbered like chapter 九: only divisions that have a line count.
    return [{ order: division.order, text: `（${DIVISION_NUMERALS[shown - 1] ?? shown}）${division.name}：${parts.join('，')}` }];
  });
}

function contactText(contact: RegistrationContact): string {
  const details = [
    contact.phone === null ? null : `電話 ${contact.phone}`,
    contact.email === null ? null : `Email ${contact.email}`,
  ].filter((part): part is string => part !== null);

  return details.length > 0 ? `${contact.name}（${details.join('、')}）` : contact.name;
}

/**
 * Chapter 八's lines with what each one is, so a page can turn the link and the
 * emails into anchors while the text stays exactly `registrationBlock`'s.
 */
export type RegistrationLine =
  | { kind: 'deadline'; text: string }
  | { kind: 'url'; text: string; url: string }
  | { kind: 'fee'; text: string }
  | { kind: 'contact'; text: string; contact: RegistrationContact };

export function describeRegistrationLines(
  registration: NonNullable<RulesSourceInput['registration']>,
): RegistrationLine[] {
  const lines: RegistrationLine[] = [];

  if (registration.deadline !== null) {
    lines.push({ kind: 'deadline', text: `報名期限：${fullDate(registration.deadline)}止` });
  }
  if (registration.url !== null) lines.push({ kind: 'url', text: `報名連結：${registration.url}`, url: registration.url });
  if (registration.entryFee !== null) lines.push({ kind: 'fee', text: `費用：${registration.entryFee}` });
  for (const contact of registration.contacts) {
    lines.push({ kind: 'contact', text: `聯絡人：${contactText(contact)}`, contact });
  }

  return lines;
}

function registrationBlock(input: RulesSourceInput): AutoBlock | null {
  const registration = input.registration;

  if (registration === null) return null;

  return block(describeRegistrationLines(registration).map((line) => line.text));
}

function competitionBlock(input: RulesSourceInput): AutoBlock | null {
  if (input.divisions === null) return null;

  const divisions = byOrder(input.divisions);
  // Synthetic ids keep each division's stages apart whatever ids the caller used.
  const keyed = divisions.map((division, index) => ({ division, id: `division-${index}` }));
  const stages: StageRecord[] = keyed.flatMap(({ division, id }) =>
    division.stages.map((stage) => ({ ...stage, divisionId: id, status: 'draft' as const })),
  );
  const summaries = buildDivisionSummaries(
    keyed.map(({ division, id }, index) => ({ id, divisionOrder: index, name: division.name })),
    stages,
    { nameDoubleCycle: true },
  );
  const configByStage = new Map(stages.map((stage) => [`${stage.divisionId}:${stage.stageOrder}`, stage.config]));
  const lines: string[] = [];

  let shown = 0;

  for (const summary of summaries) {
    if (summary.stages.length === 0) continue;

    shown += 1;
    lines.push(`（${DIVISION_NUMERALS[shown - 1] ?? shown}）${summary.divisionName}`);

    for (const stage of summary.stages) {
      lines.push(`　第 ${stage.stageOrder} 階段：${stage.name}（${stage.displayFormatLabel}）`);
      lines.push(`　　${stage.formatLine}`);

      for (const { label, value } of stage.items) {
        const finalStage = label === '晉級' && value === FINAL_STAGE_ADVANCEMENT;
        lines.push(`　　${label}：${finalStage ? FINAL_PLACEMENT : value}`);
      }

      const config = configByStage.get(`${summary.divisionId}:${stage.stageOrder}`);
      const forfeit = forfeitScoreItem(config);
      if (forfeit) lines.push(`　　${forfeit.label}：${forfeit.value}`);
      const bye = byeScoreItem(config);
      if (bye) lines.push(`　　${bye.label}：${bye.value}`);

      if (stage.grandFinal !== null) lines.push(`　　冠軍賽：${stage.grandFinal.label}`);
    }
  }

  return block(lines);
}

function awardsBlock(input: RulesSourceInput): AutoBlock | null {
  const rule = input.awardRule;

  if (rule === null || rule.length === 0) return null;

  const lines = describeAwardRuleLines(rule);

  // The organizer side knows each division's field size and says what it means.
  for (const division of byOrder(input.divisions ?? [])) {
    if (division.teamCount !== null) {
      lines.push(`${division.name}：${describeDivisionAward(rule, division.teamCount)}`);
    }
  }

  return { lines };
}

export function deriveAutoBlocks(input: RulesSourceInput): AutoBlocks {
  const venue = input.tournament.venue;

  return {
    purpose: null,
    organizers: unitLines(input.tournament.units, ['supervisor', 'host', 'executor']),
    coHosts: unitLines(input.tournament.units, ['coHost', 'sponsor']),
    dates: datesBlock(input),
    times: timesBlock(input),
    venue: venue === null || venue === '' ? null : { lines: [venue] },
    eligibility: block(eligibilityLines(input.divisions ?? []).map(({ text }) => text)),
    registration: registrationBlock(input),
    competition: competitionBlock(input),
    regulations: null,
    penalties: null,
    appeals: null,
    awards: awardsBlock(input),
    supplementary: null,
  };
}

/**
 * The editor's gray line under chapter 九: what ranking each division uses now.
 * Editor only — it never goes into the PDF, the public page or the contract.
 */
export function currentTiebreakHint(divisions: readonly RulesDivisionInput[] | null): string | null {
  if (divisions === null) return null;

  const ordered = byOrder(divisions);
  const keyed = ordered.map((division, index) => ({ division, id: `division-${index}` }));
  const stages: StageRecord[] = keyed.flatMap(({ division, id }) =>
    division.stages.map((stage) => ({ ...stage, divisionId: id, status: 'draft' as const })),
  );
  const parts = buildDivisionSummaries(
    keyed.map(({ division, id }, index) => ({ id, divisionOrder: index, name: division.name })),
    stages,
  ).flatMap((summary) => {
    const league = summary.stages.find((stage) => stage.tiebreakers !== null);

    return league?.tiebreakers ? [`${summary.divisionName}：${league.tiebreakers.join('、')}`] : [];
  });

  return parts.length === 0
    ? null
    : `目前賽制的比序：${parts.join('；')}（在賽制設定修改）。規程需要寫比序請寫在下方文字。`;
}
