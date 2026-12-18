import Link from 'next/link';
import { StartTimingClockProvider } from '@/components/StartTimingClockProvider';
import { Card, Icon } from '@/ds';
import { AppIdentity, BrandFooter } from '@/components/AppIdentity';
import { EmptyState } from '@/components/EmptyState';
import { StatusBadge } from '@/components/StatusBadge';
import { ThemeToggle } from '@/components/ThemeToggle';

import { Page } from '@/components/layout';
import {
  buildMatchViews,
  matchStatusKey,
} from '@/app/(app)/t/[id]/schedule/model';
import { courtColumnCount } from '@/lib/divisions/types';
import {
  boardProgress,
  canonicalPublicBoardHref,
  findChampion,
  parsePublicBoardSelection,
  scopePublicDivision,
  type PublicBoardView,
  trustedPublicDays,
  trustedPublicDivisions,
  trustedPublicRows,
  type PublicDivisionScope,
} from '@/lib/public/board';
import { publicAdvancementAdjustments } from '@/lib/public/advancement-adjustments';
import { selectPublicNowRounds } from '@/lib/public/priority';
import { publicBoardActive } from '@/lib/public/refresh-policy';
import type { PublicBoard as PublicBoardData } from '@/lib/public/read';
import type { PublicRules as PublicRulesData } from '@/lib/public/rules';
import { toPublicTournamentV1 } from '@/lib/public/contract/to-v1';
import { planPropagation } from '@/lib/stages/propagate';
import { buildDivisionSummaries, buildTournamentSummary } from '@/lib/stages/summary';
import { pickTeamStaff } from '@/lib/teams/staff';
import { EVENT_TIME_ZONE, eventTimestamp } from '@/lib/stages/mapping';
import { formatEventDayTitle } from '@participant/model/event-day-title';

import { BoardTabs } from './BoardTabs';
import { LiveStatus } from './LiveStatus';
import { BoardOfflineSnapshot } from './OfflineSnapshot';
import { BoardFollowsProvider } from './BoardFollows';
import { BoardRefresh } from './BoardRefresh';
import { JoinFollowButton } from './JoinFollowButton';
import { MyTeamHighlight } from './MyTeamHighlight';
import { PublicBoardLink } from './PublicBoardLink';
import { PublicBracket } from './PublicBracket';
import { PublicAnnouncements } from './PublicAnnouncements';
import { PublicInfo } from './PublicInfo';
import { PublicNowNext } from './PublicNowNext';
import { PublicRules } from './PublicRules';
import { PublicSchedule } from './PublicSchedule';
import { PublicScheduleProvider, PublicScheduleTools } from './PublicScheduleView';
import { PublicStandings } from './PublicStandings';
import styles from './board.module.css';
import { TeamFinder } from './TeamFinder';
import { PhoneLiveProvider } from './phone/live-context';
import { PhoneBoard } from './phone/PhoneBoard';
import { PublicRulesStream, type RulesStream } from './PublicRulesStream';
import phoneStyles from './phone/phone.module.css';
import './print.css';


export interface PublicBoardProps {
  viewer?: boolean;
  now?: Date | null;
  board: PublicBoardData;
  query: { [key: string]: string | string[] | undefined };
  basePath: string;
  preview?: boolean;
  unpublished?: boolean;
  /** #14 the published rules (a 資訊 section), or null. */
  rules?: PublicRulesData | null;
  rulesStream?: RulesStream;
  /** Where 「下載 PDF」 goes: the public rules page `/p/<slug>/rules`. */
  rulesPdfHref?: string | null;
  introPath?: string | null;
}

export function PublicBoard({
  board,
  query,
  basePath,
  now = null,
  preview = false,
  viewer = false,
  unpublished = false,
  rules = null,
  rulesStream,
  rulesPdfHref = null,
  introPath = null,
}: PublicBoardProps) {
  const { tournament, stages, teams, matches, entries, schedule, tieResolutions, manualRankings } = board;
  // Parse URL selectors against rows supplied by the caller. The public route
  // supplies only the published reader; the owner preview supplies its own
  // authorised snapshot. Query values never select database ids.
  const courtNames = new Map(schedule.courts.map(({ courtNo, name }) => [courtNo, name]));
  const adjustments = publicAdvancementAdjustments(board.advancementOverrides);
  const selection = parsePublicBoardSelection(query, schedule);
  const divisions = trustedPublicDivisions(schedule.divisions);
  const days = trustedPublicDays(schedule.days);
  const {
    stages: trustedStages,
    matches: trustedMatches,
    entries: trustedEntries,
    teams: trustedTeams,
    tieResolutions: trustedResolutions,
    manualRankings: trustedManualRankings,
  } = trustedPublicRows({ divisions, stages, matches, teams, entries, tieResolutions, manualRankings });
  const trustedTeamIds = trustedTeams.map((team) => team.id);
  const allScope: PublicDivisionScope = {
    stages: trustedStages,
    matches: trustedMatches,
    teams: trustedTeams,
    entries: trustedEntries,
    tieResolutions: trustedResolutions,
    manualRankings: trustedManualRankings,
  };
  const selectedScope =
    selection.divisionId === null
      ? allScope
      : scopePublicDivision({
          divisionId: selection.divisionId,
          stages: trustedStages,
          matches: trustedMatches,
          teams: trustedTeams,
          entries: trustedEntries,
          tieResolutions: trustedResolutions,
          manualRankings: trustedManualRankings,
        });
  const activeScope = selectedScope;
  const eventDateBase = days[0]?.date ?? null;

  const championViews =
    selection.divisionId === null && divisions.length > 0
      ? divisions.flatMap((division) => {
          const scope = scopePublicDivision({
            divisionId: division.id,
            stages: trustedStages,
            matches: trustedMatches,
            teams: trustedTeams,
            entries: trustedEntries,
            tieResolutions: trustedResolutions,
          manualRankings: trustedManualRankings,
          });
          const champion = findChampion(scope);

          return champion === null
            ? []
            : [{ ...champion, divisionOrder: division.divisionOrder, divisionName: division.name }];
        })
      : (() => {
          const champion = findChampion(activeScope);

          return champion === null
            ? []
            : [
                {
                  ...champion,
                  divisionOrder:
                    selection.divisionOrder,
                  divisionName:
                    divisions.find((division) => division.id === selection.divisionId)?.name ??
                    null,
                },
              ];
        })();
  const voided = new Set(planPropagation(trustedStages, trustedMatches).voided);
  // Phones get the App's shell on top of the existing content. It reads the same
  // snapshot the App does (`/api/v1`), and only a published viewer page has one.
  const phoneSnapshot = viewer && !preview && !unpublished ? toPublicTournamentV1(board, rules) : null;
  const progress = boardProgress(trustedMatches, voided, phoneSnapshot?.results.standings);
  const allViews = buildMatchViews({
    stages: trustedStages,
    matches: trustedMatches,
    teamNames: new Map(trustedTeams.map((team) => [team.id, team.name])),
    eventDate: eventDateBase,
    divisions,
    conflictRefs: new Set<string>(),
    voided,
  }, now);
  const finderTeams = trustedTeams.map((team) => ({
    id: team.id,
    name: team.name,
    org: team.org,
    division: divisions.find((division) => division.id === team.divisionId)?.name ?? '未分組',
  }));
  const finderFixtures = allViews
    .filter((view) => !view.reserved && !voided.has(view.ref))
    .sort((left, right) => (left.minute ?? Infinity) - (right.minute ?? Infinity))
    .map((view) => {
      const minute = view.minute;
      const date = minute === null || eventDateBase === null
        ? null
        : eventTimestamp(eventDateBase, minute).slice(0, 10);

      return {
      id: view.id,
      teamAId: view.scoreEntry.teamAId,
      teamBId: view.scoreEntry.teamBId,
      teamA: view.teamA,
      teamB: view.teamB,
      status: view.status,
      statusKey: matchStatusKey(view),
      scoreA: view.scoreEntry.scoreA,
      scoreB: view.scoreEntry.scoreB,
      court: view.court,
      courtName: view.court === null ? undefined : courtNames.get(view.court),
      time: view.timeLabel,
      timing: view.timing,
      overdueWindow: view.overdueWindow,
      actualClock: view.actualClock,
      label: view.fullLabel,
      matchNoLabel: view.matchNoLabel,
      day: date === null ? null : days.find((day) => day.date === date)?.dayOrder ?? null,
      walkover: view.walkover,
      };
    });
  const priority = selectPublicNowRounds(allViews, {
    matches: trustedMatches, stages: trustedStages, divisions, days, timeZone: EVENT_TIME_ZONE,
  });
  const dateLabel = formatEventDayTitle(days.map(({ date }) => date)) || '日期待定';
  const href = (view: PublicBoardView, divisionOrder: number | null = selection.divisionOrder) => canonicalPublicBoardHref(
    basePath,
    { view, divisionOrder, dayOrder: selection.dayOrder },
    schedule,
  );
  const myTeamHref = `${canonicalPublicBoardHref(
    basePath,
    { view: 'now', divisionOrder: selection.divisionOrder, dayOrder: selection.dayOrder },
    schedule,
  )}#public-my-team`;
  const championCards = championViews.length > 0 && (
    <div className={styles.championGrid}>
      {championViews.map((champion) => (
        <section
          key={`${champion.divisionOrder ?? 'all'}-${champion.stageName}-${champion.teamName}`}
          className={styles.championCard}
        >
          <span className={styles.championIcon}>
            <Icon name="5071-crown" size={24} />
          </span>
          <span className={styles.championCopy}>
            <span className={styles.eyebrow}>冠軍</span>
            <span className={styles.championName}>{champion.teamName}</span>
            <span className={styles.championMeta}>
              {[champion.divisionName, champion.stageName].filter(Boolean).join(' · ')}
            </span>
          </span>
        </section>
      ))}
    </div>
  );
  const divisionOrderById = new Map(divisions.map((division) => [division.id, division.divisionOrder]));
  const rosterTeams = [...activeScope.teams]
    .sort((left, right) =>
      (divisionOrderById.get(left.divisionId) ?? 0) - (divisionOrderById.get(right.divisionId) ?? 0)
      || left.teamNo - right.teamNo)
    .map((team) => ({
      id: team.id,
      name: team.name,
      org: team.org,
      divisionName: divisions.find((division) => division.id === team.divisionId)?.name ?? null,
      ...pickTeamStaff(team),
    }));
  const infoHref = (divisionOrder: number | null) => canonicalPublicBoardHref(
    basePath,
    { view: 'info', divisionOrder, dayOrder: selection.dayOrder },
    schedule,
  );
  const rosterDivisionPills = divisions.length === 0 ? [] : [
    { label: `全部 ${trustedTeams.length}`, href: infoHref(null), active: selection.divisionId === null },
    ...divisions.map((division) => ({
      label: `${division.name} ${trustedTeams.filter((team) => team.divisionId === division.id).length}`,
      href: infoHref(division.divisionOrder),
      active: selection.divisionId === division.id,
    })),
  ];
  const summaries =
    divisions.length === 0
      ? [{ divisionId: null, divisionOrder: null, divisionName: null, summary: buildTournamentSummary(activeScope.stages) }]
      : buildDivisionSummaries(divisions, trustedStages)
          .filter(
            (summary) =>
              selection.divisionId === null || summary.divisionId === selection.divisionId,
          )
          .map((summary) => ({
            divisionId: summary.divisionId,
            divisionOrder: summary.divisionOrder,
            divisionName: summary.divisionName,
            summary,
          }));

  const phoneTabHref = (view: PublicBoardView) => href(view, selection.hasUrlDivision ? selection.divisionOrder : null);
  const phoneHrefs = {
    now: phoneTabHref('now'),
    schedule: phoneTabHref('schedule'),
    bracket: phoneTabHref('bracket'),
    standings: phoneTabHref('standings'),
    info: phoneTabHref('info'),
  };

  const divisionHrefs = phoneSnapshot === null ? null : {
    all: href('schedule', null),
    divisions: Object.fromEntries(divisions.map((division) => [division.id, href('schedule', division.divisionOrder)])),
  };
  const infoDivisionHrefs = phoneSnapshot === null ? null : {
    all: href('info', null),
    divisions: Object.fromEntries(divisions.map((division) => [division.id, href('info', division.divisionOrder)])),
  };

  const bracketDivisionHrefs = phoneSnapshot === null ? null : {
    all: href('bracket', null),
    divisions: Object.fromEntries(divisions.map((division) => [division.id, href('bracket', division.divisionOrder)])),
  };

  const content = (
    <StartTimingClockProvider renderedAt={board.readAt}>
    <Page className={`public-board ${styles.board} ${viewer ? `${styles.viewerBoard} ${phoneStyles.on}` : ''}`}>
      <PhoneLiveProvider>
      {phoneSnapshot !== null && <PhoneBoard snapshot={phoneSnapshot} view={selection.view} hrefs={phoneHrefs} divisionId={selection.divisionId} divisionHrefs={divisionHrefs} infoDivisionHrefs={infoDivisionHrefs} bracketDivisionHrefs={bracketDivisionHrefs}
        standingsQuery={selection.view === 'standings' && selection.hasUrlDivision ? { rankStage: query.rankStage, rankGroup: query.rankGroup } : undefined} rulesHref={rulesPdfHref} introPath={introPath} />}
      {!preview && !unpublished && <BoardOfflineSnapshot code={tournament.publicSlug} readAt={board.readAt} />}
      <header className={styles.header} data-view={selection.view} data-phone-hidden>
        <div className={styles.brand}>
          <AppIdentity compact />
          <div className={`no-print ${styles.headerActions}`}>
            {!preview && <Link href="/" className={styles.finderLink} aria-label="賽事資訊首頁"><Icon name="5071-home" size={22} /></Link>}
            {!unpublished && <PublicBoardLink href={myTeamHref} className={styles.finderLink} aria-label="追蹤隊伍"><Icon name="5071-search" size={22} /></PublicBoardLink>}
            {!preview && <BoardRefresh />}
            <ThemeToggle />
          </div>
        </div>
        <div className={styles.eventHeader}>
          <div className={styles.eventCopy}>
            <h1>{tournament.name}</h1>
            <div className={`tnum ${styles.meta}`}>
              <span><Icon name="calendar-days" size={14} />{dateLabel}</span>
              {tournament.venue && <span><Icon name="map-pin" size={14} />{tournament.venue}</span>}
              <span><Icon name="users" size={14} />{trustedTeams.length} 隊</span>
            </div>
            {!preview && !unpublished && <JoinFollowButton code={tournament.publicSlug} name={tournament.name} />}
          </div>
          {!unpublished && <div className={styles.progress}>
            <div className={styles.progressLabel}>
              <span>完成 <strong className="tnum">{progress.finished}／{progress.playable}</strong> 場</span>
              <span className={styles.progressBadge}>
                {priority.now.length > 0
                  ? <StatusBadge status="live" label={`進行中 ${priority.now.length} 場`} />
                  : progress.complete && <StatusBadge status="final" />}
              </span>
            </div>
            <progress className={styles.progressBar} value={progress.finished} max={progress.playable || 1} aria-label="完成場次" />
            {preview
              ? <span className={styles.previewStatus}>主辦者預覽，觀眾唯讀</span>
              : <LiveStatus
                  code={tournament.publicSlug}
                  readAt={board.readAt}
                  finished={progress.complete}
                  active={publicBoardActive({ playingCount: priority.now.length, complete: progress.complete })}
                />}
          </div>}
        </div>
      </header>

      {unpublished ? (
        <Card padding="var(--space-8)">
          <EmptyState icon="5071-eye-off" title="尚未發布" body="發布後，觀眾就能看到現在、賽程、賽程圖、排名與資訊。" />
        </Card>
      ) : <>
      {stages.length === 0 && (
        <Card padding="var(--space-8)">
          <EmptyState icon="5071-schedule-empty" title="賽程尚未公布" body={preview
                ? '賽程尚未產生。產生後重新開啟預覽即可查看。'
                : '主辦單位還在安排賽程。這一頁會自動更新，排好之後重新整理就看得到，不需要另外找連結。'} />
        </Card>
      )}
      <BoardFollowsProvider code={preview ? null : tournament.publicSlug} name={tournament.name} teamIds={trustedTeamIds}>
      <PublicScheduleProvider>
      <BoardTabs
            viewer={viewer}
            basePath={basePath}
            schedule={schedule}
            selection={selection}
            scheduleTools={<PublicScheduleTools myTeamHref={myTeamHref} />}
            nowPanel={<div className={styles.nowLayout}>
              {!preview && <PublicAnnouncements announcements={board.announcements} latestOnly />}
              {/* Live and next come before the follow prompt; the prompt is the smaller card after them. */}
              <PublicNowNext {...priority} courtNames={courtNames} eventDays={days} complete={progress.complete} />
              <div className={styles.nowMine}>
                <TeamFinder teams={finderTeams} fixtures={finderFixtures} multiDay={days.length > 1} />
              </div>
            </div>}
            schedulePanel={
              <PublicSchedule
                now={now}
                stages={allScope.stages}
                matches={allScope.matches}
                teams={allScope.teams}
                divisions={divisions}
                selectedDivisionId={selection.divisionId}
                selectedDivisionIds={selection.scheduleDivisionIds}
                selectedDayDate={selection.dayIndex === null ? null : days[selection.dayIndex]?.date ?? null}
                courtCount={courtColumnCount(schedule.courts)}
                courtNames={courtNames}
                eventDate={eventDateBase}
                preview={preview}
              />
            }
            bracketPanel={
              <PublicBracket
                courtNames={courtNames}
                viewer={viewer}
                now={now}
                basePath={basePath}
                stages={activeScope.stages}
                matches={activeScope.matches}
                teams={activeScope.teams}
                entries={activeScope.entries}
              />
            }
            standingsPanel={<>
              {championCards}
              <PublicStandings
                viewer={viewer}
                stages={activeScope.stages}
                matches={activeScope.matches}
                teams={activeScope.teams}
                entries={activeScope.entries}
                manualRankings={activeScope.manualRankings}
                tieResolutions={activeScope.tieResolutions}
                advancementAdjustments={adjustments}
                awardSettings={board.awardSettings}
                preview={preview}
              />
            </>}
            infoPanel={<>
              {!preview && <PublicAnnouncements announcements={board.announcements} />}
              <PublicInfo
                dateLabel={dateLabel}
                venue={tournament.venue}
                teamCount={trustedTeams.length}
                divisionNames={divisions.map((division) => division.name)}
                summaries={summaries.map(({ summary, ...division }) => ({ ...division, summary: { ...summary, stages: summary.stages.map((stage) => ({ ...stage, formatLine: stage.webFormatLine ?? stage.formatLine })) } }))}
                units={tournament.units}
                rosterTeams={rosterTeams}
                rosterDivisionPills={rosterDivisionPills}
                rosterGroupByDivision={selection.divisionId === null && divisions.length > 1}
                rules={rules !== null && rulesPdfHref !== null ? <PublicRules rules={rules} pdfHref={rulesPdfHref} /> : null}
              />
            </>}
      />
      </PublicScheduleProvider>
      <MyTeamHighlight teamIds={trustedTeamIds} />
      </BoardFollowsProvider>

      </>}
      <footer className={styles.footer}>公開賽況 · 唯讀，無法在這裡修改比分。</footer>
      <BrandFooter />
      </PhoneLiveProvider>
    </Page>
    </StartTimingClockProvider>
  );
  return rulesStream === undefined ? content : <PublicRulesStream stream={rulesStream}>{content}</PublicRulesStream>;
}
