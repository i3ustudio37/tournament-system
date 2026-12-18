import { advancementSeatMismatch } from '@/lib/stages/advancement-seat-mismatch';
import Link from 'next/link';
import { Badge, Card } from '@/ds';
import { EmptyState } from '@/components/EmptyState';
import { StatusBadge } from '@/components/StatusBadge';
import { Page, Section, Stack } from '@/components/layout';
import { StageGroupTabs } from '@/components/StageGroupTabs';
import { StageGroupNav } from '@/components/StageGroupNav';

import {
  divisionStagesPath,
} from '@/lib/divisions/routing';
import {
  describeCandidate,
  drawSeatTieReason,
  drawsAdvancementSeats,
  eliminationGrouping,
  planAdvancement,
  planEliminationAdvancement,
} from '@/lib/stages/advance';
import type {
  listAdvancementOverrideAudits,
  listAdvancementOverrides,
} from '@/lib/stages/advancement-overrides';
import { disqualifiedTeamIdsOf } from '@/lib/public/advancement-adjustments';
import { tiebreakTraits } from '@/lib/engine/tiebreak-order';
import { unequalGroupAdvanceCounts } from '@/lib/stages/group-advance-counts';
import { describeStageMatchKey, groupLetter, stageFormatLabel } from '@/lib/stages/labels';
import { awaitingAdvancementStageId } from '@/lib/stages/standings-default-stage';
import {
  placementSeedsForStageData,
  planPropagation,
  resolveStagePlacements,
  resolveStageRanking,
} from '@/lib/stages/propagate';
import {
  isEliminationFormat,
  pendingPlacementMatchLabels,
} from '@/lib/stages/result-view';
import type {
  listStageEntriesForDivision,
  readCurrentAdvancementSnapshot,
} from '@/lib/stages/repository';
import { withdrawalHasStarted } from '@/lib/stages/withdrawal-availability';
import { provisionalNote } from '@/lib/stages/provisional-note';
import { buildStageStandings, countOutstanding } from '@/lib/stages/results';
import { standingsIntro } from '@/lib/stages/ranking-text';
import { orderWithdrawnLast } from '@/lib/stages/withdrawn-order';
import { crossGroupComparator, stageTeamLines } from '@/lib/stages/cross-group';
import { showsTiePlayoffNotice, stageTieRecords, tiePlayoffNoticeText, unresolvedTies } from '@/lib/stages/tie-prompt';
import { swissNextRoundPrompts, swissStageComplete } from '@/lib/stages/swiss';
import { ResultPrintButton } from '../../../bracket/ResultPrintButton';
import { AdvancePanel } from '../../../standings/AdvancePanel';
import { RedrawAdvancementControl } from '../../../standings/RedrawAdvancementControl';
import { receivingStageStarted } from '../../../standings/override-model';
import { buildOverrideView, planWithOverrides } from '../../../standings/override-view';
import { redrawAvailability } from '../../../standings/redraw-model';
import { sourceAdvancement } from '../../../standings/source-advancement';
import { FinalPlacementsBlock } from '../../../standings/FinalPlacementsBlock';
import '../../../standings/print.css';
import { PrintStandingsSheet } from '../../../standings/PrintStandingsSheet';
import { StandingsBlock } from '../../../standings/StandingsBlock';
import { TieResolutionPanel } from '../../../standings/TieResolutionPanel';
import { OverallPlacementsBlock } from '../../../standings/OverallPlacementsBlock';
import { SwissNextRoundNotice } from '../../../stages/SwissNextRoundNotice';
import { deriveOverallPlacements } from '@/lib/stages/overall';
import styles from '../../../standings/standings.module.css';
import divisionStyles from './division-standings.module.css';

import type { listManualRankings } from '@/lib/stages/manual-rankings';
import type { listDivisionAwardSettings } from '@/lib/divisions/award-settings';
import type { listTieResolutions } from '@/lib/stages/tie-resolutions';
import type { DivisionRouteContext } from '../../../division-routing';

type DivisionStandingsViewProps = Pick<DivisionRouteContext, 'tournament' | 'division' | 'snapshot'> & {
  entries: Awaited<ReturnType<typeof listStageEntriesForDivision>>;
  tieRevision: number | null;
  tieResolutions: Awaited<ReturnType<typeof listTieResolutions>>;
  overrides: Awaited<ReturnType<typeof listAdvancementOverrides>>;
  overrideAudits: Awaited<ReturnType<typeof listAdvancementOverrideAudits>>;
  awardSettings: Awaited<ReturnType<typeof listDivisionAwardSettings>>;
  manualRankings: Awaited<ReturnType<typeof listManualRankings>>;
  withdrawnTeamIds?: ReadonlySet<string>;
  withdrawalsUnknown?: boolean;
  redrawSnapshots: ReadonlyMap<string, Awaited<ReturnType<typeof readCurrentAdvancementSnapshot>> | undefined>;
};

export function DivisionStandingsView({
  tournament, division, snapshot, entries, tieRevision, tieResolutions, overrides, overrideAudits, awardSettings, manualRankings, redrawSnapshots, withdrawnTeamIds, withdrawalsUnknown,
}: DivisionStandingsViewProps) {
  const stages = snapshot.stages.filter((stage) => stage.divisionId === division.id);
  const stageIds = new Set(stages.map((stage) => stage.id));
  const teams = snapshot.teams.filter((team) => team.divisionId === division.id);
  const matches = snapshot.matches.filter((match) => stageIds.has(match.stageId));
  const awardPlaces = awardSettings.find((setting) => setting.divisionId === division.id)?.awardPlaces ?? null;
  const placementSeedsByStage = placementSeedsForStageData(entries, teams);
  const teamNames = new Map(teams.map((team) => [team.id, team.name]));
  const ordered = [...stages].sort((x, y) => x.stageOrder - y.stageOrder);
  const voided = new Set(planPropagation(ordered, matches, placementSeedsByStage).voided);

  const sections = ordered
    .filter((stage) => matches.some((match) => match.stageId === stage.id))
    .map((stage) => {
      const stageMatches = matches.filter((match) => match.stageId === stage.id);
      const next = ordered.find((entry) => entry.stageOrder > stage.stageOrder) ?? null;
      const outstanding = countOutstanding(stageMatches, voided);

      if (isEliminationFormat(stage.format)) {
        const placements = resolveStagePlacements(
          stage,
          stageMatches,
          placementSeedsByStage.get(stage.id),
        );
        // Everybody advances: order every entrant instead of reading placements.
        const entrantCount = entries.filter((entry) => entry.stageId === stage.id).length;
        const fullAdvancement = stage.config.advanceCount != null
          && stage.config.advanceCount === entrantCount;
        // Unequal per-group counts (#18) read each group's own places, and the
        // full ranking for a group that advances whole.
        const unequalCounts = stage.format === 'group_double_elim'
          ? unequalGroupAdvanceCounts(stage.config)
          : undefined;
        // #19 stats-v1: equal places across groups by this stage's points ratio.
        const sameRankCompare = stage.format === 'group_double_elim' ? crossGroupComparator(stage) ?? undefined : undefined;
        const crossInput = sameRankCompare === undefined
          ? {}
          : { sameRankCompare, teamLines: stageTeamLines(stageMatches) };
        const fullAdvancementInput = fullAdvancement || unequalCounts !== undefined
          ? {
              entrantCount,
              ranking: resolveStageRanking(stage, stageMatches, placementSeedsByStage.get(stage.id)),
              ...(unequalCounts === undefined ? {} : { groupAdvanceCounts: unequalCounts }),
            }
          : {};
        return {
          kind: 'placements' as const,
          stage,
          next,
          placements,
          outstanding,
          fullAdvancement,
          unequalCounts,
          pendingMatchLabels: pendingPlacementMatchLabels(
            stageMatches,
            voided,
            (key) => describeStageMatchKey(key, ordered, stage.id),
          ),
          advancement: planEliminationAdvancement({
            stageName: stage.name,
            advanceCount: stage.config.advanceCount ?? null,
            placements,
            outstanding,
            ...eliminationGrouping(stage),
            ...fullAdvancementInput,
            ...crossInput,
          }),
          crossInput,
        };
      }

      const standings = buildStageStandings({
        stage,
        matches: stageMatches,
        teams,
        entries: entries.filter((entry) => entry.stageId === stage.id),
        voided,
        tieResolutions,
        manualRankings,
      });

      return {
        kind: 'standings' as const,
        stage,
        next,
        standings,
        outstanding,
        advancement: planAdvancement(standings),
      };
    });
  // 取消資格 teams are in no band of the overall list (ADR 0019, 2026-10-22).
  const overall = deriveOverallPlacements({
    stages, matches, entries, teams, tieResolutions, manualRankings,
    disqualifiedTeamIds: disqualifiedTeamIdsOf(overrides),
  });
  const lastSection = sections.at(-1);
  const displayedSections = lastSection?.kind === 'placements' && lastSection.next === null
    ? [lastSection, ...sections.slice(0, -1)] : sections;
  const awaitingStageId = awaitingAdvancementStageId(sections.map((section) => ({
    stageId: section.stage.id,
    advances: section.next !== null && section.advancement.advanceCount !== null,
    blockedReason: section.advancement.blockedReason,
    advancedCount: entries.filter((entry) => entry.stageId === section.next?.id).length,
  })));
  return (
    <Page className={`standings-page ${styles.page} ${divisionStyles.divisionStandings}`}>
      <div className={`${styles.toolbar} no-print`}>
        <h1 className={styles.pageTitle}>排名</h1>
        <ResultPrintButton label="列印排名" />
      </div>

      <div className="no-print"><SwissNextRoundNotice tournamentId={tournament.id} linkClassName={styles.textLink}
        prompts={swissNextRoundPrompts(stages, matches)} /></div>

      {overall !== null && sections.length > 0 && (
        // The block draws its own frame; a Card around it doubled the border (#187).
        <OverallPlacementsBlock overall={overall} teamNames={teamNames} title={`${division.name} 總名次`}
          awardPlaces={awardPlaces} />
      )}

      {sections.length === 0 ? (
        <Card padding="var(--space-8)">
          <EmptyState icon="trophy" title="尚無賽制或場次" body="設定階段規劃並產生賽程後，這裡會依比分自動計算排名。"
            action={<Link href={divisionStagesPath(tournament.id, division.id)} className={`no-print ${styles.textLink}`}>前往賽制</Link>} />
        </Card>
      ) : (
        <StageGroupNav defaultStageId={awaitingStageId ?? displayedSections[0]?.stage.id} stages={sections.map((section) => ({
          id: section.stage.id,
          label: `${section.stage.name} · ${stageFormatLabel(section.stage.format, section.stage.config.groupCount)}`,
          groups: section.kind === 'standings'
            ? section.standings.tables.flatMap((table) => table.group === null ? [] : [{ groupNo: table.group, label: groupLetter(ordered, section.stage.id, table.group) }])
            : section.stage.format === 'group_double_elim'
              ? Array.from({ length: section.stage.config.groupCount ?? 0 }, (_unused, index) => ({ groupNo: index + 1, label: groupLetter(ordered, section.stage.id, index + 1) }))
              : [],
        }))}>
        {sections.map((section) => {
          const { stage, next, advancement } = section;
          const advancedTeamIds = entries.filter((entry) => entry.stageId === next?.id).map((entry) => entry.teamId);
          const groupLabel = (groupNo: number) => groupLetter(ordered, stage.id, groupNo);
          const records = overrides.filter((record) => record.stageId === stage.id);
          // #168: the records applied on top of the results; the full finishing
          // order is only needed to offer replacements, so only when they can be used.
          const overrideView = next === null || advancement.advanceCount === null ? null : buildOverrideView({
            source: stage,
            target: next,
            plan: advancement,
            records,
            audits: overrideAudits,
            teamNames,
            groupLabel,
            sourceStandings: advancement.blockedReason === null
              ? sourceAdvancement(stage, matches, entries, teams, tieResolutions, manualRankings).sourceStandings
              : [],
            fillerTeamIds: redrawSnapshots.get(next.id)?.fillers.map((filler) => filler.teamId) ?? [],
            advancedTeamIds,
            receivingStageStarted: receivingStageStarted(matches, next.id),
          });
          const shownAdvancement = overrideView?.plan ?? advancement;
          // #296/#330: a draw-v1 or crossover-v1 seat is 「組別:名次」; an unresolved tie among the
          // qualifiers cannot be drawn, so say so before the form is sent.
          const advanceBlockedReason = shownAdvancement.blockedReason ??
            (next !== null && advancedTeamIds.length === 0 && drawsAdvancementSeats(stage, next)
              ? drawSeatTieReason(shownAdvancement.qualified, groupLabel)
              : null);
          const alreadyAdvanced = overrideView?.alreadyAdvanced ?? false;
          // Grouped redraw uses the same per-group eligibility as its existing server action.
          // Keep the original advancement form's projection unchanged in this UI slice.
          const redrawPlan = stage.format === 'group_double_elim' && section.kind === 'placements'
            ? section.fullAdvancement || section.unequalCounts !== undefined
              ? advancement
              : planEliminationAdvancement({ stageName: stage.name, advanceCount: stage.config.advanceCount ?? null,
                placements: section.placements, outstanding: section.outstanding, ...eliminationGrouping(stage),
                ...section.crossInput })
            : advancement;
          const redraw = redrawAvailability({ publishedAt: tournament.publishedAt, source: stage, target: next,
            advancement: planWithOverrides(redrawPlan, records, teamNames).plan, entries, matches,
            snapshot: next === null ? null : redrawSnapshots.has(next.id) ? redrawSnapshots.get(next.id) : null });
          const provisional =
            section.kind === 'placements'
              ? section.placements?.complete !== true
              : section.standings.provisional;

          return (
          <Section
            key={stage.id}
            title={`${section.kind === 'placements' ? '最終名次' : '階段排名'} · 階段 ${stage.stageOrder}`}
          >
            <div className={`${styles.stageLayout} ${divisionStyles.stageLayout}`}>
            <Stack gap={4}>
              <div className={styles.stageHeader}>
                <h3 className={styles.stageTitle}>{stage.name}</h3>
                <Stack direction="row" gap={2} align="center" wrap>
                  <Badge tone="neutral">{stageFormatLabel(stage.format, stage.config.groupCount)}</Badge>
                  <StatusBadge preserveIconSize semanticColor status={provisional ? 'prov' : 'final'} />
                  {section.kind === 'placements' && <span className={styles.note}>名次範圍前 {stage.config.placementScope ?? 2} 名</span>}
                </Stack>
              </div>

            {section.kind === 'standings' && section.standings.provisional && (
              <p className={`standings-provisional ${styles.note}`}>
                {provisionalNote(stage, matches)}。請不要把它當成最終名次公布。
              </p>
            )}

            {section.kind === 'placements' ? (
              <FinalPlacementsBlock
                organizerStyle
                stageName={stage.name}
                stageId={stage.id}
                stageFormat={stage.format}
                placements={section.placements}
                scope={stage.config.placementScope ?? 2}
                teamNames={teamNames}
                outstanding={section.outstanding}
                pendingMatchLabels={section.pendingMatchLabels}
                groupLabelForLocal={(groupNo) => groupLetter(ordered, stage.id, groupNo)}
                matchNoByKey={new Map(matches.filter((match) => match.stageId === stage.id).map((match) => [match.matchKey, match.matchNo]))}
                groupCount={stage.format === 'group_double_elim' ? stage.config.groupCount : undefined}
                advanceCount={next === null ? undefined : stage.config.advanceCount}
                nextStageName={next?.name ?? null}
                advancedTeamIds={advancedTeamIds}
              />
            ) : (
              <StageGroupTabs
                stageId={stage.id}
                ariaLabel={`${stage.name}各組排名`}
                groups={section.standings.tables.map((table) => ({
                  groupNo: table.group ?? 1,
                  label: table.group === null ? stage.name : groupLetter(ordered, stage.id, table.group),
                }))}
              >
                {section.standings.tables.map((table) => {
                  const swissWithdrawals = stage.format === 'swiss' ? withdrawnTeamIds : undefined;
                  const tableRecords = stageTieRecords(tieResolutions, stage.id, [table])
                    .filter((record) => record.groupNo === table.group);
                  const usedAnywhere = new Set(stageTieRecords(tieResolutions, stage.id, section.standings.tables)
                    .filter((record) => record.used).map((record) => record.id));
                  return (
                  <div key={`${stage.id}-${table.group ?? 'all'}`} className={`${styles.tableGrid} ${divisionStyles.tableGrid}`}>
                    <StandingsBlock
                      organizerStyle
                      ratioColumnLabel="商率"
                      minWidth="min(100%, calc(var(--space-32) * 6))"
                      table={swissWithdrawals?.size
                        ? { ...table, standings: orderWithdrawnLast(table.standings, swissWithdrawals) }
                        : table}
                      withdrawnTeamIds={swissWithdrawals}
                      stageProvisional={stage.format === 'swiss' && section.standings.provisional}
                      teamNames={teamNames}
                      stageName={stage.name}
                      nextStageName={next?.name ?? null}
                      advancedTeamIds={advancedTeamIds}
                      groupLabelForLocal={(groupNo) => groupLetter(ordered, stage.id, groupNo)}
                      tiebreakRule={section.standings.tiebreakRule}
                      allowDraws={stage.format === 'round_robin' && stage.config.allowDraws === true}
                      crossGroupRule={section.standings.crossGroupRule}
                      tiePlayoffNotice={showsTiePlayoffNotice(table, next === null, stage.format !== 'swiss' || swissStageComplete(stage, matches), { seedingTies: next !== null && advancedTeamIds.length === 0 })}
                      tiePlayoffNoticeText={tiePlayoffNoticeText(table, section.standings.tiebreakRule, stage.format, next === null, stage.format !== 'swiss' || swissStageComplete(stage, matches), { seedingTies: next !== null && advancedTeamIds.length === 0 }) ?? undefined}
                    />
                    {(stage.format === 'round_robin' || swissStageComplete(stage, matches)) && (
                      <TieResolutionPanel
                        revision={tieRevision}
                        end={tiebreakTraits(section.standings.tiebreakRule).end}
                        scope={{ tournamentId: tournament.id, divisionId: division.id, stageId: stage.id, groupNo: table.group }}
                        ties={unresolvedTies(table, next === null, stage.format !== 'swiss' || swissStageComplete(stage, matches), { seedingTies: next !== null && advancedTeamIds.length === 0 }).map((tie) => ({
                          rank: tie.rank,
                          teams: tie.teamIds.map((teamId) => ({ teamId, name: teamNames.get(teamId) ?? '（已刪除的隊伍）' })),
                        }))}
                        records={tableRecords.map((record) => ({
                          id: record.id,
                          names: record.teamIds.map((teamId) => teamNames.get(teamId) ?? '（已刪除的隊伍）'),
                          method: record.method,
                          note: record.note,
                          used: usedAnywhere.has(record.id),
                        }))}
                        frozen={advancedTeamIds.length > 0}
                      />
                    )}
                  </div>
                  );
                })}
              </StageGroupTabs>
            )}

            {section.kind === 'standings' && (section.standings.tiebreakRule === 'diff-v1'
              ? <p className={styles.note}>排序依序為勝場、分差、得分、相互對戰；輪空勝不計分差。</p>
              : <p className={styles.note}>{standingsIntro(section.standings.tiebreakRule, stage.format === 'round_robin' && stage.config.allowDraws === true)}</p>)}
            </Stack>
            {next !== null && advancement.advanceCount !== null && (
              <aside className={`${styles.advancementAside} no-print`} aria-label={`${stage.name}晉級${next.name}`}>

              <AdvancePanel
                tournamentId={tournament.id}
                divisionId={division.id}
                stageId={stage.id}
                stageName={stage.name}
                nextStageName={next.name}
                nextStageId={next.id}
                nextStageFormat={next.format}
                scheduleRevision={snapshot.revision}
                seatMismatch={advancementSeatMismatch({ source: stage, target: next, matches, entries, teams, tieResolutions, manualRankings, overrides }) === 'mismatch'}
                withdrawalStarted={withdrawalHasStarted(stages, matches, next)}
                advanceCount={advancement.advanceCount}
                qualified={overrideView?.qualified ?? []}
                withdrawnTeamIds={withdrawnTeamIds}
                withdrawalsUnknown={withdrawalsUnknown}
                adjustments={overrideView?.adjustments}
                adjustDisabledReason={overrideView?.adjustDisabledReason}
                openPlaces={advancement.openPlaces}
                contenders={advancement.contenders.map((candidate) => ({
                  teamId: candidate.teamId,
                  label: describeCandidate(candidate, teamNames, groupLabel),
                }))}
                blockedReason={advanceBlockedReason}
                tiebreakRule={section.kind === 'standings' ? section.standings.tiebreakRule : undefined}
                allowDraws={stage.format === 'round_robin' && stage.config.allowDraws === true}
                autoAwarded={(advancement.autoAwarded ?? []).map((candidate) => ({
                  teamId: candidate.teamId,
                  label: describeCandidate(candidate, teamNames, groupLabel),
                  stats: candidate.ranking,
                }))}
                orderNote={shownAdvancement.qualified.some((candidate) => candidate.orderOnly === true)}
                alreadyAdvanced={alreadyAdvanced}
              />
              {redraw.visible && <RedrawAdvancementControl tournamentId={tournament.id} divisionId={division.id}
                stageId={next.id} stageName={next.name} teamCount={redraw.teamCount} blockedReason={redraw.reason} />}
              </aside>
            )}
            </div>
          </Section>
          );
        })}
        </StageGroupNav>
      )}
      <PrintStandingsSheet eventName={tournament.name} divisionName={division.name} teamNames={teamNames}
        afterPlacements={overall !== null || sections.some(section => section.kind === 'placements')}
        groups={sections.flatMap(section => {
          if (section.kind !== 'standings') return [];
          const { stage, next, standings } = section;
          const withdrawals = stage.format === 'swiss' ? withdrawnTeamIds : undefined;
          const advanced = new Set(entries.filter(entry => entry.stageId === next?.id).map(entry => entry.teamId));
          return standings.tables.map(table => ({
            id: `${stage.id}-${table.group ?? 'all'}`,
            title: table.group === null ? stage.name : `${groupLetter(ordered, stage.id, table.group)} 組`,
            config: stage.config,
            table: withdrawals?.size ? { ...table, standings: orderWithdrawnLast(table.standings, withdrawals) } : table,
            nextStageName: next?.name ?? null,
            advancedTeamIds: advanced,
            withdrawnTeamIds: withdrawals,
            provisional: stage.format === 'swiss' && standings.provisional,
          }));
        })} />
    </Page>
  );
}
