import 'server-only';

import { legacyBracketTarget } from '@/lib/divisions/routing';
import type { StageFormat } from '@/lib/engine';
import { generateScheduleHref } from '@/lib/organizer-flow';
import { loadPreparationData } from '@/lib/preparation-data';
import { parseBracketKey } from '@/lib/stages/bracket';
import type { GenerateReadinessView } from '@/lib/stages/generate-readiness';
import { classifyMatch } from '@/lib/stages/results';
import { assessManualSchedule, isUnplayed, type ScheduleConflictDetail } from '@/lib/stages/schedule';
import type { MatchRecord } from '@/lib/stages/types';

import {
  countMatchesByDivision,
  describeDivisionMatches,
  formatPublicationEventDates,
  playableMatches,
  summarizeProgress,
  type DivisionMatchCount,
  type ProgressStats,
} from './publication-stats';

export interface PublishOverviewCheck {
  key: 'generate-check' | 'division-matches' | 'schedule-conflicts' | 'roster-schedule';
  label: string;
  ready: boolean;
  detail: string;
  href: string;
  /** The link's text; the page adds the arrow. */
  linkLabel: string;
}

export interface PublishOverview {
  isPublished: boolean;
  bracketHref: string;
  publishedAt: string | null;
  publicSlug: string;
  divisionCount: number;
  /** Every stored match row, walkovers included: what cancelling clears. */
  matchCount: number;
  byeCount?: number;
  /** The matches people play and follow: walkover rows left out. */
  playableMatchCount: number;
  eventDateLabel: string;
  conflictCount: number;
  warnings?: ScheduleConflictDetail[];
  unplacedMatchCount: number;
  scoredMatchCount: number;
  progress: ProgressStats;
  divisionMatchCounts: DivisionMatchCount[];
  divisions: Array<{ id: string; name: string; teamCount: number }>;
  checklist: {
    ready: boolean;
    passed: number;
    total: number;
    items: PublishOverviewCheck[];
  };
}

type PreparationData = NonNullable<Awaited<ReturnType<typeof loadPreparationData>>>;

/**
 * 「產生賽程檢查已通過」: the same readiness the 產生賽程 page shows. Every
 * division must pass its four setup checks and fit its time, and the whole
 * event must be generable.
 */
export function evaluateGenerateCheck(
  readiness: GenerateReadinessView,
  blockedReason: string | null,
): { ready: boolean; detail: string } {
  if (readiness.total === 0) return { ready: false, detail: '還沒有任何組別。' };
  const failing = readiness.divisions.filter((division) => !division.ready || division.fit.state !== 'fits');
  if (failing.length > 0) {
    return { ready: false, detail: `${failing.map((division) => division.name).join('、')}還沒有通過產生賽程檢查。` };
  }
  if (blockedReason !== null) return { ready: false, detail: blockedReason };
  return {
    ready: true,
    detail: `${readiness.total} 個組別的隊伍、賽制、比賽日、場地與時間都已確認`,
  };
}

function rosterMatchesOpeningSchedule(
  format: StageFormat,
  teamIds: ReadonlySet<string>,
  matches: readonly MatchRecord[],
): boolean {
  const scheduledTeams = new Set<string>();
  for (const match of matches) {
    const sides = [match.teamAId, match.teamBId].filter((id) => id !== null);
    if (sides.some((id) => !teamIds.has(id))) return false;

    // Swiss reservations and elimination feeds can legitimately be empty.
    if (format === 'swiss' && match.roundNo !== 1) continue;
    if (format === 'group_double_elim') {
      const position = parseBracketKey(match.matchKey);
      if (position?.region !== 'winners' || position.round !== 1 || position.group === undefined) continue;
    }

    // An opening bye has one team and was never placed. Deletion clears the
    // team ID but leaves a playable fixture's original placement intact.
    if (sides.length < 2 && (format === 'round_robin' || sides.length === 0 || !isUnplayed(match))) return false;
    for (const id of sides) scheduledTeams.add(id);
  }
  return scheduledTeams.size === teamIds.size;
}

function rosterScheduleCheck(snapshot: PreparationData['snapshot']): PublishOverviewCheck | null {
  const { tournament, schedule, teams, stages, matches } = snapshot;
  if (tournament.isPublic) return null;

  const openingStages = stages.filter(({ stageOrder, format }) =>
    stageOrder === 1 && (format === 'round_robin' || format === 'swiss' || format === 'group_double_elim'),
  );
  const checked = schedule.divisions.flatMap((division) => {
    const stage = openingStages.find(({ divisionId }) => divisionId === division.id);
    if (!stage) return [];
    const fixtures = matches.filter(({ stageId }) => stageId === stage.id);
    if (fixtures.length === 0) return [];

    const teamIds = new Set(teams.filter(({ divisionId }) => divisionId === division.id).map(({ id }) => id));
    return [{ division, ready: rosterMatchesOpeningSchedule(stage.format, teamIds, fixtures) }];
  });
  if (checked.length === 0) return null;

  const mismatched = checked.filter(({ ready }) => !ready);
  const ready = mismatched.length === 0;
  const names = mismatched.map(({ division }) => `「${division.name}」`).join('、');
  return {
    key: 'roster-schedule',
    label: '名單與賽程一致',
    ready,
    detail: ready ? '名單內的隊伍均已排入賽程' : `請重新產生${names}的賽程。`,
    href: mismatched.length === 1
      ? generateScheduleHref(tournament.id, mismatched[0].division.divisionOrder)
      : generateScheduleHref(tournament.id, null, ready ? 'table' : 'summary'),
    linkLabel: ready ? '查看賽程表' : '前往產生賽程',
  };
}

/** Build the publish page's safe, display-only projection from its owner snapshot. */
export function summarizePublishOverview(data: PreparationData): PublishOverview {
  const { snapshot, readiness, blockedReason } = data;
  const { tournament, schedule, teams, stages, matches } = snapshot;
  const summaryHref = generateScheduleHref(tournament.id, null);
  const scheduleHref = generateScheduleHref(tournament.id, null, 'table');
  const { hard: conflicts, warnings } = assessManualSchedule({
    stages,
    matches,
    resources: schedule,
    divisions: schedule.divisions,
    eventDate: schedule.days[0]?.date ?? null,
    teamNames: new Map(teams.map((team) => [team.id, team.name])),
  }, { publishing: true });
  const playable = playableMatches(matches);
  const divisionMatchCounts = countMatchesByDivision(schedule.divisions, stages, matches);

  const generate = data.publicationRetry
    ? evaluateGenerateCheck(data.publicationRetry, null) : evaluateGenerateCheck(readiness, blockedReason);
  if (data.publicationRetry) warnings.push({ kind: 'trial_team_buffer', refs: [], message: '試排時間不足以保留所有隊伍的換場緩衝' });
  const perDivision = describeDivisionMatches(divisionMatchCounts);
  const checks: PublishOverviewCheck[] = [
    {
      key: 'generate-check',
      label: '產生賽程檢查已通過',
      ready: generate.ready,
      detail: generate.detail,
      href: summaryHref,
      linkLabel: generate.ready ? '查看' : '前往處理',
    },
    {
      key: 'division-matches',
      label: '每個組別都有賽程',
      ready: perDivision.ready,
      detail: perDivision.detail,
      href: perDivision.ready ? scheduleHref : summaryHref,
      linkLabel: perDivision.ready ? '查看賽程表' : '前往產生賽程',
    },
    {
      key: 'schedule-conflicts',
      label: '沒有排程衝突',
      ready: conflicts.length === 0,
      detail:
        conflicts.length === 0
          ? '手動調整過的場次也沒有撞場地或撞隊伍'
          : `有 ${conflicts.length} 個排程衝突，請先到賽程表調整。`,
      href: scheduleHref,
      linkLabel: conflicts.length === 0 ? '查看賽程表' : '前往賽程表處理',
    },
  ];
  const rosterCheck = rosterScheduleCheck(snapshot);
  if (rosterCheck) checks.push(rosterCheck);

  const passed = checks.filter((item) => item.ready).length;

  return {
    isPublished: tournament.isPublic,
    bracketHref: legacyBracketTarget(tournament.id, schedule.divisions),
    publishedAt: tournament.publishedAt,
    publicSlug: tournament.publicSlug,
    divisionCount: schedule.divisions.length,
    matchCount: matches.length,
    byeCount: matches.filter((match) => classifyMatch(match).kind === 'bye').length,
    playableMatchCount: playable.length,
    eventDateLabel: formatPublicationEventDates(schedule.days.map(({ date }) => date)),
    conflictCount: conflicts.length,
    ...(warnings.length ? { warnings } : {}),
    unplacedMatchCount: playable.filter(
      (match) => match.courtNo === null || match.scheduledAt === null,
    ).length,
    scoredMatchCount: matches.filter(
      (match) => match.scoreA !== null || match.scoreB !== null,
    ).length,
    progress: summarizeProgress(matches),
    divisionMatchCounts,
    divisions: schedule.divisions.map((division) => ({
      id: division.id,
      name: division.name,
      teamCount: teams.filter((team) => team.divisionId === division.id).length,
    })),
    checklist: {
      ready: passed === checks.length,
      passed,
      total: checks.length,
      items: checks,
    },
  };
}

/** Load the publication overview only for the supplied tournament owner. */
export async function loadPublishOverview(
  tournamentId: string,
  ownerId: string,
): Promise<PublishOverview | null> {
  const data = await loadPreparationData(tournamentId, ownerId, true);
  return data === null ? null : summarizePublishOverview(data);
}
