import { notFound } from 'next/navigation';
import Link from 'next/link';
import { deployment } from '@/lib/deployment';
import { Button, ButtonLink, Callout, Icon } from '@/ds';
import { AppIdentity } from '@/components/AppIdentity';
import { StatusBadge } from '@/components/StatusBadge';
import { ThemeToggle } from '@/components/ThemeToggle';
import type { LifecycleKey } from '@/lib/ui/status';
import { signOut } from '@/app/login/actions';
import { shortDateWithWeekday } from '@/lib/divisions/board';
import { loadPreparationData } from '@/lib/preparation-data';
import {
  buildOrganizerFlow,
  type OrganizerFlowDrawState,
  type OrganizerFlowSnapshot,
} from '@/lib/organizer-flow';
import { stageFormatLabel } from '@/lib/stages/labels';
import { deriveStageDrawState, isStageSetupDrawable } from '@/lib/stages/setup-draw';
import { findScheduleConflicts, isUnplayed, matchRef } from '@/lib/stages/schedule';
import { scheduleConflictCounts } from '@/lib/stages/schedule-edit-model';
import { planPropagation } from '@/lib/stages/propagate';
import { requireUser } from '@/lib/supabase/auth';
import { parseTournamentId } from '@/lib/tournaments/validate';
import { readRosterConfirmations, rosterConfirmedFor } from '@/lib/teams/roster-confirmation';
import { actualRange } from '@/lib/stages/generate-panel-model';
import { estimateRange } from '@/lib/stages/generate-readiness';
import { scheduleAllRail, scheduleDivisionRail } from '@/lib/stages/schedule-rail';

import { OrganizerFlowShell } from './OrganizerFlowShell';
import { loadScheduleDrawSnapshots, loadScheduleOverview } from './schedule-step/overview-data';
import styles from './OrganizerFlowShell.module.css';

export const dynamic = 'force-dynamic';

export default async function TournamentWorkspaceLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}>) {
  const [user, { id: rawId }] = await Promise.all([requireUser(), params]);
  const tournamentId = parseTournamentId(rawId);

  if (tournamentId === null) notFound();

  const preparation = await loadPreparationData(tournamentId, user.id);

  if (preparation === null) notFound();

  const { tournament, schedule, teams, stages, matches } = preparation.snapshot;
  const [drawSnapshots, rosterConfirmations, overview] = await Promise.all([
    loadScheduleDrawSnapshots(tournament.id),
    readRosterConfirmations(tournament.id),
    loadScheduleOverview(preparation),
  ]);
  const generateRail = new Map(overview.divisions.map(division => [division.id, scheduleDivisionRail(division, overview.days)]));
  const dates = schedule.days.map((day) => day.date);
  const scheduleConflicts = tournament.isPublic || tournament.publishedAt !== null ? undefined
    : scheduleConflictCounts(findScheduleConflicts({
      stages, matches, resources: schedule, divisions: schedule.divisions,
      eventDate: dates[0] ?? null, teamNames: new Map(teams.map(team => [team.id, team.name])),
    }, { includeCourtBuffer: true, includeTeamBuffer: true }), matches, stages);

  const teamCounts = new Map<string, number>();
  const stageCounts = new Map<string, number>();
  const matchCounts = new Map<string, number>();
  const completedMatchCounts = new Map<string, number>();
  const stagesWithMatches = new Set(matches.map((match) => match.stageId));

  for (const team of teams) {
    teamCounts.set(team.divisionId, (teamCounts.get(team.divisionId) ?? 0) + 1);
  }

  for (const stage of stages) {
    stageCounts.set(stage.divisionId, (stageCounts.get(stage.divisionId) ?? 0) + 1);
  }

  const voided = new Set(planPropagation(stages, matches).voided);
  const divisionByStage = new Map(stages.map((stage) => [stage.id, stage.divisionId]));
  const matchIsCompleted = (match: (typeof matches)[number]): boolean =>
    match.status === 'done'
    || isUnplayed(match)
    || voided.has(matchRef(match.stageId, match.matchKey));
  const completedMatchCount = matches.filter(matchIsCompleted).length;

  for (const match of matches) {
    const divisionId = divisionByStage.get(match.stageId);
    if (divisionId === undefined) continue;

    matchCounts.set(divisionId, (matchCounts.get(divisionId) ?? 0) + 1);
    if (matchIsCompleted(match)) {
      completedMatchCounts.set(divisionId, (completedMatchCounts.get(divisionId) ?? 0) + 1);
    }
  }

  const readinessByDivision = new Map(
    preparation.readiness.divisions.map((entry) => [entry.id, entry]),
  );

  const snapshot: OrganizerFlowSnapshot = {
    tournamentId: tournament.id,
    isPublic: tournament.isPublic,
    hasTournamentName: tournament.name.trim().length > 0,
    rosterConfirmationReadable: rosterConfirmations.readable,
    eventDayCount: schedule.days.length,
    courtCount: schedule.courts.length,
    matchCount: matches.length,
    completedMatchCount,
    generateRail: scheduleAllRail(overview),
    days: schedule.days.map((day) => ({
      date: day.date,
      startMinute: day.startMinute,
      endMinute: day.endMinute,
      breaks: day.breaks.map((entry) => ({
        startMinute: entry.startMinute,
        durationMinutes: entry.durationMinutes,
        label: entry.label,
      })),
    })),
    divisions: schedule.divisions.map((division) => {
      const divStages = stages
        .filter((stage) => stage.divisionId === division.id)
        .sort((a, b) => a.stageOrder - b.stageOrder);
      const divTeams = teams.filter((team) => team.divisionId === division.id);
      const firstStage = divStages[0];
      const divReadiness = readinessByDivision.get(division.id);
      const scheduleGenerated = divStages.length > 0
        && divStages.every((stage) => stagesWithMatches.has(stage.id));

      let drawState: OrganizerFlowDrawState = 'not-needed';
      if (firstStage !== undefined) {
        if (isStageSetupDrawable(firstStage)) {
          const state = deriveStageDrawState(
            firstStage,
            drawSnapshots[firstStage.id],
            divTeams,
          );
          drawState = state === 'current' ? 'drawn' : state === 'stale' ? 'stale' : 'none';
        }
      }

      const stageSummary = divStages.length > 0
        ? divStages.map((stage) => stageFormatLabel(stage.format, stage.config.groupCount)).join(' → ')
        : null;

      let scheduleSummary: string | null = null;
      let estimatedMatchCount: number | null = null;
      let fitOk: boolean | null = null;
      if (divReadiness) {
        if (divReadiness.fit.state === 'fits') {
          fitOk = true;
          estimatedMatchCount = divReadiness.fit.summary.matchCount;
          scheduleSummary = scheduleGenerated
            ? actualRange(divReadiness.fit.summary, dates)
            : estimateRange(divReadiness.fit.summary, dates);
        } else if (divReadiness.fit.state === 'unplaced') {
          fitOk = false;
        }
      }

      const rosterConfirmed = rosterConfirmedFor(rosterConfirmations, division.id);

      return {
        id: division.id,
        divisionOrder: division.divisionOrder,
        name: division.name,
        teamCount: teamCounts.get(division.id) ?? 0,
        stageCount: stageCounts.get(division.id) ?? 0,
        matchCount: matchCounts.get(division.id) ?? 0,
        completedMatchCount: completedMatchCounts.get(division.id) ?? 0,
        resourcesReady: division.courtNos.some((no) => schedule.courts.some((court) => court.courtNo === no))
          && division.dayIndexes.some((index) => schedule.days[index] !== undefined),
        scheduleGenerated,
        stageSummary,
      printStages: divStages.map(({ name, format }) => ({ name, format })),
        drawState,
        scheduleSummary,
        estimatedMatchCount,
        fitOk,
        generateRail: generateRail.get(division.id),
        ...(rosterConfirmed !== undefined ? { rosterConfirmed } : {}),
      };
    }),
  };

  // Ensure buildOrganizerFlow remains type-checked with the layout's snapshot shape.
  void buildOrganizerFlow;

  const lifecycle: LifecycleKey = !tournament.isPublic
    ? snapshot.matchCount > 0 ? 'lifecycle.gen' : 'lifecycle.draft'
    : snapshot.matchCount > 0 && snapshot.completedMatchCount === snapshot.matchCount
      ? 'lifecycle.done'
      : matches.some((match) => match.status === 'playing' || match.scoreA !== null || match.scoreB !== null)
        ? 'lifecycle.live'
        : 'lifecycle.pub';

  const dateSummary = schedule.days.length > 0
    ? schedule.days.map((day) => shortDateWithWeekday(day.date)).join('、')
    : '尚未設定日期';

  return (
    <OrganizerFlowShell
      snapshot={snapshot}
      scheduleConflicts={scheduleConflicts}
      header={
        <header className={styles.orgHeader}>
          <Link href="/" className={styles.productLink} aria-label="賽事資訊首頁">
            <AppIdentity compact productName="" />
            <span className={`${styles.productNameText} ${styles.workspaceProductName}`}>
              賽事資訊
            </span>
          </Link>
          <div className={styles.identity}>
            <h1 className={styles.name} title={tournament.name}>{tournament.name}</h1>
            <div className={styles.meta}>
              <span className={styles.metaItem}>
                <Icon name="calendar" size={14} />
                {dateSummary}
              </span>
              {tournament.venue && (
                <span className={`${styles.metaItem} ${styles.venue}`} title={tournament.venue}>
                  <Icon name="map-pin" size={14} />
                  <span>{tournament.venue}</span>
                </span>
              )}
              <span className={styles.metaItem}>
                <Icon name="users" size={14} />
                {teams.length} 隊
              </span>
              <StatusBadge semanticColor status={lifecycle} />
            </div>
          </div>
          <div className={styles.account}>
            <ButtonLink href="/" variant="ghost" style={{ gap: 6, paddingInline: 'var(--space-3)', border: 0, color: 'var(--text)' }} className={styles.accountLink} aria-label="回賽事列表">
              <Icon name="arrow-left" size={16} />
              <span className={styles.accountActionLabel}>回賽事列表</span>
            </ButtonLink>
            <ThemeToggle />
            <form action={signOut}>
              <Button type="submit" variant="secondary" style={{ gap: 6, paddingInline: 'var(--space-3)' }} className={styles.signOut} aria-label="登出">
                <Icon name="log-out" size={16} />
                <span className={styles.accountActionLabel}>登出</span>
              </Button>
            </form>
          </div>
        </header>
      }
    >
      {deployment.missingOriginWarning && <Callout tone="warning" title="尚未設定站台網址" />}
      {children}
    </OrganizerFlowShell>
  );
}
