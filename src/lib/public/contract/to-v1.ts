import { advancementSubmitted, confirmationGroups, type GroupConfirmationRecord } from '@/lib/stages/group-confirmation';
import { finalConfirmation } from './group-confirmation';
import { matchOutcome } from '@participant/model/outcome';
/**
 * 公開看板快照 → 公開資料契約 v1（`./v1.ts`）。
 *
 * 純函式：沒有資料庫、沒有時鐘、沒有 React。輸入是 `readPublicBoard` 讀到的那一份
 * 快照，輸出是 API 原樣回傳的 JSON。
 *
 * 這裡**不**推導任何排名、晉級或名次規則，只呼叫公開頁（`/p/[slug]`）已經在用的
 * 同一組函式：可信組別過濾（`trustedPublicRows`）、`buildStageStandings`、
 * `resolveStagePlacements`、`publicAdvancement`、`findChampionDecision`、
 * `buildDivisionSummaries`。網站改規則（例如 #19 比序）時，App 看到的結果跟著
 * 一起變，不會出現兩套名次（ADR 0001）。
 *
 * 不輸出的東西（規格 §3.4）：`owner_id`、`schedule_revision`、`published_at`、
 * `is_public`、`end_scores`、`stages.config`、`adv:` 晉級佔位 id。
 *
 * 執行期只能匯入純模組：`contract/` 的匯入閉包不得含 `server-only`、`next`、
 * `@supabase/*`、`react`（`./contract.test.ts` 會檢查）。型別匯入不受限。
 */

import type { PublicBoard } from '../read';
import type { PublicRules } from '../rules';
import {
  findChampionDecision,
  scopePublicDivision,
  trustedPublicDays,
  trustedPublicDivisions,
  trustedPublicRows,
  type PublicDivisionScope,
} from '../board';
import { publicAdvancement } from '../info';
import { adjustmentOf, disqualifiedTeamIdsOf, publicAdvancementAdjustments } from '../advancement-adjustments';
import { awardPlacesByDivision } from '@/lib/divisions/award-places';
import { bracketRoundLabel, lastWinnersRound } from '../bracket-rounds';
import { publicMatchTitleMeta } from '../match-title-meta';
import { buildStageSections } from '@/app/(app)/t/[id]/bracket/model';
import { parseBracketKey } from '@/lib/stages/bracket';
import { describeStageMatchKey, FORMAT_LABELS, groupLetter } from '@/lib/stages/labels';
import {
  placementSeedsForStageData,
  planPropagation,
  resolveStagePlacements,
} from '@/lib/stages/propagate';
import { swissByeScore } from '@/lib/engine/tiebreak-order';
import { cycleOfRound, cycleRounds, isRoundRobinCycleCount, ROUND_ROBIN_CYCLES_ENABLED } from '@/lib/engine/round-robin-cycles';
import { swissStageComplete } from '@/lib/stages/swiss';
import { showsTiePlayoffNotice } from '@/lib/stages/tie-prompt';
import { isEliminationFormat } from '@/lib/stages/result-view';
import { buildStageStandings, classifyMatch, countOutstanding } from '@/lib/stages/results';
import { deriveOverallPlacements } from '@/lib/stages/overall';
import { swissCriterionLabel, decidedByLabel, tiebreakWords } from '@/lib/stages/ranking-text';
import { derivePlaceholderLabels, isUnplayed, matchRef } from '@/lib/stages/schedule';
import { buildDivisionSummaries, buildTournamentSummary, type TournamentSummary } from '@/lib/stages/summary';
import { hasSwissReservationShape } from '@/lib/stages/swiss';
import { isPlaceholderTeamId, type MatchRecord, type StageRecord } from '@/lib/stages/types';
import { teamMembers } from '@/lib/teams/staff';
import { UNIT_CATEGORIES } from '@/lib/tournaments/units';
import { safeMailtoHref, safeRegistrationHref } from '@/lib/rules/public-links';
import type { Division } from '@/lib/divisions/types';

import type {
  PublicBracketPositionV1,
  PublicChampionV1,
  PublicDivisionSummaryV1,
  PublicFinalPlacementsV1,
  PublicMatchV1,
  PublicDivisionV1,
  PublicOverallPlacementsV1,
  PublicRulesV1,
  PublicStageProgressV1,
  PublicStandingsTableV1,
  PublicAdvancementAdjustmentV1,
  PublicTournamentV1,
} from './v1';

/** The parts of a board snapshot the contract reads. `PublicBoard` satisfies it. */
export type PublicBoardSnapshot = Pick<
  PublicBoard,
  'tournament' | 'teams' | 'stages' | 'matches' | 'entries' | 'schedule' | 'readAt' | 'tieResolutions' | 'announcements' | 'advancementOverrides' | 'awardSettings' | 'groupConfirmations' | 'manualRankings'
>;

/**
 * #14: the parts of `readPublicRules` the contract reads. Built from the
 * `get_public_rules_v1` whitelist, so hidden chapters and their data are already
 * gone; this only renames (`entryFee` → `fee`) and drops internal keys.
 */
export type PublicRulesSnapshot = Pick<PublicRules, 'updatedAt' | 'rendered'> & {
  source: Pick<PublicRules['source'], 'registration' | 'awardRule'>;
};

export function rulesV1(rules: PublicRulesSnapshot | null): PublicRulesV1 | null {
  // `content_updated_at` is NOT NULL; a missing value means a payload we do not understand.
  if (rules === null || rules.updatedAt === null) return null;

  const registration = rules.source.registration;
  const awardRule = rules.source.awardRule;

  return {
    updatedAt: rules.updatedAt,
    registration: registration === null
      ? null
      : {
          deadline: registration.deadline,
          // Already validated when parsed; a value that would not make a safe link is not sent.
          url: safeRegistrationHref(registration.url) === null ? null : registration.url,
          fee: registration.entryFee,
          contacts: registration.contacts.map((contact) => ({
            name: contact.name,
            phone: contact.phone,
            email: safeMailtoHref(contact.email) === null ? null : contact.email,
          })),
        },
    awardRule: awardRule === null ? null : awardRule.map((tier) => ({ minTeams: tier.minTeams, places: tier.places })),
    // Named fields only: the internal `key`, `appendix`, `awardRows` and organizer lines stay here.
    chapters: rules.rendered.chapters.map((chapter) => ({
      no: chapter.no,
      title: chapter.title,
      autoLines: [...chapter.autoLines],
      body: chapter.body,
    })),
  };
}

/** #14 division details from the published `divisions` row (not filtered by chapter 七; see v1.ts). */
function divisionDetailsV1(division: Division): Pick<
  PublicDivisionV1,
  'teamCap' | 'playFormat' | 'playFormatCustom' | 'targetDistance'
> {
  const details = division.details;

  if (details === undefined) return { teamCap: null, playFormat: null, playFormatCustom: null, targetDistance: null };

  return {
    teamCap: details.teamCap,
    playFormat: details.playFormat,
    playFormatCustom: details.playFormat === 'custom' ? details.playFormatCustom : null,
    targetDistance:
      details.targetDistanceMin !== null && details.targetDistanceMax !== null
        ? { min: details.targetDistanceMin, max: details.targetDistanceMax }
        : null,
  };
}

/** A team column as the contract may show it: never a placeholder id. */
function publicTeamId(teamId: string | null): string | null {
  return teamId === null || isPlaceholderTeamId(teamId) ? null : teamId;
}

function publicSwissByeScore(match: MatchRecord, stage: StageRecord | undefined): PublicMatchV1['byeScore'] {
  if (stage?.format !== 'swiss') return undefined;
  const score = swissByeScore(stage.config.tiebreakRule, stage.config.pointsToWin, stage.config);
  if (!score) return undefined;
  const shape = classifyMatch(match);
  if (shape.kind !== 'bye' || publicTeamId(shape.winnerTeamId) === null) return undefined;

  return match.teamAId === null ? { a: score.against, b: score.for } : { a: score.for, b: score.against };
}

/**
 * #70: how far one stage has got, from its matches.
 *
 * `complete` uses the same `countOutstanding` the 排名 tab uses for 已完成／暫定,
 * with Swiss completion also requiring the configured final round. A bye, a
 * voided fixture or nothing left to play is not outstanding; an unpaired Swiss
 * slot is. A stage has started once
 * a match that has to be played is playing or done — a bye (often stored as
 * `done`) or a voided fixture does not count, and a Swiss reservation is always
 * `pending`.
 */
export function stageProgress(
  stage: Pick<StageRecord, 'id' | 'format' | 'config'>,
  stageMatches: readonly MatchRecord[],
  voided: ReadonlySet<string>,
): PublicStageProgressV1 {
  if (stageMatches.length === 0) return 'not_started';
  if (countOutstanding(stageMatches, voided) === 0) {
    return stage.format !== 'swiss' || swissStageComplete(stage, stageMatches) ? 'complete' : 'in_progress';
  }

  const started = stageMatches.some((match) =>
    match.status !== 'pending'
    && !voided.has(matchRef(match.stageId, match.matchKey))
    && classifyMatch(match).kind !== 'bye');

  return started ? 'in_progress' : 'not_started';
}

/** Elimination stages and tables of one division, as the 排名 tab computes them. */
function divisionResults(
  scope: PublicDivisionScope,
  adjustments: readonly PublicAdvancementAdjustmentV1[],
  records: readonly GroupConfirmationRecord[],
): {
  voided: Set<string>;
  progress: Map<string, PublicStageProgressV1>;
  standings: PublicStandingsTableV1[];
  finalPlacements: PublicFinalPlacementsV1[];
} {
  const ordered = [...scope.stages].sort((x, y) => x.stageOrder - y.stageOrder);
  const seedsByStage = placementSeedsForStageData(scope.entries, scope.teams);
  const voided = new Set(planPropagation(ordered, scope.matches, seedsByStage).voided);
  const progress = new Map<string, PublicStageProgressV1>();
  const standings: PublicStandingsTableV1[] = [];
  const finalPlacements: PublicFinalPlacementsV1[] = [];

  for (const stage of ordered) {
    const stageMatches = scope.matches.filter((match) => match.stageId === stage.id);
    const outstanding = countOutstanding(stageMatches, voided);
    progress.set(stage.id, stageProgress(stage, stageMatches, voided));

    const next = ordered.find((entry) => entry.stageOrder > stage.stageOrder) ?? null;
    const nextEntryTeamIds = new Set(
      next === null
        ? []
        : scope.entries.filter((entry) => entry.stageId === next.id).map((entry) => entry.teamId),
    );
    const confirmations = confirmationGroups(stage, { ...scope, groupConfirmations: records });

    if (isEliminationFormat(stage.format)) {
      const placements = stageMatches.length === 0
        ? null
        : resolveStagePlacements(stage, stageMatches, seedsByStage.get(stage.id));

      const groupConfirmations = stage.format === 'group_double_elim'
        ? confirmations.filter(g => g.complete).map(g => ({ groupNo: g.groupNo, confirmation: g.confirmed ? 'confirmed' as const : 'reference' as const })) : [];
      const confirmation = stage.format !== 'group_double_elim'
        ? finalConfirmation(stage, { ...scope, groupConfirmations: records }, placements?.complete === true && outstanding === 0) : undefined;
      finalPlacements.push({
        ...(confirmation === undefined ? {} : { confirmation }),
        ...(groupConfirmations.length > 0 ? { groupConfirmations } : {}),
        stageId: stage.id,
        scope: stage.config.placementScope ?? 2,
        complete: placements?.complete === true,
        outstanding,
        places: placements === null
          ? null
          : placements.placements.map((placement) => ({
              place: placement.rank,
              teamId: publicTeamId(placement.teamId),
              groupNo: placement.group ?? null,
            })),
      });
      continue;
    }

    // A round robin or Swiss stage appears once it has games, as on the page.
    if (stageMatches.length === 0) continue;

    const built = buildStageStandings({
      stage,
      matches: stageMatches,
      teams: scope.teams,
      entries: scope.entries.filter((entry) => entry.stageId === stage.id),
      voided,
      tieResolutions: scope.tieResolutions,
      manualRankings: scope.manualRankings ?? [],
    });

    for (const table of built.tables) {
      const group = confirmations.find(g => g.groupNo === (table.group ?? 0));
      const confirmation = group?.complete ? group.confirmed ? 'confirmed' as const : 'reference' as const : undefined;
      standings.push({
        ...(confirmation === undefined ? {} : { confirmation }),
        stageId: stage.id,
        groupNo: table.group,
        groupLabel: table.group === null ? null : groupLetter(ordered, stage.id, table.group),
        outstanding: table.outstanding,
        provisional: table.outstanding > 0 || (stage.format === 'swiss' && built.provisional),
        guaranteedPlaces: table.slots?.guaranteed ?? null,
        // #330: the same call as the public 排名 page, so web and App agree.
        tiePlayoffNotice: showsTiePlayoffNotice(table, next === null, stage.format !== 'swiss' || !built.provisional, { seedingTies: next !== null && !advancementSubmitted(stage, scope) }),
        tiebreakers: tiebreakWords(built.tiebreakRule, stage.format === 'round_robin' && stage.config.allowDraws === true, stage.format),
        rows: table.standings.map((row) => ({
          rank: row.rank,
          teamId: row.teamId,
          played: row.played,
          won: row.won,
          lost: row.lost,
          ...(stage.format === 'round_robin' && stage.config.allowDraws === true ? { drawn: row.drawn, points: row.points } : {}),
          pointsFor: row.pointsFor,
          pointsAgainst: row.pointsAgainst,
          pointsDiff: row.pointsDiff,
          advancement: publicAdvancement({
            teamId: row.teamId,
            hasNext: next !== null,
            nextEntryTeamIds,
            outstanding: table.outstanding,
            stageProvisional: built.provisional,
            state: table.advancement.get(row.teamId),
            removed: adjustmentOf(adjustments, stage.id, row.teamId) !== undefined,
          }),
          pointsRatio: row.pointsAgainst === 0
            ? null
            : Math.round((row.pointsFor / row.pointsAgainst) * 1000) / 1000,
          decidedBy: decidedByLabel(built.tiebreakRule, row.decidedBy, stage.format, row.tieResolution),
          tieResolution: row.tieResolution ?? null,
          tiebreakValues: row.tiebreakValues === undefined
            ? null
            : row.tiebreakValues.map((entry) => ({
              criterion: entry.code,
              label: swissCriterionLabel(built.tiebreakRule, entry.code),
              value: entry.value,
            })),
        })),
      });
    }
  }

  return { voided, progress, standings, finalPlacements };
}

/**
 * #135: where each elimination match of one division sits on its draw, keyed by
 * `matchRef`. The positions come from `parseBracketKey`, the round names from
 * `bracketRoundLabel` and the crimson route from `buildStageSections` — the same
 * three things the 賽程圖 tab draws with, so the App's tree cannot disagree with
 * the page. Round robin and Swiss matches are not in the map.
 */
function bracketPositions(scope: PublicDivisionScope): Map<string, PublicBracketPositionV1> {
  const positions = new Map<string, PublicBracketPositionV1>();
  const elimination = scope.stages.filter((stage) => isEliminationFormat(stage.format));
  if (elimination.length === 0) return positions;

  const onPath = new Set<string>();
  const sections = buildStageSections({
    stages: scope.stages,
    matches: scope.matches,
    teamNames: new Map(scope.teams.map((team) => [team.id, team.name])),
    teamOrder: scope.teams.map((team) => team.id),
    placementSeedsByStage: placementSeedsForStageData(scope.entries, scope.teams),
  });
  for (const section of sections) {
    const nodes = section.kind === 'elimination'
      ? section.nodes
      : section.kind === 'group_double_elim'
        ? section.groups.flatMap((group) => group.nodes)
        : [];
    for (const node of nodes) {
      if (node.highlighted) onPath.add(matchRef(section.stage.id, node.key));
    }
  }

  for (const stage of elimination) {
    const parsed = scope.matches
      .filter((match) => match.stageId === stage.id)
      .map((match) => ({ match, position: parseBracketKey(match.matchKey) }));
    const lastRound = lastWinnersRound(parsed.map((entry) => entry.position));

    for (const { match, position } of parsed) {
      if (position === null) continue;
      const ref = matchRef(match.stageId, match.matchKey);
      positions.set(ref, {
        region: position.region,
        round: position.round,
        index: position.index,
        group: position.group ?? null,
        roundLabel: bracketRoundLabel(stage.format, position, lastRound),
        onLeaderPath: onPath.has(ref),
      });
    }
  }

  return positions;
}

function summaryOf(divisionId: string | null, summary: TournamentSummary): PublicDivisionSummaryV1 {
  return {
    divisionId,
    tiebreakers: [...summary.tiebreakers],
    tiebreakNote: summary.tiebreakNote,
    estimateNote: summary.estimateNote,
    stages: summary.stages.map((stage) => ({
      stageId: stage.id,
      stageOrder: stage.stageOrder,
      name: stage.name,
      formatLabel: stage.formatLabel,
      formatLine: stage.formatLine,
      items: stage.items.map((item) => ({ label: item.label, value: item.value })),
      grandFinal: stage.grandFinal === null ? null : { ...stage.grandFinal },
      estimated: stage.estimated,
      tiebreakers: stage.tiebreakers === null ? null : [...stage.tiebreakers],
      tiebreakNote: stage.tiebreakNote,
      estimateNote: stage.estimateNote,
    })),
  };
}

function roundRobinCycleInfo(rows: PublicDivisionScope) {
  const byStage = new Map<string, { cycles: number; roundsPerCycle: number }>();
  if (!ROUND_ROBIN_CYCLES_ENABLED) return byStage;

  const matchesByStage = Map.groupBy(rows.matches, (match) => match.stageId);
  const entriesByStage = Map.groupBy(rows.entries, (entry) => entry.stageId);
  for (const stage of rows.stages) {
    // The public reader has already normalized the stored settings with readStageConfig.
    const cycles = stage.config.cycleCount;
    if (stage.format !== 'round_robin' || !isRoundRobinCycleCount(cycles) || cycles === 1) continue;

    const matches = matchesByStage.get(stage.id) ?? [];
    let maxRound = 0;
    for (const { roundNo } of matches) {
      if (Number.isSafeInteger(roundNo) && roundNo > maxRound) maxRound = roundNo;
    }

    const groupSizes = stage.stageOrder === 1
      ? [...Map.groupBy(entriesByStage.get(stage.id) ?? [], (entry) => entry.groupNo ?? 1).values()]
          .map((entries) => entries.length)
      : [...Map.groupBy(matches, (match) => match.groupNo ?? 1).values()]
          .map((group) => new Set(group.flatMap(({ teamAId, teamBId }) =>
            [teamAId, teamBId].filter((id) => id !== null))).size);
    byStage.set(stage.id, { cycles, roundsPerCycle: cycleRounds(cycles, groupSizes, maxRound) });
  }
  return byStage;
}

export function toPublicTournamentV1(
  board: PublicBoardSnapshot,
  rules: PublicRulesSnapshot | null = null,
  introPath: string | null = null,
): PublicTournamentV1 {
  const adjustments = publicAdvancementAdjustments(board.advancementOverrides);
  const divisions = trustedPublicDivisions(board.schedule.divisions);
  const days = trustedPublicDays(board.schedule.days);
  const rows = trustedPublicRows({
    divisions,
    stages: board.stages,
    matches: board.matches,
    teams: board.teams,
    entries: board.entries,
    tieResolutions: board.tieResolutions,
    manualRankings: board.manualRankings,
  });

  const divisionOrderById = new Map(divisions.map((division) => [division.id, division.divisionOrder]));
  const divisionRank = (divisionId: string): number =>
    divisionOrderById.get(divisionId) ?? Number.MAX_SAFE_INTEGER;
  const stages = [...rows.stages].sort(
    (x, y) =>
      divisionRank(x.divisionId) - divisionRank(y.divisionId)
      || x.divisionId.localeCompare(y.divisionId)
      || x.stageOrder - y.stageOrder,
  );
  const stagePosition = new Map(stages.map((stage, index) => [stage.id, index]));
  const cyclesByStage = roundRobinCycleInfo(rows);

  // One scope per division, exactly as the bracket and standings tabs focus one.
  const scopes: { divisionId: string | null; scope: PublicDivisionScope }[] = divisions.length === 0
    ? [{ divisionId: null, scope: rows }]
    : divisions.map((division) => ({
        divisionId: division.id,
        scope: scopePublicDivision({ divisionId: division.id, ...rows }),
      }));
  const perDivision = scopes.map(({ divisionId, scope }) => ({
    divisionId,
    scope,
    ...divisionResults(scope, adjustments, board.groupConfirmations ?? []),
  }));
  const voided = new Set(perDivision.flatMap((division) => [...division.voided]));
  const brackets = new Map(perDivision.flatMap((division) => [...bracketPositions(division.scope)]));
  const progress = new Map(perDivision.flatMap((division) => [...division.progress]));

  const placeholders = derivePlaceholderLabels(rows.stages, rows.matches);
  const labelOf = (match: MatchRecord, stage: StageRecord | undefined): string =>
    stage?.format === 'group_double_elim' || match.groupNo === null
      ? describeStageMatchKey(match.matchKey, rows.stages, match.stageId)
      : `${groupLetter(rows.stages, match.stageId, match.groupNo)} 組 · 第 ${match.roundNo} 輪`;
  const stagesById = new Map(rows.stages.map((stage) => [stage.id, stage]));

  const matches: PublicMatchV1[] = [...rows.matches]
    .sort(
      (x, y) =>
        (stagePosition.get(x.stageId) ?? 0) - (stagePosition.get(y.stageId) ?? 0)
        || x.roundNo - y.roundNo
        || x.matchKey.localeCompare(y.matchKey, 'en', { numeric: true }),
    )
    .map((match) => {
      const ref = matchRef(match.stageId, match.matchKey);
      const slots = placeholders.get(ref);
      const teamAId = publicTeamId(match.teamAId);
      const teamBId = publicTeamId(match.teamBId);
      const stage = stagesById.get(match.stageId);
      const byeScore = publicSwissByeScore(match, stage);
      const cycleInfo = cyclesByStage.get(match.stageId);
      const cycleNo = cycleInfo && Number.isSafeInteger(match.roundNo) && match.roundNo > 0
        ? cycleOfRound(match.roundNo, cycleInfo.roundsPerCycle)
        : undefined;
      const bracket = brackets.get(ref) ?? null;
      const titleMeta = publicMatchTitleMeta(match, stage, rows.stages, bracket);

      return {
        id: match.id,
        stageId: match.stageId,
        matchKey: match.matchKey,
        label: labelOf(match, stage),
        roundNo: match.roundNo,
        ...(cycleNo === undefined ? {} : { cycleNo }),
        groupNo: match.groupNo,
        matchNo: match.matchNo,
        courtNo: match.courtNo,
        teamAId,
        teamBId,
        slotALabel: teamAId === null ? slots?.a ?? null : null,
        slotBLabel: teamBId === null ? slots?.b ?? null : null,
        ...(matchOutcome(match) === 'draw' ? { draw: true as const } : {}),
        ...(byeScore === undefined ? {} : { byeScore }),
        scoreA: match.scoreA,
        scoreB: match.scoreB,
        scheduledAt: match.scheduledAt,
        exactTime: match.exactTime,
        actualStartedAt: match.actualStartedAt ?? null,
        conditional: match.conditional,
        status: match.status,
        bye: isUnplayed(match),
        reserved: hasSwissReservationShape(match),
        voided: voided.has(ref),
        bracket,
        ...(titleMeta === undefined ? {} : { titleMeta }),
      };
    });

  const champions: PublicChampionV1[] = perDivision.map(({ divisionId, scope }) => {
    const decision = findChampionDecision(scope);

    return {
      divisionId,
      stageId: decision?.stageId ?? null,
      teamId: decision === null ? null : publicTeamId(decision.teamId),
    };
  });

  const summaryOptions = {
    resolvedStageIds: new Set((rows.tieResolutions ?? []).map((record) => record.stageId)),
  };
  const summary: PublicDivisionSummaryV1[] = divisions.length === 0
    ? [summaryOf(null, buildTournamentSummary(rows.stages, summaryOptions))]
    : buildDivisionSummaries(divisions, rows.stages, summaryOptions)
        .map((entry) => summaryOf(entry.divisionId, entry));

  // #19: overall placements for divisions whose last stage asks for bands.
  // Disqualified teams come from the public adjustments only (never the
  // organiser's records): the contract carries no reason, operator or time.
  const disqualifiedIds = disqualifiedTeamIdsOf(adjustments);
  const awardPlaces = awardPlacesByDivision(board.awardSettings);
  const overallPlacements: PublicOverallPlacementsV1[] = perDivision.flatMap(({ divisionId, scope }) => {
    const overall = deriveOverallPlacements({ ...scope, disqualifiedTeamIds: disqualifiedIds });
    const last = [...scope.stages].sort((a, b) => b.stageOrder - a.stageOrder)[0];
    const confirmation = last ? finalConfirmation(last, { ...scope, groupConfirmations: board.groupConfirmations }, overall?.complete === true) : undefined;
    return overall === null
      ? []
      : [{
          ...(confirmation === undefined ? {} : { confirmation }),
          divisionId,
          rule: overall.rule,
          complete: overall.complete,
          hasPendingTieResolution: overall.hasPendingTieResolution,
          places: overall.places.flatMap((place) => {
            const teamId = publicTeamId(place.teamId);
            return teamId === null ? [] : [{ place: place.place, teamId, bandEnd: place.bandEnd }];
          }),
          // 頒獎名額 X of this division, `null` when not set (and for a tournament without divisions).
          awardPlaces: divisionId === null ? null : awardPlaces.get(divisionId) ?? null,
          // 取消資格: no place; teams of this division only, sorted by name.
          disqualified: overall.disqualified.flatMap((id) => {
            const teamId = publicTeamId(id);
            return teamId === null ? [] : [teamId];
          }),
        }];
  });

  const units: PublicTournamentV1['tournament']['units'] = {};
  for (const category of UNIT_CATEGORIES) {
    const names = board.tournament.units[category];
    if (names !== undefined && names.length > 0) units[category] = [...names];
  }

  return {
    ...(board.announcements === undefined ? {} : {
      announcements: board.announcements.map(({ id, body, createdAt }) => ({ id, body, createdAt })),
    }),
    contractVersion: 1,
    readAt: board.readAt,
    timeZone: 'Asia/Taipei',
    tournament: {
      code: board.tournament.publicSlug,
      id: board.tournament.id,
      name: board.tournament.name,
      venue: board.tournament.venue,
      units,
      ...(introPath === null ? {} : { introPath }),
    },
    schedule: {
      days: days.map((day) => ({
        id: day.id,
        date: day.date,
        dayOrder: day.dayOrder,
        startMinute: day.startMinute,
        endMinute: day.endMinute,
        breaks: day.breaks.map((entry) => ({
          startMinute: entry.startMinute,
          durationMinutes: entry.durationMinutes,
          label: entry.label ?? null,
        })),
      })),
      courts: [...board.schedule.courts]
        .sort((x, y) => x.courtNo - y.courtNo)
        .map((court) => ({ id: court.id, courtNo: court.courtNo, name: court.name })),
      divisions: divisions.map((division) => ({
        id: division.id,
        divisionOrder: division.divisionOrder,
        name: division.name,
        courtNos: [...division.courtNos],
        dayIndexes: [...division.dayIndexes],
        dayWindows: division.dayWindows.map((window) => ({
          eventDayId: window.eventDayId,
          startMinute: window.startMinute,
          endMinute: window.endMinute,
        })),
        ...divisionDetailsV1(division),
      })),
    },
    teams: [...rows.teams]
      .sort((x, y) => divisionRank(x.divisionId) - divisionRank(y.divisionId) || x.teamNo - y.teamNo)
      .map((team) => ({
        id: team.id,
        divisionId: team.divisionId,
        name: team.name,
        org: team.org,
        seed: team.seed,
        teamNo: team.teamNo,
        staff: {
          leader: team.leader,
          manager: team.manager,
          coach: team.coach,
          members: teamMembers(team),
        },
      })),
    stages: stages.map((stage) => {
      const cycleInfo = cyclesByStage.get(stage.id);
      return {
        id: stage.id,
        divisionId: stage.divisionId,
        stageOrder: stage.stageOrder,
        name: stage.name,
        format: stage.format,
        formatLabel: FORMAT_LABELS[stage.format],
        status: stage.status,
        progress: progress.get(stage.id) ?? 'not_started',
        ...(cycleInfo === undefined ? {} : { cycles: cycleInfo.cycles }),
      };
    }),
    matches,
    results: {
      standings: perDivision.flatMap((division) => division.standings),
      finalPlacements: perDivision.flatMap((division) => division.finalPlacements),
      champions,
      overallPlacements,
    },
    summary,
    rules: rulesV1(rules),
    advancementAdjustments: adjustments,
  };
}
