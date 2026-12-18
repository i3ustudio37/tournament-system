/**
 * Which ties the organizer is asked to settle off the schedule, and which
 * recorded play-offs the current table actually uses (#19 B4, plan §5).
 *
 * Pure: reads one stage's `StandingsTable`s.
 */

import type { Standing, StageConfig, TiebreakRule } from '@/lib/engine';

import { decidedByLabel, tieNoticeText } from './ranking-text';
import type { StandingsTable } from './results';
import type { TieResolutionRecord } from './tie-resolution-records';

export const UNRESOLVED_TIES_MESSAGE = '排名還有名次並列沒處理';

export interface TieCluster {
  /** The tied teams, in table (name) order. */
  teamIds: string[];
  /** The rank they share. */
  rank: number;
}

/** Order-free identity of a team set. */
export function teamSetKey(teamIds: readonly string[]): string {
  return [...teamIds].sort().join('|');
}

/**
 * Ties that outlasted every tiebreaker and decide something: a group that is
 * finished (no provisional ranks), a shared rank of 2–8 teams, and either the
 * advancement line runs through it (a member is `contending`) or the stage
 * is the last one, where its table is the placing. Callers may also opt into
 * qualified ties for seeding a not-yet-submitted next stage.
 */
export function unresolvedTies(
  table: StandingsTable,
  isLastStage: boolean,
  /** #67: a Swiss stage asks only once every round is played (`swissStageComplete`). */
  stageFinished = true,
  /** Only enable for a next stage whose advancement has not been submitted. */
  options: { seedingTies?: boolean } = {},
): TieCluster[] {
  if (!stageFinished || table.outstanding > 0) return [];
  const byRank = new Map<number, Standing[]>();
  for (const row of table.standings) {
    const rows = byRank.get(row.rank);
    if (rows) rows.push(row);
    else byRank.set(row.rank, [row]);
  }
  const out: TieCluster[] = [];
  for (const [rank, rows] of [...byRank].sort((x, y) => x[0] - y[0])) {
    if (rows.length < 2 || rows.length > 8) continue;
    if (rows.some((row) => row.played === 0)) continue;
    const decides = isLastStage || rows.some((row) => table.advancement.get(row.teamId) === 'contending') ||
      options.seedingTies === true && rows.every((row) => table.advancement.get(row.teamId) === 'qualified');
    if (decides) out.push({ teamIds: rows.map((row) => row.teamId), rank });
  }
  return out;
}

/**
 * #330: whether this table says 「比序相同，由大會加賽決定最終名次」 — a tie
 * {@link unresolvedTies} still asks about, or one a 加賽紀錄 already ordered.
 */
export function showsTiePlayoffNotice(
  table: StandingsTable,
  isLastStage: boolean,
  stageFinished = true,
  options: { seedingTies?: boolean } = {},
): boolean {
  return table.standings.some((row) => row.tieResolution != null) ||
    unresolvedTies(table, isLastStage, stageFinished, options).length > 0;
}

/**
 * The line under the table when {@link showsTiePlayoffNotice} is true, else
 * null. Open ties are the rows the page marks 「並列」: same rank as another
 * row, no recorded method, no tiebreaker label.
 */
export function tiePlayoffNoticeText(
  table: StandingsTable,
  rule: TiebreakRule,
  format: StageConfig['format'] | undefined,
  isLastStage: boolean,
  stageFinished = true,
  options: { seedingTies?: boolean } = {},
): string | null {
  if (!showsTiePlayoffNotice(table, isLastStage, stageFinished, options)) return null;
  const rankCounts = new Map<number, number>();
  for (const row of table.standings) rankCounts.set(row.rank, (rankCounts.get(row.rank) ?? 0) + 1);
  const methods = table.standings.flatMap((row) => (row.tieResolution != null ? [row.tieResolution] : []));
  const hasUnresolved = table.standings.some((row) =>
    (rankCounts.get(row.rank) ?? 0) > 1 &&
    row.tieResolution == null &&
    decidedByLabel(rule, row.decidedBy, format) === null);
  return tieNoticeText(methods, hasUnresolved);
}

/**
 * Team sets whose order a recorded play-off decided in these tables: runs of
 * rows linked by `decidedBy = 'tieResolution'`.
 */
export function usedResolutionKeys(tables: readonly StandingsTable[]): Set<string> {
  const used = new Set<string>();
  for (const table of tables) {
    let run: string[] = [];
    for (const row of table.standings) {
      if (row.tieResolution == null) {
        run = [];
        continue;
      }
      run.push(row.teamId);
      if (row.decidedBy !== 'tieResolution') {
        if (run.length >= 2) used.add(teamSetKey(run));
        run = [];
      }
    }
  }
  return used;
}

export interface StageTieRecordView extends TieResolutionRecord {
  /** False when the current results no longer produce exactly this tie. */
  used: boolean;
}

/** This stage's group-scope records, each marked used or not. */
export function stageTieRecords(
  records: readonly TieResolutionRecord[],
  stageId: string,
  tables: readonly StandingsTable[],
): StageTieRecordView[] {
  const used = usedResolutionKeys(tables);
  return records
    .filter((record) => record.stageId === stageId && record.scope === 'group')
    .map((record) => ({ ...record, used: used.has(teamSetKey(record.teamIds)) }));
}
