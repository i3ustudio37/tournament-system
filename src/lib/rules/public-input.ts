/**
 * `get_public_rules_v1` 的 JSON → `RulesSourceInput`＋規程文件（#14，計畫 §5.3）。
 *
 * 這份 JSON 是資料庫輸出，不是程式碼的一部分，所以逐欄防禦：型別不對、缺少、不合規
 * 的值一律當作沒有（`null`／略過），不丟錯、不把形狀不明的值交給畫面。公開 JSON 沒有
 * division／stage 的 id，這裡依 `order` 合成穩定的假 id。
 */

import type { StageConfig, StageFormat, TimeMode } from '@/lib/engine';
import { isRoundRobinCycleCount } from '@/lib/engine/round-robin-cycles';
import { readSwissByeScores } from '@/lib/engine/tiebreak-order';
import { isCalendarDate, validateDivisionRulesDetails } from '@/lib/divisions/validate';
import { isValidPublicText } from '@/lib/text/public-text';
import { readTournamentUnits } from '@/lib/tournaments/units';

import type { RulesDayWindow, RulesDivisionInput, RulesSourceInput, StageRecordLike } from './derive';
import {
  DEFAULT_SECTION_TITLES,
  RULES_LIMITS,
  isBuiltinKey,
  isCustomKey,
  type RulesDocument,
  type RulesSection,
} from './model';
import { validateAwardRule, validateRegistrationInput } from './validate';

/**
 * Stage config keys that leave the database (計畫 §5.4). `get_public_rules_v1`
 * mirrors this list; everything the rules page does not read — tiebreak rule,
 * pairing and cross-group rules — stays out.
 */
export const STAGE_CONFIG_PUBLIC_KEYS = [
  'format',
  'pointsToWin',
  'forfeitWinScore',
  'forfeitLoseScore',
  'byeWinScore',
  'byeLoseScore',
  'time',
  'groupCount',
  'cycleCount',
  'roundCount',
  'advanceCount',
  'grandFinal',
] as const;

export const STAGE_TIME_PUBLIC_KEYS = ['mode', 'minutes', 'endsLimit', 'minutesPerEnd', 'bufferMinutes'] as const;

const FORMATS: readonly string[] = ['round_robin', 'swiss', 'single_elim', 'double_elim', 'group_double_elim'];
const TIME_MODES: readonly string[] = ['timed', 'ends', 'open'];
const GRAND_FINALS: readonly string[] = ['none', 'single', 'reset'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function own(value: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(value, key) ? value[key] : undefined;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Keeps only the whitelisted keys, each only when its value has the expected
 * primitive type. The result is not guaranteed to be a complete config; use
 * `toPublicStageConfig` for that.
 */
export function whitelistStageConfig(config: unknown): Record<string, unknown> {
  if (!isRecord(config)) return {};

  const result: Record<string, unknown> = {};
  const format = own(config, 'format');
  const grandFinal = own(config, 'grandFinal');
  const advance = own(config, 'advanceCount');
  const forfeitWinScore = own(config, 'forfeitWinScore');
  const cycleCount = own(config, 'cycleCount');
  const forfeitLoseScore = own(config, 'forfeitLoseScore');

  if (typeof format === 'string' && FORMATS.includes(format)) result.format = format;
  if (format === 'round_robin' && isRoundRobinCycleCount(cycleCount)) result.cycleCount = cycleCount;
  for (const key of ['pointsToWin', 'groupCount', 'roundCount'] as const) {
    const value = own(config, key);
    if (isFiniteNumber(value)) result[key] = value;
  }
  if (
    typeof forfeitWinScore === 'number' && Number.isSafeInteger(forfeitWinScore) &&
    typeof result.pointsToWin === 'number' && forfeitWinScore >= 1 && forfeitWinScore <= result.pointsToWin
  ) {
    result.forfeitWinScore = forfeitWinScore;
  }
  const win = result.forfeitWinScore ?? result.pointsToWin;
  if (typeof win === 'number' && typeof forfeitLoseScore === 'number' &&
      Number.isSafeInteger(forfeitLoseScore) && forfeitLoseScore >= 0 && forfeitLoseScore < win) {
    result.forfeitLoseScore = forfeitLoseScore;
  }
  if (result.format === 'swiss' && typeof result.pointsToWin === 'number' &&
      Number.isSafeInteger(result.pointsToWin) && result.pointsToWin >= 1) {
    Object.assign(result, readSwissByeScores(result.pointsToWin, {
      byeWinScore: own(config, 'byeWinScore'),
      byeLoseScore: own(config, 'byeLoseScore'),
    }));
  }
  if (isFiniteNumber(advance) || advance === null) result.advanceCount = advance;
  if (typeof grandFinal === 'string' && GRAND_FINALS.includes(grandFinal)) result.grandFinal = grandFinal;

  const time = own(config, 'time');

  if (isRecord(time)) {
    const kept: Record<string, unknown> = {};
    const mode = own(time, 'mode');

    if (typeof mode === 'string' && TIME_MODES.includes(mode)) kept.mode = mode;
    for (const key of ['minutes', 'endsLimit', 'minutesPerEnd', 'bufferMinutes'] as const) {
      const value = own(time, key);
      if (isFiniteNumber(value)) kept[key] = value;
    }
    result.time = kept;
  }

  return result;
}

/** A whitelisted config complete enough for the summary builder, or null. */
export function toPublicStageConfig(config: unknown): StageConfig | null {
  const kept = whitelistStageConfig(config);
  const time = kept.time;

  if (typeof kept.format !== 'string' || !isFiniteNumber(kept.pointsToWin) || !isRecord(time)) return null;
  if (typeof time.mode !== 'string' || !isFiniteNumber(time.bufferMinutes)) return null;

  return {
    format: kept.format as StageFormat,
    pointsToWin: kept.pointsToWin,
    time: { ...time, mode: time.mode as TimeMode, bufferMinutes: time.bufferMinutes },
    ...(typeof kept.forfeitWinScore === 'number' ? { forfeitWinScore: kept.forfeitWinScore } : {}),
    ...(typeof kept.forfeitLoseScore === 'number' ? { forfeitLoseScore: kept.forfeitLoseScore } : {}),
    ...(typeof kept.byeWinScore === 'number' ? { byeWinScore: kept.byeWinScore } : {}),
    ...(typeof kept.byeLoseScore === 'number' ? { byeLoseScore: kept.byeLoseScore } : {}),
    ...(kept.groupCount === undefined ? {} : { groupCount: kept.groupCount as number }),
    ...(typeof kept.cycleCount === 'number' ? { cycleCount: kept.cycleCount } : {}),
    ...(kept.roundCount === undefined ? {} : { roundCount: kept.roundCount as number }),
    ...(kept.advanceCount === undefined ? {} : { advanceCount: kept.advanceCount as number | null }),
    ...(kept.grandFinal === undefined ? {} : { grandFinal: kept.grandFinal as StageConfig['grandFinal'] }),
  };
}

function minuteOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 24 * 60 ? value : null;
}

function windowsOf(raw: unknown): RulesDayWindow[] {
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((item) => {
    if (!isRecord(item)) return [];

    const start = minuteOf(own(item, 'start'));
    const end = minuteOf(own(item, 'end'));

    return start !== null && end !== null && start < end ? [{ start, end }] : [];
  });
}

function parseDivision(raw: unknown): RulesDivisionInput | null {
  if (!isRecord(raw)) return null;

  const order = own(raw, 'order');
  const name = own(raw, 'name');

  if (typeof order !== 'number' || !Number.isInteger(order) || typeof name !== 'string' || name === '') return null;

  const min = own(raw, 'targetDistanceMin');
  const max = own(raw, 'targetDistanceMax');
  const details = validateDivisionRulesDetails({
    teamCap: own(raw, 'teamCap') ?? null,
    playFormat: own(raw, 'playFormat') ?? null,
    playFormatCustom: own(raw, 'playFormatCustom') ?? null,
    targetDistanceMin: min ?? null,
    targetDistanceMax: max ?? null,
  });
  // One bad detail drops all of them: a half-trusted row is worse than none.
  const value = details.ok
    ? details.value
    : { teamCap: null, playFormat: null, playFormatCustom: null, targetDistanceMin: null, targetDistanceMax: null };

  const days = (Array.isArray(own(raw, 'days')) ? (own(raw, 'days') as unknown[]) : []).flatMap((item) => {
    if (!isRecord(item)) return [];

    const date = own(item, 'date');

    return typeof date === 'string' && isCalendarDate(date) ? [{ date, windows: windowsOf(own(item, 'windows')) }] : [];
  });

  const stages: StageRecordLike[] = (Array.isArray(own(raw, 'stages')) ? (own(raw, 'stages') as unknown[]) : []).flatMap(
    (item) => {
      if (!isRecord(item)) return [];

      const stageOrder = own(item, 'stageOrder');
      const stageName = own(item, 'name');
      const config = toPublicStageConfig(own(item, 'config'));

      if (typeof stageOrder !== 'number' || !Number.isInteger(stageOrder) || typeof stageName !== 'string' || config === null) {
        return [];
      }

      return [
        {
          id: `stage-${order}-${stageOrder}`,
          divisionId: `division-${order}`,
          stageOrder,
          name: stageName,
          format: config.format,
          config,
        },
      ];
    },
  );

  return {
    order,
    name,
    teamCap: value.teamCap,
    playFormat: value.playFormat,
    playFormatCustom: value.playFormatCustom,
    targetDistance:
      value.targetDistanceMin !== null && value.targetDistanceMax !== null
        ? { min: value.targetDistanceMin, max: value.targetDistanceMax }
        : null,
    days,
    stages,
    teamCount: null,
  };
}

export interface PublicRulesInput {
  code: string;
  name: string;
  /** `tournaments.is_public`: whether the tournament itself is published. */
  published: boolean;
  updatedAt: string | null;
  /** Visible chapters only; hidden ones are absent from the JSON, never flagged. */
  document: RulesDocument;
  source: RulesSourceInput;
}

/** Null when the JSON is unusable (the page treats it like "no rules"). */
export function parsePublicRulesJson(json: unknown): PublicRulesInput | null {
  if (!isRecord(json)) return null;

  const tournament = own(json, 'tournament');
  const rules = own(json, 'rules');

  if (!isRecord(tournament) || !isRecord(rules)) return null;

  const code = own(tournament, 'code');
  const name = own(tournament, 'name');
  const rawSections = own(rules, 'sections');

  if (typeof code !== 'string' || typeof name !== 'string' || !Array.isArray(rawSections)) return null;

  const seen = new Set<string>();
  const sections: RulesSection[] = [];

  for (const item of rawSections) {
    if (!isRecord(item)) continue;

    const key = own(item, 'key');
    const title = own(item, 'title');
    const body = own(item, 'body');

    if (typeof key !== 'string' || !(isBuiltinKey(key) || isCustomKey(key)) || seen.has(key)) continue;
    if (typeof body !== 'string') continue;

    // The RPC sends `title: null` for a built-in chapter that keeps its default title.
    let resolvedTitle: string;

    if ((title === null || title === undefined) && isBuiltinKey(key)) {
      resolvedTitle = DEFAULT_SECTION_TITLES[key];
    } else if (typeof title === 'string' && isValidPublicText(title, RULES_LIMITS.maxTitleLength)) {
      resolvedTitle = title;
    } else {
      continue;
    }

    seen.add(key);
    sections.push({ key, hidden: false, title: resolvedTitle, body });
  }

  const venue = own(tournament, 'venue');
  const registrationRaw = own(json, 'registration');
  const registration = registrationRaw === null || registrationRaw === undefined ? null : validateRegistrationInput(registrationRaw);
  const award = validateAwardRule(own(json, 'awardRule'));
  const eventDaysRaw = own(json, 'eventDays');
  const divisionsRaw = own(json, 'divisions');
  const updatedAt = own(rules, 'updatedAt');

  return {
    code,
    name,
    published: own(json, 'published') === true,
    updatedAt: typeof updatedAt === 'string' ? updatedAt : null,
    document: { version: 1, sections },
    source: {
      tournament: {
        name,
        venue: typeof venue === 'string' && venue !== '' ? venue : null,
        units: readTournamentUnits(own(tournament, 'units')),
      },
      registration: registration !== null && registration.ok ? registration.value : null,
      awardRule: award.ok ? award.value : null,
      eventDays: Array.isArray(eventDaysRaw)
        ? eventDaysRaw.flatMap((item) => {
            if (!isRecord(item)) return [];

            const date = own(item, 'date');
            const startMinute = minuteOf(own(item, 'startMinute'));
            const endMinute = minuteOf(own(item, 'endMinute'));

            return typeof date === 'string' && isCalendarDate(date) && startMinute !== null && endMinute !== null
              ? [{ date, startMinute, endMinute }]
              : [];
          })
        : null,
      divisions: Array.isArray(divisionsRaw)
        ? divisionsRaw.flatMap((item) => {
            const division = parseDivision(item);

            return division === null ? [] : [division];
          })
        : null,
    },
  };
}
