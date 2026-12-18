import type { ManualRankingRecord } from '@/lib/stages/manual-ranking-records';
/**
 * Overall placements of a division (#19 B6, plan §2.4, §6.4).
 *
 * `finalRankingRule = bands-v1` on the division's last stage gives every team
 * a place: the last stage's own result first (official placements inside the
 * placement scope, then the knockout round for the rest), then each earlier
 * stage, latest first, for the teams it eliminated — tied in bands by the
 * place they went out at (every group's 3rd shares a band, so do all teams
 * knocked out in the same round). Bands come from the bracket and the
 * results, never from win/loss guessing (ADR 0001), and nothing is stored:
 * the placements are derived on every read.
 *
 * A stage that every entrant leaves for the next one (full advancement,
 * ADR 0002) places nobody. Until a stage is finished and its advancement is
 * submitted, the teams it would place are not listed and `complete` is false.
 *
 * 取消資格 (ADR 0019, amended 2026-10-22): a team the organiser disqualified
 * (`disqualifiedTeamIds`) is in no band and takes no position, so the teams
 * behind it move up; it is listed in `disqualified` (by name) instead, whether
 * or not the division is `complete`. 棄賽 is unchanged: that team still counts
 * as eliminated in its source stage. The pending positions of an unfinished
 * stage (`sizeOf`) are NOT reduced by disqualified teams: a disqualified team
 * is not an entrant of the stages after the one it left, so its position was
 * never part of those counts.
 *
 * Pure: no `@supabase`, no `server-only` (the public contract imports it).
 */

import type { Standing } from '@/lib/engine';

import { eliminationTierKey } from './elimination-tier';
import { placementSeedsForStageData, planPropagation, resolveStageRanking } from './propagate';
import { finalRankingRuleOf } from './ranking-text';
import { buildStageStandings, countOutstanding } from './results';
import { swissStageComplete } from './swiss';
import { unresolvedTies } from './tie-prompt';
import type { TieResolutionRecord } from './tie-resolution-records';
import type { MatchRecord, StageRecord } from './types';

export interface OverallPlace {
  /** 1-based; a band's first place. */
  place: number;
  teamId: string;
  /** Last place of a tied band (e.g. 12 for 「第 9–12 名」), `null` when not tied. */
  bandEnd: number | null;
}

export interface OverallPlacements {
  rule: 'bands-v1';
  /** Every needed stage is finished and its advancement submitted. */
  complete: boolean;
  places: OverallPlace[];
  hasPendingTieResolution: boolean;
  /** Disqualified teams of this division, sorted by name; they have no place. */
  disqualified: string[];
}

export interface OverallInput {
  /** One division's stages. */
  stages: readonly StageRecord[];
  matches: readonly MatchRecord[];
  entries: readonly { stageId: string; teamId: string; groupNo: number | null; seedInStage: number | null }[];
  teams: readonly { id: string; name: string; teamNo: number; seed?: number | null }[];
  manualRankings?: readonly ManualRankingRecord[];
  tieResolutions?: readonly TieResolutionRecord[];
  /** Teams whose adjustment kind is `disqualified` (any stage); other divisions' ids are ignored. */
  disqualifiedTeamIds?: ReadonlySet<string>;
}

/** Ordered bands of team ids. */
type Bands = string[][];

/** Competition ranking with an optional offset for places already assigned. */
export function numberOverallBands(sizes: readonly number[], offset = 0) {
  let position = offset;
  return sizes.map((size) => {
    const place = position + 1;
    position += size;
    return { place, bandEnd: size > 1 ? position : null };
  });
}

function bandsFromKeys(rows: readonly { teamId: string; key: string }[]): Bands {
  const bands: Bands = [];
  const indexOf = new Map<string, number>();
  for (const row of rows) {
    const index = indexOf.get(row.key);
    if (index === undefined) {
      indexOf.set(row.key, bands.length);
      bands.push([row.teamId]);
    } else {
      bands[index]!.push(row.teamId);
    }
  }
  return bands;
}

/** `null` when the division's last stage does not ask for overall placements. */
export function deriveOverallPlacements(input: OverallInput): OverallPlacements | null {
  const ordered = [...input.stages].sort((x, y) => x.stageOrder - y.stageOrder);
  const last = ordered.at(-1);
  if (last === undefined || finalRankingRuleOf(last.config) !== 'bands-v1') return null;

  const seedsByStage = placementSeedsForStageData(input.entries, input.teams);
  const voided = new Set(planPropagation(ordered, input.matches, seedsByStage).voided);
  const names = new Map(input.teams.map((team) => [team.id, team.name]));
  const byName = (x: string, y: string) => {
    const nx = names.get(x) ?? x;
    const ny = names.get(y) ?? y;
    return nx < ny ? -1 : nx > ny ? 1 : x < y ? -1 : x > y ? 1 : 0;
  };

  const matchesOf = (stage: StageRecord) => input.matches.filter((match) => match.stageId === stage.id);
  const entrantsOf = (stage: StageRecord): Set<string> => {
    const ids = new Set(input.entries.filter((entry) => entry.stageId === stage.id).map((entry) => entry.teamId));
    for (const match of matchesOf(stage)) {
      for (const teamId of [match.teamAId, match.teamBId]) {
        if (teamId !== null && names.has(teamId)) ids.add(teamId);
      }
    }
    return ids;
  };

  const pendingLastTeamIds = new Set<string>();

  /** A stage's teams in bands, best first, or `null` while it is unfinished. */
  const stageBands = (stage: StageRecord): Bands | null => {
    const stageMatches = matchesOf(stage);
    if (stageMatches.length === 0 || countOutstanding(stageMatches, voided) > 0) return null;
    if (stage.format === 'swiss' && !swissStageComplete(stage, stageMatches)) return null;

    if (stage.format === 'single_elim' || stage.format === 'double_elim' || stage.format === 'group_double_elim') {
      const ranking = resolveStageRanking(stage, stageMatches, seedsByStage.get(stage.id));
      if (ranking === null) return null;
      return bandsFromKeys(ranking.map((entry) => ({
        teamId: entry.teamId,
        key: eliminationTierKey(entry, ranking, stage.format === 'group_double_elim'),
      })));
    }

    const standings = buildStageStandings({
      stage,
      matches: stageMatches,
      teams: input.teams.map((team) => ({ id: team.id, name: team.name, seed: team.seed ?? null })),
      entries: input.entries.filter((entry) => entry.stageId === stage.id),
      voided,
      tieResolutions: input.tieResolutions,
      manualRankings: input.manualRankings ?? [],
    });
    if (stage.id === last.id && (stage.format === 'round_robin' || stage.format === 'swiss')) {
      for (const table of standings.tables) {
        for (const tie of unresolvedTies(table, true, stage.format !== 'swiss' || swissStageComplete(stage, stageMatches))) {
          tie.teamIds.forEach((teamId) => pendingLastTeamIds.add(teamId));
        }
      }
    }
    // Every group's Nth shares a band; bands follow the rank.
    const rows: { teamId: string; rank: number }[] = standings.tables.flatMap((table) =>
      table.standings.map((row: Standing) => ({ teamId: row.teamId, rank: row.rank })));
    rows.sort((x, y) => x.rank - y.rank);
    return bandsFromKeys(rows.map((row) => ({ teamId: row.teamId, key: `rank${row.rank}` })));
  };

  /**
   * How many teams a stage has or will have: its known entrants, or, while
   * nobody has entered it yet, what the stage before it sends on.
   */
  const sizeOf = (index: number): number => {
    const known = entrantsOf(ordered[index]!).size;
    if (index === 0 || known > 0) return known;
    return ordered[index - 1]!.config.advanceCount ?? 0;
  };

  const disqualifiedIds = input.disqualifiedTeamIds ?? new Set<string>();
  const numberedBands: { size: number; teams: string[] }[] = [];
  let complete = true;
  const placeBand = (band: readonly string[]) => {
    const sorted = band.filter((teamId) => !disqualifiedIds.has(teamId)).sort(byName);
    numberedBands.push({ size: sorted.length, teams: sorted });
  };

  // The last stage places all of its entrants.
  const lastBands = stageBands(last);
  if (lastBands === null) {
    complete = false;
    numberedBands.push({ size: sizeOf(ordered.length - 1), teams: [] });
  } else {
    lastBands.forEach(placeBand);
  }

  // Earlier stages, latest first, place the teams they eliminated.
  for (let index = ordered.length - 2; index >= 0; index -= 1) {
    const stage = ordered[index]!;
    const next = ordered[index + 1]!;
    const advanced = new Set(input.entries.filter((entry) => entry.stageId === next.id).map((entry) => entry.teamId));
    const bands = stageBands(stage);
    if (bands === null || advanced.size === 0) {
      // Unfinished, or advancement not submitted: these places are pending.
      complete = false;
      numberedBands.push({ size: Math.max(0, sizeOf(index) - (advanced.size || sizeOf(index + 1))), teams: [] });
      continue;
    }
    for (const band of bands) {
      const eliminated = band.filter((teamId) => !advanced.has(teamId));
      if (eliminated.length > 0) placeBand(eliminated);
    }
  }

  const numbers = numberOverallBands(numberedBands.map(({ size }) => size));
  const places = numberedBands.flatMap(({ teams }, index): OverallPlace[] =>
    teams.map((teamId) => ({ teamId, ...numbers[index] })),
  );
  const disqualified = [...disqualifiedIds].filter((teamId) => names.has(teamId)).sort(byName);

  const hasPendingTieResolution = complete && places.some((place) => place.place <= 3 && pendingLastTeamIds.has(place.teamId));
  return { rule: 'bands-v1', complete, places, disqualified, hasPendingTieResolution };
}

/** 「第 9–12 名（並列）」 or 「第 3 名」. */
export function overallPlaceLabel(place: OverallPlace): string {
  return place.bandEnd === null ? `第 ${place.place} 名` : `第 ${place.place}–${place.bandEnd} 名（並列）`;
}
