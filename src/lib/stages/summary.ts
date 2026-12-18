/**
 * 賽制摘要 — the sheet the director prints and tapes to the wall.
 *
 * Generated from `stages.config`, never hand-written. A summary typed by hand
 * is a second source of truth for the rules, and the day it disagrees with the
 * engine is a day somebody is told the wrong points cap at the piste. Everything
 * below is derived from the same `StageConfig` the generators and the scheduler
 * read, so changing a stage changes this text in the same render.
 *
 * Pure: no database, no clock, no React. `./summary.test.ts` exercises it
 * directly across all four formats and all three time modes.
 *
 * Two callers, one module: the public scoreboard (`/p/[slug]`) and the
 * printable private route (`/t/[id]/summary`). They differ in chrome only.
 */

import type { StageConfig, TimeConfig } from '@/lib/engine';
import { ROUND_ROBIN_CYCLES_ENABLED } from '@/lib/engine/round-robin-cycles';
import { configuredSwissByeScore, defaultSwissByeLoseScore } from '@/lib/engine/tiebreak-order';
import type { Division } from '@/lib/divisions/types';

import { FORMAT_LABELS, GRAND_FINAL_HINTS, GRAND_FINAL_LABELS, stageFormatLabel } from './labels';
import { tiebreakRuleAllowed } from '@/lib/engine';
import { shortTiebreakWords, tiebreakNote, tiebreakRuleOf, tiebreakWords } from './ranking-text';
import type { StageRecord } from './types';

/** One labelled fact about a stage. Rendered as a definition list. */
export interface SummaryItem {
  label: string;
  value: string;
}

export function forfeitScoreItem(config: StageConfig | undefined): SummaryItem | null {
  if (!config) return null;

  const { pointsToWin: target, forfeitWinScore: win = target, forfeitLoseScore: lose = 0 } = config;
  if (
    !Number.isSafeInteger(win) || !Number.isSafeInteger(lose) || !Number.isFinite(target) ||
    win < 1 || win > target || lose < 0 || lose >= win || (win === target && lose === 0)
  ) return null;

  return { label: '棄權比分', value: `勝方 ${win} 分、棄權方 ${lose} 分` };
}

export function byeScoreItem(config: StageConfig | undefined): SummaryItem | null {
  if (config?.format !== 'swiss') return null;
  if (config.tiebreakRule !== undefined && !config.tiebreakRule.startsWith('swiss-v3:')) return null;
  const { pointsToWin } = config;
  if (!Number.isSafeInteger(pointsToWin) || pointsToWin < 1) return null;

  const { for: win, against: lose } = configuredSwissByeScore(pointsToWin, config);
  if (win === pointsToWin && lose === defaultSwissByeLoseScore(pointsToWin)) return null;
  return { label: '輪空比分', value: `得分 ${win}、失分 ${lose}` };
}

export interface StageSummary {
  id: string;
  stageOrder: number;
  name: string;
  /** `分組循環`, `雙敗淘汰`, … — the public contract's value (ADR 0005), even for one group. */
  formatLabel: string;
  /** What screens and the rules print: a one-group round robin is `循環` (#93 W3). */
  displayFormatLabel: string;
  /** The format in a sentence, for somebody who has never played this one. */
  formatLine: string;
  /** Placement wording for web pages. The original line is also used by the public API and rules. */
  webFormatLine?: string;
  items: SummaryItem[];
  /**
   * Which grand-final rule is in force, and what it means. Only ever present
   * for `double_elim`, where it decides who has to win how many matches.
   */
  grandFinal: { label: string; hint: string } | null;
  /**
   * True when this stage's clock times are planning estimates rather than
   * commitments — i.e. its time mode is not `timed`.
   */
  estimated: boolean;
  /** Optional scheduling note in the public contract. */
  estimateNote: string | null;
  /** Round robin, and Swiss with a valid key (#67): this stage's tiebreakers, in application order (#19). */
  tiebreakers: string[] | null;
  /** Same stages: what happens to a tie that survives all of them. */
  tiebreakNote: string | null;
}

/** Which stages have recorded play-offs, so their notes can say so (#19). */
export interface SummaryOptions {
  resolvedStageIds?: ReadonlySet<string>;
  nameDoubleCycle?: boolean;
}

export interface TournamentSummary {
  stages: StageSummary[];
  /**
   * The first stage with ranking criteria (falling back to the legacy rule),
   * in the order `computeStandings` applies them. Stages may differ;
   * each stage carries its own in `StageSummary.tiebreakers`.
   */
  tiebreakers: string[];
  /** What happens to a tie that survives all of them. */
  tiebreakNote: string;
  /** Optional scheduling note in the public contract. */
  estimateNote: string | null;
}

/** The event-level summary attached to one trusted division. */
export interface DivisionSummary extends TournamentSummary {
  divisionId: string;
  divisionOrder: number;
  divisionName: string;
}

export type DivisionSummaryInput = Pick<Division, 'id' | 'divisionOrder' | 'name'>;

/**
 * The legacy (`diff-v1`) tiebreakers as words, in application order.
 *
 * These are not a restatement of policy — they are the order `computeStandings`
 * sorts by, written out. If that function's order ever changes, this list is
 * wrong, and `./summary.test.ts` pins the wording so the change is loud. Every
 * rule's words live in `./ranking-text`.
 */
export const TIEBREAKERS: readonly string[] = tiebreakWords('diff-v1');

export const TIEBREAK_NOTE = tiebreakNote('diff-v1');

export const FINAL_PLACEMENT = '成績即為最終名次';
export const FINAL_STAGE_ADVANCEMENT = `這是最後一個階段，${FINAL_PLACEMENT}`;

function formatLineOf(config: StageConfig, nameDoubleCycle: boolean): string {
  switch (config.format) {
    case 'round_robin': {
      const groups = config.groupCount ?? 1;
      const cycles = ROUND_ROBIN_CYCLES_ENABLED ? (config.cycleCount ?? 1) : 1;
      const matches = cycles === 2 && nameDoubleCycle ? '兩場（雙循環）' : cycles > 1 ? ` ${cycles} 場` : '一場';

      return groups > 1
        ? `分成 ${groups} 組，同組每隊互打${matches}，依成績排名。`
        : `每隊和其他隊各打${matches}，依成績排名。`;
    }

    case 'swiss':
      return '每輪和成績相近的隊伍對戰，不會碰到同一隊兩次；輸了不淘汰，打完全部輪次依成績排名。';

    case 'single_elim':
      return '輸一場就淘汰，贏的晉級下一輪。';

    case 'double_elim':
      return '輸兩場才淘汰；勝部冠軍和敗部冠軍打冠軍賽。';

    case 'group_double_elim':
      return (
        '各組各打雙敗淘汰，輸兩場才淘汰；' +
        '勝部冠軍為分組第 1 名，敗部冠軍為分組第 2 名，不打冠軍賽。'
      );
  }
}

/** Keep the leading time phrase and draw wording readable by the participant app. */
function timeLine(time: TimeConfig, pointsToWin: number, allowDraws: boolean): string {
  const sameScore = allowDraws ? '同分記平手' : '同分加賽一局';
  switch (time.mode) {
    case 'timed': {
      const extraEnds = time.extraEnds ?? 0;
      const atLimit = extraEnds > 0 ? `時間到再打 ${extraEnds} 局，得分高者勝` : '時間到得分高者勝';
      return `每場限時 ${time.minutes ?? 0} 分鐘搶 ${pointsToWin} 分，${atLimit}，${sameScore}。`;
    }

    case 'ends':
      return `每場 ${time.endsLimit ?? 0} 局搶 ${pointsToWin} 分，局數到得分高者勝，${sameScore}。`;

    case 'open':
      return `不限時搶 ${pointsToWin} 分，先拿到 ${pointsToWin} 分者勝。`;
  }
}

/**
 * How big the stage is, in the unit that stage is counted in.
 *
 * A round robin is counted in groups and a Swiss stage in rounds; an elimination
 * stage is counted in neither, because its round count falls out of how many
 * teams enter it and this module is not given the field. Saying so is better
 * than inventing a number.
 */
function scaleItem(config: StageConfig): SummaryItem {
  switch (config.format) {
    case 'round_robin': {
      const groups = config.groupCount ?? 1;

      return { label: '分組', value: groups > 1 ? `${groups} 組` : '不分組' };
    }

    case 'swiss':
      return { label: '輪次', value: `共 ${config.roundCount ?? 0} 輪` };

    case 'single_elim':
    case 'double_elim':
      return { label: '輪次', value: '輪數依參賽隊數決定，不足的位置輪空' };

    case 'group_double_elim':
      return { label: '分組', value: `${config.groupCount ?? 2} 組` };
  }
}

function advanceItem(config: StageConfig, nextStage?: StageRecord): SummaryItem {
  const count = config.advanceCount ?? null;
  const groupedDoubleElimination = config.format === 'group_double_elim';
  const groups = config.groupCount ?? 1;
  // #93 W6: only mention leftover places when the split actually leaves some.
  // Public summaries see whitelisted config only, so this reads nothing else.
  const leftover = count !== null && groups > 1 && count % groups !== 0;
  const destination = nextStage ? ` ${nextStage.name}` : '下一個階段';

  return {
    label: '晉級',
    value:
      count === null
        ? FINAL_STAGE_ADVANCEMENT
        : groupedDoubleElimination
          ? `共 ${count} 隊晉級${destination}，各組名額相同；總名額須可被組數整除`
          : `前 ${count} 名晉級${destination}` +
            (leftover
              ? '。名額先平均分給各組，除不盡的名額要等各組都打完，比較各組同名次隊伍的成績才能決定'
              : ''),
  };
}

export function buildStageSummary(stage: StageRecord, options: SummaryOptions = {}, nextStage?: StageRecord): StageSummary {
  const { config } = stage;
  const estimated = config.time.mode !== 'timed';
  const allowDraws = config.format === 'round_robin' && config.allowDraws === true;
  // #67: a Swiss stage states its ranking once it carries a valid key; without
  // one it stays silent, as before.
  const rule =
    config.format === 'round_robin' ||
    (config.format === 'swiss' && tiebreakRuleAllowed('swiss', config.tiebreakRule))
      ? tiebreakRuleOf(config)
      : null;

  return {
    id: stage.id,
    stageOrder: stage.stageOrder,
    name: stage.name,
    formatLabel: FORMAT_LABELS[config.format],
    displayFormatLabel: stageFormatLabel(config.format, config.groupCount),
    formatLine: formatLineOf(config, options.nameDoubleCycle ?? false),
    items: [
      scaleItem(config),
      ...(config.format === 'group_double_elim'
        ? [
            {
              label: '輪次',
              value: '各組輪數依組內參賽隊數決定，不足的位置輪空',
            },
          ]
        : []),
      { label: '分數', value: `先拿到 ${config.pointsToWin} 分者勝` },
      { label: '時間', value: timeLine(config.time, config.pointsToWin, allowDraws) },
      advanceItem(config, nextStage),
    ],
    grandFinal:
      config.format === 'double_elim'
        ? {
            label: GRAND_FINAL_LABELS[config.grandFinal ?? 'none'],
            hint: GRAND_FINAL_HINTS[config.grandFinal ?? 'none'],
          }
        : null,
    estimated,
    estimateNote: null,
    tiebreakers: rule === null ? null : shortTiebreakWords(rule, allowDraws),
    tiebreakNote:
      rule === null ? null : tiebreakNote(rule, options.resolvedStageIds?.has(stage.id) ?? false, {
        allowDraws,
        pointsToWin: config.pointsToWin,
        byeWinScore: config.byeWinScore,
        byeLoseScore: config.byeLoseScore,
      }),
  };
}

/**
 * The whole tournament's rules, in running order.
 *
 * `stage_order` rather than the order the rows arrived in: the summary is read
 * top to bottom as the day runs.
 */
export function buildTournamentSummary(
  stages: readonly StageRecord[],
  options: SummaryOptions = {},
): TournamentSummary {
  const ordered = [...stages].sort((x, y) => x.stageOrder - y.stageOrder);
  const summaries = ordered.map((stage) => {
    const nextStage = ordered.find((next) => next.divisionId === stage.divisionId && next.stageOrder > stage.stageOrder);
    return buildStageSummary(stage, options, nextStage);
  });
  const firstLeague = summaries.find((stage) => stage.tiebreakers !== null);

  return {
    stages: summaries,
    tiebreakers: firstLeague?.tiebreakers ? [...firstLeague.tiebreakers] : shortTiebreakWords('diff-v1'),
    tiebreakNote: firstLeague?.tiebreakNote ?? tiebreakNote('diff-v1', false, {}),
    estimateNote: null,
  };
}

export function summaryForWeb<T extends TournamentSummary>(summary: T): T {
  return {
    ...summary,
    stages: summary.stages.map((stage) => (
      stage.webFormatLine ? { ...stage, formatLine: stage.webFormatLine } : stage
    )),
  };
}

/**
 * Build one division's rules, sorting only the stages that belong to it.
 *
 * A stage whose division id is absent from the trusted division list is not
 * folded into another division; callers can decide how to surface that orphan
 * separately. Normal rows always have a matching division because the database
 * enforces the composite foreign key.
 */
export function buildDivisionSummary(
  division: DivisionSummaryInput,
  stages: readonly StageRecord[],
  options: SummaryOptions = {},
): DivisionSummary {
  const summary = buildTournamentSummary(
    stages.filter((stage) => stage.divisionId === division.id),
    options,
  );

  return {
    ...summary,
    divisionId: division.id,
    divisionOrder: division.divisionOrder,
    divisionName: division.name,
  };
}

/**
 * Build every trusted division, preserving empty divisions as empty summaries.
 * Division order is authoritative; id is the deterministic tie-breaker.
 */
export function buildDivisionSummaries(
  divisions: readonly DivisionSummaryInput[],
  stages: readonly StageRecord[],
  options: SummaryOptions = {},
): DivisionSummary[] {
  return [...divisions]
    .sort((x, y) => x.divisionOrder - y.divisionOrder || x.id.localeCompare(y.id))
    .map((division) => buildDivisionSummary(division, stages, options));
}
