/**
 * One section per stage, in the shape that stage's format is read in.
 *
 * A bracket page is three different drawings wearing one title. An elimination
 * stage is a tree and has to be traced; a round-robin group is a cross table and
 * has to be scanned in two directions; a Swiss stage has no shape at all until
 * its rounds are drawn, and its length is the thing a director needs to see. So
 * the page does not have "a view" — it has a view per format, and this module
 * decides which one a stage gets and fills it in.
 *
 * Everything here is derived on the server from rows that were already read for
 * the page. Built once and handed down, so the three views cannot disagree about
 * what a team is called or who won.
 */

import type { BracketMatchNode, BracketSide } from '@/components/BracketTree';
import { isBracketKey, parseBracketKey } from '@/lib/stages/bracket';
import { describeStageMatchKey, groupLetter } from '@/lib/stages/labels';
import { clockFromTimestamp } from '@/lib/stages/mapping';
import { resolveStage, resolveStagePlacements } from '@/lib/stages/propagate';
import { derivePlaceholderLabels, formatScheduledTime, isUnplayed, matchRef } from '@/lib/stages/schedule';
import { availabilityOf, priorStageFor } from '@/lib/stages/scoring';
import { hasSwissReservationShape } from '@/lib/stages/swiss';
import type { StatusKey } from '@/lib/ui/status';
import { overdueWindow, startTiming, type OverdueWindow, type StartTiming, type StartTimingInput } from '@/lib/ui/start-timing';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { Placement, PlacementSeed } from '@/lib/engine';
import { roundRobinCycles } from './round-robin-cycle-model';

const DELETED_TEAM = '（已刪除的隊伍）';
const UNDECIDED = '待定';
const BYE = '輪空';
/** A fixture the stage ended before it was needed. Nobody plays it. */
const VOID = '不用打';

/**
 * The match whose winner flows into the visible first-place terminal.
 *
 * A decided placement carries its authoritative `decidedBy` key. Before the
 * stage is decided, the endpoint follows the last still-playable grand final;
 * without one it follows the winners-side final. This keeps a reset GF2 visible
 * while it may still be needed and moves the endpoint back to GF1 when GF2 is
 * voided.
 */
export function championshipSourceKey(
  keys: readonly string[],
  voided: ReadonlySet<string>,
  decidedBy: string | null,
): string | null {
  const present = new Set(keys);
  if (decidedBy !== null && present.has(decidedBy) && !voided.has(decidedBy)) {
    return decidedBy;
  }

  const positioned = keys.flatMap((key) => {
    const position = parseBracketKey(key);
    return position === null || voided.has(key) ? [] : [{ key, position }];
  });
  const lastOf = (region: 'grand_final' | 'winners'): string | null =>
    positioned
      .filter((entry) => entry.position.region === region)
      .sort(
        (left, right) =>
          right.position.round - left.position.round ||
          left.position.index - right.position.index,
      )[0]?.key ?? null;

  return lastOf('grand_final') ?? lastOf('winners');
}

/** Which entrant is standing in a slot, in a form that can be compared. */
export interface Entrant {
  /**
   * A team id, or `adv:2` for a qualifier nobody has become yet.
   *
   * Placeholders need an identity as much as teams do — a cross table drawn for
   * a stage that has not been qualified into still has rows and columns, and
   * they have to line up with each other.
   */
  id: string;
  name: string;
}

interface Resolved {
  actualClock: string | null;
  timing: StartTiming;
  overdueWindow: OverdueWindow | null;
  a: Entrant | null;
  b: Entrant | null;
  /** Nobody plays this one: whoever is present advances. */
  walkover: boolean;
  scoreA: number | null;
  scoreB: number | null;
  /** The entrant that came through, by whatever route. `null` while undecided. */
  winner: Entrant | null;
}

export interface SectionInput {
  stages: readonly StageRecord[];
  matches: readonly MatchRecord[];
  teamNames: ReadonlyMap<string, string>;
  /** Roster order, so a cross table's axes are in the order the teams are listed. */
  teamOrder: readonly string[];
  placementSeedsByStage?: ReadonlyMap<string, readonly PlacementSeed[]>;
}

/**
 * Both sides of a match, with the placeholder draw filled in.
 *
 * A null team column means one of three things and they must not be conflated: a
 * place in an earlier stage nobody has finished in yet, a bracket slot whose
 * feeding match has not been played, or the empty side of a walkover. The first
 * is recovered by re-running the draw (`derivePlaceholderLabels`); the third is
 * identified by the match carrying neither a court nor a time.
 */
function resolveMatches(
  input: SectionInput,
  placeholders: ReadonlyMap<string, { a: string | null; b: string | null }>,
  voided: ReadonlySet<string>,
  now: Date | null,
): Map<string, Resolved> {
  const stagesById = new Map(input.stages.map((stage) => [stage.id, stage]));
  const matchesByStage = new Map<string, MatchRecord[]>();
  for (const match of input.matches) {
    const stageMatches = matchesByStage.get(match.stageId) ?? [];
    stageMatches.push(match);
    matchesByStage.set(match.stageId, stageMatches);
  }
  const resolved = new Map<string, Resolved>();

  for (const match of input.matches) {
    const slots = placeholders.get(matchRef(match.stageId, match.matchKey));

    const entrant = (teamId: string | null, placeholder: string | null): Entrant | null => {
      if (teamId !== null) {
        return { id: teamId, name: input.teamNames.get(teamId) ?? DELETED_TEAM };
      }

      // The placeholder label carries the rank; the draw that produced it is the
      // only place the `adv:` id still exists, so the label is the identity.
      return placeholder === null ? null : { id: `adv:${placeholder}`, name: placeholder };
    };

    const a = entrant(match.teamAId, slots?.a ?? null);
    const b = entrant(match.teamBId, slots?.b ?? null);
    const walkover = isUnplayed(match);
    const availability = availabilityOf({
      match,
      stageMatches: matchesByStage.get(match.stageId) ?? [],
      placeholders,
      priorStage: priorStageFor(input.stages, input.matches, stagesById.get(match.stageId)),
      voided,
    });

    const winner = walkover
      ? // A walkover has exactly one side; whoever it is goes through.
        (a !== null && b === null ? a : b !== null && a === null ? b : null)
      : match.scoreA === null || match.scoreB === null || match.scoreA === match.scoreB
        ? null
        : match.scoreA > match.scoreB
          ? a
          : b;

    const timingInput: StartTimingInput = {
      status: match.status,
      scheduledAt: match.scheduledAt,
      exactTime: match.exactTime,
      actualStartedAt: match.actualStartedAt ?? null,
      startable: availability.kind === 'ready',
      now,
    };

    resolved.set(match.id, {
      a,
      b,
      walkover,
      scoreA: walkover ? null : match.scoreA,
      scoreB: walkover ? null : match.scoreB,
      winner,
      actualClock:
        (match.status === 'playing' || match.status === 'done') && match.actualStartedAt
          ? clockFromTimestamp(match.actualStartedAt)
          : null,
      timing: startTiming(timingInput),
      overdueWindow: overdueWindow(timingInput),
    });
  }

  return resolved;
}

// ---------------------------------------------------------------------------
// Elimination
// ---------------------------------------------------------------------------

/**
 * The route the leader has taken, as a set of match keys.
 *
 * The whole crimson budget of the page goes on this, so it has to mean something
 * before the tournament is over as well as after. It is anchored on the deepest
 * match somebody has actually *played*: the team that won it is the one furthest
 * through the draw, and every match they have come through — walkovers included
 * — is a step on the same route. Once the final has been played that is exactly
 * the champion's path; before then it is the path a spectator is already
 * tracing.
 *
 * The anchor deliberately ignores walkovers. At 11 teams five of the entrants
 * get a bye into round 2, so before a ball is thrown five different teams are
 * equally "furthest through the draw" and picking one of them would be drawing a
 * crimson line through an arbitrary name. Nothing is highlighted until a result
 * exists to highlight — and a stage drawn against placeholders has no team ids
 * at all, so nothing is highlighted there either, which is right: nobody has
 * walked anything yet.
 *
 * Once rank 1 is authoritative, that team becomes the anchor directly. A
 * placement match may share the final's global round or finish later, but its
 * winner is never the champion and must not steal the crimson route.
 */
function leaderPath(
  matches: readonly MatchRecord[],
  resolved: ReadonlyMap<string, Resolved>,
  decidedChampionId: string | null,
): Set<string> {
  if (decidedChampionId !== null) {
    return new Set(
      matches
        .filter((match) => resolved.get(match.id)?.winner?.id === decidedChampionId)
        .map((match) => match.matchKey),
    );
  }

  let best: { match: MatchRecord; winner: Entrant } | null = null;

  for (const match of matches) {
    const entry = resolved.get(match.id);

    if (!entry?.winner) continue;
    // A free pass is not evidence of who is ahead — see the note above.
    if (entry.walkover) continue;
    // A placeholder cannot be traced: it is a rank, not a team.
    if (entry.winner.id.startsWith('adv:')) continue;

    if (best === null || match.roundNo > best.match.roundNo) {
      best = { match, winner: entry.winner };
    }
  }

  if (best === null) return new Set();

  const leader = best.winner.id;

  return new Set(
    matches
      .filter((match) => resolved.get(match.id)?.winner?.id === leader)
      .map((match) => match.matchKey),
  );
}

function bracketSide(
  entrant: Entrant | null,
  score: number | null,
  won: boolean,
  walkover: boolean,
): BracketSide {
  if (entrant !== null) {
    const pending = entrant.id.startsWith('adv:');
    return { name: entrant.name, ...(pending ? {} : { teamId: entrant.id }), score, won, empty: false, pending };
  }

  // 輪空 and 待定 are different facts. One says nobody is coming; the other says
  // the match that decides it has not been played.
  return { name: walkover ? BYE : UNDECIDED, score: null, won: false, empty: true };
}

/** Both sides of a match that will never be played. */
const VOID_SIDE: BracketSide = { name: VOID, score: null, won: false, empty: true };

/** Presentation only: never changes winners, propagation, or the stored match. */
function matchDisplay(match: MatchRecord, entry: Resolved, voided = false) {
  const status: StatusKey = voided ? 'nop' : entry.walkover ? 'bye'
    : match.status === 'playing' ? 'live' : match.status === 'done' ? 'done'
      : entry.a === null || entry.b === null || entry.a.id.startsWith('adv:') || entry.b.id.startsWith('adv:') ? 'wait' : 'sched';
  return {
    status,
    time: formatScheduledTime(match) ?? undefined,
    court: match.courtNo === null ? undefined : `場地 ${match.courtNo}`,
    actualClock: entry.actualClock,
    timing: entry.timing,
    overdueWindow: entry.overdueWindow,
  };
}

// ---------------------------------------------------------------------------
// Round robin
// ---------------------------------------------------------------------------

export type CrossOutcome = 'win' | 'loss' | 'draw' | 'walkover' | 'pending';

export interface CrossCell {
  actualClock: string | null;
  timing: StartTiming;
  overdueWindow: OverdueWindow | null;
  /** `13 : 7`, `輪空`, or `—` for a fixture not yet played. */
  text: string;
  outcome: CrossOutcome;
  matchNo: number | null;
  /** Display state is separate from the existing result projection. */
  status?: 'done' | 'live' | 'sched' | 'nop';
  time?: string;
  court?: string;
}

export interface CrossTable {
  groupNo: number;
  /** `A`, `B`, … */
  label: string;
  entrants: Entrant[];
  /** `cells[rowId]?.[columnId]`. Absent where the pairing does not exist. */
  cells: Map<string, Map<string, CrossCell>>;
  /** Organizer print keeps one grid per cycle. Public consumers use cells. */
  cycleCells?: Map<string, Map<string, CrossCell>>[];
}

// ---------------------------------------------------------------------------
// Swiss
// ---------------------------------------------------------------------------

export interface SwissPairing {
  actualClock: string | null;
  timing: StartTiming;
  overdueWindow: OverdueWindow | null;
  id: string;
  label: string;
  matchNo: number | null;
  teamA: string;
  teamB: string;
  /** `13 : 7`, `輪空`, or `未開始`. */
  result: string;
  walkover: boolean;
  status?: StatusKey;
  time?: string;
  court?: string;
  scoreA?: number | null;
  scoreB?: number | null;
  wonA?: boolean;
  wonB?: boolean;
}

export interface SwissRound {
  roundNo: number;
  /** True for a round the draw has not reached yet: it depends on the last one. */
  pending: boolean;
  pairings: SwissPairing[];
}

export interface GroupPlacementRow {
  rank: number;
  rankLabel: string;
  team: Entrant | null;
  source: string;
  advances: boolean;
}

export interface GroupEliminationBracket {
  groupNo: number;
  label: string;
  entrantCount: number;
  nodes: BracketMatchNode[];
  placements: GroupPlacementRow[];
  advanceCount: number;
  champion: Entrant | null;
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

export type StageSection =
  | {
      kind: 'elimination';
      stage: StageRecord;
      nodes: BracketMatchNode[];
      decided: boolean;
      /** The stage's winner, once the draw has produced one. */
      champion: Entrant | null;
      /** Match whose winner feeds the visible first-place endpoint. */
      championSourceKey: string | null;
    }
  | { kind: 'round_robin'; stage: StageRecord; tables: CrossTable[] }
  | { kind: 'group_double_elim'; stage: StageRecord; groups: GroupEliminationBracket[] }
  | { kind: 'swiss'; stage: StageRecord; rounds: SwissRound[] }
  /** A stage whose draw has not been generated. Every format can be in this state. */
  | { kind: 'empty'; stage: StageRecord };

function eliminationSection(
  stage: StageRecord,
  matches: readonly MatchRecord[],
  allStages: readonly StageRecord[],
  allMatches: readonly MatchRecord[],
  allVoidedRefs: ReadonlySet<string>,
  resolved: ReadonlyMap<string, Resolved>,
  teamNames: ReadonlyMap<string, string>,
  placeholders: ReadonlyMap<string, { a: string | null; b: string | null }>,
  placementSeeds: readonly PlacementSeed[],
): StageSection {
  // A stage can hold rows from a format it used to be; only keys this draw
  // understands can be placed on a tree.
  const bracket = matches.filter((match) => isBracketKey(match.matchKey));

  if (bracket.length === 0) return { kind: 'empty', stage };

  /*
   * Which fixtures the results have made unnecessary, and who has won the stage
   * — both from the same functions the scoring page and the engine use. Under
   * `grandFinal: 'reset'` a game-one win by the winners'-bracket champion ends
   * the stage, and 待定 on `de:gf:2` would then be the page contradicting the
   * scoring page about whether the tournament is over.
   */
  const voided = resolveStage(stage, matches, placementSeeds).voided;
  const placements = resolveStagePlacements(stage, matches, placementSeeds);
  const first = placements?.placements.find((placement) => placement.rank === 1);
  const path = leaderPath(bracket, resolved, first?.teamId ?? null);

  const nodes: BracketMatchNode[] = bracket.map((match) => {
    const entry = resolved.get(match.id)!;
    const wonA = entry.winner !== null && entry.a !== null && entry.winner.id === entry.a.id;
    const wonB = entry.winner !== null && entry.b !== null && entry.winner.id === entry.b.id;
    const isVoid = voided.has(match.matchKey);
    return {
      key: match.matchKey,
      a: isVoid ? VOID_SIDE : bracketSide(entry.a, entry.scoreA, wonA, entry.walkover),
      b: isVoid ? VOID_SIDE : bracketSide(entry.b, entry.scoreB, wonB, entry.walkover),
      matchNo: match.matchNo,
      conditional: match.conditional,
      voided: isVoid,
      highlighted: !isVoid && path.has(match.matchKey),
      ...matchDisplay(match, entry, isVoid),
    };
  });

  return {
    kind: 'elimination',
    stage,
    nodes,
    decided: path.size > 0,
    champion:
      first?.teamId == null
        ? null
        : { id: first.teamId, name: teamNames.get(first.teamId) ?? DELETED_TEAM },
    championSourceKey: championshipSourceKey(
      bracket.map((match) => match.matchKey),
      voided,
      first?.decidedBy ?? null,
    ),
  };
}

function placementSource(
  placement: Placement,
  stages: readonly StageRecord[],
  stageId: string,
): string {
  if (placement.rank === 1) return '勝部冠軍';
  if (placement.rank === 2) return '敗部冠軍';
  if (placement.decidedBy === null) return '等待比賽結果';

  const losersRound = /^gde:g\d+:lb:r(\d+):m\d+$/.exec(placement.decidedBy);
  if (losersRound) {
    return `敗部第 ${losersRound[1]} 輪敗者`;
  }

  return describeStageMatchKey(placement.decidedBy, stages, stageId).replace(/^[A-Z0-9]+ 組\s*/, '');
}

function groupedEliminationSection(
  stage: StageRecord,
  matches: readonly MatchRecord[],
  allStages: readonly StageRecord[],
  allMatches: readonly MatchRecord[],
  allVoidedRefs: ReadonlySet<string>,
  resolved: ReadonlyMap<string, Resolved>,
  teamNames: ReadonlyMap<string, string>,
  placeholders: ReadonlyMap<string, { a: string | null; b: string | null }>,
  placementSeeds: readonly PlacementSeed[],
): StageSection {
  const bracketMatches = matches.filter((match) => isBracketKey(match.matchKey));
  if (bracketMatches.length === 0) return { kind: 'empty', stage };

  const voided = resolveStage(stage, matches, placementSeeds).voided;
  const placements = resolveStagePlacements(stage, matches, placementSeeds)?.placements ?? [];
  const byGroup = new Map<number, MatchRecord[]>();
  for (const match of bracketMatches) {
    const groupNo = parseBracketKey(match.matchKey)?.group ?? match.groupNo ?? 1;
    const groupMatches = byGroup.get(groupNo) ?? [];
    groupMatches.push(match);
    byGroup.set(groupNo, groupMatches);
  }

  const groupCount = Math.max(stage.config.groupCount ?? 2, ...byGroup.keys());
  const advanceCount = stage.config.advanceCount ?? 0;
  const advancePerGroup = Math.floor(advanceCount / Math.max(1, stage.config.groupCount ?? groupCount));

  const groups: GroupEliminationBracket[] = Array.from({ length: groupCount }, (_unused, index) => {
    const groupNo = index + 1;
    const groupMatches = byGroup.get(groupNo) ?? [];
    const groupPlacements = placements.filter((placement) => placement.group === groupNo);
    const first = groupPlacements.find((placement) => placement.rank === 1);
    const path = leaderPath(groupMatches, resolved, first?.teamId ?? null);
    const groupNodes: BracketMatchNode[] = groupMatches.map((match) => {
      const entry = resolved.get(match.id)!;
      const wonA = entry.winner !== null && entry.a !== null && entry.winner.id === entry.a.id;
      const wonB = entry.winner !== null && entry.b !== null && entry.winner.id === entry.b.id;
      const isVoid = voided.has(match.matchKey);
      return {
        key: match.matchKey,
        a: isVoid ? VOID_SIDE : bracketSide(entry.a, entry.scoreA, wonA, entry.walkover),
        b: isVoid ? VOID_SIDE : bracketSide(entry.b, entry.scoreB, wonB, entry.walkover),
        matchNo: match.matchNo,
        conditional: match.conditional,
        voided: isVoid,
        highlighted: !isVoid && path.has(match.matchKey),
        ...matchDisplay(match, entry, isVoid),
      };
    });

    const rankCounts = new Map<number, number>();
    for (const placement of groupPlacements) {
      rankCounts.set(placement.rank, (rankCounts.get(placement.rank) ?? 0) + 1);
    }
    const rows = groupPlacements
      .slice()
      .sort((left, right) => left.rank - right.rank || (left.teamId ?? '').localeCompare(right.teamId ?? ''))
      .map((placement): GroupPlacementRow => ({
        rank: placement.rank,
        rankLabel: (rankCounts.get(placement.rank) ?? 0) > 1
          ? `並列第 ${placement.rank} 名`
          : `第 ${placement.rank} 名`,
        team: placement.teamId === null
          ? null
          : { id: placement.teamId, name: teamNames.get(placement.teamId) ?? DELETED_TEAM },
        source: placementSource(placement, allStages, stage.id),
        advances: placement.rank <= advancePerGroup,
      }));

    return {
      groupNo,
      label: groupLetter(allStages, stage.id, groupNo),
      // Everyone enters in winners' round 1; later slots are "#N勝隊" placeholders.
      entrantCount: new Set(groupMatches.filter((match) => /:wb:r1:/.test(match.matchKey)).flatMap((match) => {
        const entry = resolved.get(match.id);
        return [entry?.a?.id, entry?.b?.id].filter((id): id is string => id !== undefined);
      })).size,
      nodes: groupNodes,
      placements: rows,
      advanceCount: advancePerGroup,
      champion: first?.teamId == null
        ? null
        : { id: first.teamId, name: teamNames.get(first.teamId) ?? DELETED_TEAM },
    };
  });

  return { kind: 'group_double_elim', stage, groups };
}

function scoreText(scoreA: number | null, scoreB: number | null): string | null {
  return scoreA === null || scoreB === null ? null : `${scoreA} : ${scoreB}`;
}

function roundRobinSection(
  stage: StageRecord,
  matches: readonly MatchRecord[],
  resolved: ReadonlyMap<string, Resolved>,
  teamOrder: readonly string[],
  stages: readonly StageRecord[],
  includeRoundRobinCycles: boolean,
): StageSection {
  if (matches.length === 0) return { kind: 'empty', stage };

  const cycles = includeRoundRobinCycles ? roundRobinCycles(stage, matches) : undefined;
  const rank = new Map(teamOrder.map((id, index) => [id, index]));
  const groups = new Map<number, MatchRecord[]>();

  for (const match of matches) {
    const groupNo = match.groupNo ?? 1;
    const list = groups.get(groupNo);

    if (list) list.push(match);
    else groups.set(groupNo, [match]);
  }

  const tables: CrossTable[] = [...groups.entries()]
    .sort(([x], [y]) => x - y)
    .map(([groupNo, groupMatches]) => {
      const entrants = new Map<string, Entrant>();
      const cells = new Map<string, Map<string, CrossCell>>();

      const cycleCells = cycles && Array.from({ length: cycles.cycleCount }, () => new Map<string, Map<string, CrossCell>>());

      const put = (grid: CrossTable['cells'], row: Entrant, column: Entrant, cell: CrossCell): void => {
        const byColumn = grid.get(row.id) ?? new Map<string, CrossCell>();
        byColumn.set(column.id, cell);
        grid.set(row.id, byColumn);
      };

      for (const match of groupMatches) {
        const cycle = cycles?.byMatchId.get(match.id);
        const cycleGrid = cycle === undefined ? undefined : cycleCells?.[cycle - 1];
        const putCell = (row: Entrant, column: Entrant, cell: CrossCell) => {
          put(cells, row, column, cell);
          if (cycleGrid) put(cycleGrid, row, column, cell);
        };
        const entry = resolved.get(match.id)!;
        const display: Pick<CrossCell, 'status' | 'time' | 'court' | 'actualClock' | 'timing' | 'overdueWindow'> = {
          status: (entry.walkover ? 'nop' : match.status === 'playing' ? 'live' : match.status === 'done' ? 'done' : 'sched'),
          time: formatScheduledTime(match) ?? undefined,
          court: match.courtNo === null ? undefined : `場地 ${match.courtNo}`,
          actualClock: entry.actualClock,
          timing: entry.timing,
          overdueWindow: entry.overdueWindow,
        };

        for (const side of [entry.a, entry.b]) {
          if (side !== null && !entrants.has(side.id)) entrants.set(side.id, side);
        }

        if (entry.a === null || entry.b === null) continue;

        if (entry.walkover) {
          putCell(entry.a, entry.b, { text: BYE, outcome: 'walkover', matchNo: match.matchNo, ...display });
          putCell(entry.b, entry.a, { text: BYE, outcome: 'walkover', matchNo: match.matchNo, ...display });
          continue;
        }

        const text = scoreText(entry.scoreA, entry.scoreB);

        if (text === null) {
          putCell(entry.a, entry.b, { text: '—', outcome: 'pending', matchNo: match.matchNo, ...display });
          putCell(entry.b, entry.a, { text: '—', outcome: 'pending', matchNo: match.matchNo, ...display });
          continue;
        }

        const outcomeFor = (side: Entrant | null): CrossOutcome =>
          entry.winner === null ? 'draw' : entry.winner.id === side?.id ? 'win' : 'loss';

        putCell(entry.a, entry.b, { text, outcome: outcomeFor(entry.a), matchNo: match.matchNo, ...display });
        putCell(entry.b, entry.a, {
          text: `${entry.scoreB} : ${entry.scoreA}`,
          outcome: outcomeFor(entry.b),
          matchNo: match.matchNo,
          ...display,
        });
      }

      return {
        groupNo,
        label: groupLetter(stages, stage.id, groupNo),
        // Roster order for teams; placeholders keep the order the draw named
        // them in, after every real team.
        entrants: [...entrants.values()].sort(
          (x, y) =>
            (rank.get(x.id) ?? Number.MAX_SAFE_INTEGER) -
              (rank.get(y.id) ?? Number.MAX_SAFE_INTEGER) || x.name.localeCompare(y.name, 'zh-Hant'),
        ),
        cells,
        ...(cycleCells ? { cycleCells } : {}),
      };
    });

  return { kind: 'round_robin', stage, tables };
}

const SWISS_KEY = /^swiss:r(\d+):m\d+$/;

function swissSection(
  stage: StageRecord,
  matches: readonly MatchRecord[],
  resolved: ReadonlyMap<string, Resolved>,
): StageSection {
  const drawn = new Map<number, SwissPairing[]>();

  for (const match of matches) {
    const parsed = SWISS_KEY.exec(match.matchKey);

    if (!parsed || hasSwissReservationShape(match)) continue;

    const entry = resolved.get(match.id)!;
    const roundNo = Number(parsed[1]);
    const list = drawn.get(roundNo) ?? [];

    list.push({
      id: match.id,
      label: describeStageMatchKey(match.matchKey, [stage], stage.id),
      matchNo: match.matchNo,
      teamA: entry.a?.name ?? (entry.walkover ? BYE : UNDECIDED),
      teamB: entry.b?.name ?? (entry.walkover ? BYE : UNDECIDED),
      result: entry.walkover ? '輪空，直接晉級' : (scoreText(entry.scoreA, entry.scoreB) ?? '未開始'),
      walkover: entry.walkover,
      ...matchDisplay(match, entry),
      scoreA: entry.scoreA,
      scoreB: entry.scoreB,
      wonA: entry.winner?.id === entry.a?.id && match.status === 'done',
      wonB: entry.winner?.id === entry.b?.id && match.status === 'done',
    });

    drawn.set(roundNo, list);
  }

  if (drawn.size === 0) return { kind: 'empty', stage };

  const generated = Math.max(...drawn.keys());
  /*
   * Swiss draws one round at a time — a pairing depends on standings that do not
   * exist yet — so the rounds after the last generated one have no fixtures to
   * show. They are still listed: the length of the stage is what a director is
   * planning the day around, and a page that stops at the drawn rounds silently
   * halves it.
   */
  const total = Math.max(stage.config.roundCount ?? generated, generated);

  return {
    kind: 'swiss',
    stage,
    rounds: Array.from({ length: total }, (_unused, index) => {
      const roundNo = index + 1;

      return {
        roundNo,
        pending: !drawn.has(roundNo),
        pairings: (drawn.get(roundNo) ?? []).sort((x, y) => x.label.localeCompare(y.label, 'en')),
      };
    }),
  };
}

/** One section per stage, in running order. */
export function buildStageSections(
  input: SectionInput,
  now: Date | null = null,
  { includeRoundRobinCycles = false }: { includeRoundRobinCycles?: boolean } = {},
): StageSection[] {
  const placeholders = derivePlaceholderLabels(input.stages, input.matches);
  const allVoidedRefs = new Set(
    input.stages.flatMap((stage) => {
      const stageMatches = input.matches.filter((match) => match.stageId === stage.id);
      return [
        ...resolveStage(
          stage,
          stageMatches,
          input.placementSeedsByStage?.get(stage.id),
        ).voided,
      ].map((key) => matchRef(stage.id, key));
    }),
  );
  const resolved = resolveMatches(input, placeholders, allVoidedRefs, now);

  return [...input.stages]
    .sort((x, y) => x.stageOrder - y.stageOrder)
    .map((stage) => {
      const matches = input.matches.filter((match) => match.stageId === stage.id);

      if (matches.length === 0) return { kind: 'empty' as const, stage };

      switch (stage.format) {
        case 'single_elim':
        case 'double_elim':
          return eliminationSection(
            stage,
            matches,
            input.stages,
            input.matches,
            allVoidedRefs,
            resolved,
            input.teamNames,
            placeholders,
            input.placementSeedsByStage?.get(stage.id) ?? [],
          );
        case 'round_robin':
          return roundRobinSection(stage, matches, resolved, input.teamOrder, input.stages, includeRoundRobinCycles);
        case 'swiss':
          return swissSection(stage, matches, resolved);
        case 'group_double_elim':
          return groupedEliminationSection(
            stage,
            matches,
            input.stages,
            input.matches,
            allVoidedRefs,
            resolved,
            input.teamNames,
            placeholders,
            input.placementSeedsByStage?.get(stage.id) ?? [],
          );
      }
    });
}
