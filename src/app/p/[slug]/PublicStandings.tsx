import type { ManualRankingRecord } from '@/lib/stages/manual-ranking-records';
/**
 * 積分榜與淘汰賽最終名次，read-only.
 *
 * Both projections are the private page's shared components and authoritative
 * calculations. What is dropped is the 晉級 panel: advancing teams is an action,
 * and there are no actions on this page.
 *
 * A Server Component.
 */

import { Fragment } from 'react';
import { isPendingTie } from '@participant/model/view';

import { Badge } from '@/ds';
import { StatusBadge } from '@/components/StatusBadge';
import { StageGroupTabs } from '@/components/StageGroupTabs';

import { StandingsBlock, swissValueText } from '@/app/(app)/t/[id]/standings/StandingsBlock';
import { FinalPlacementsBlock } from '@/app/(app)/t/[id]/standings/FinalPlacementsBlock';
import { describeStageMatchKey, FORMAT_LABELS, groupLetter } from '@/lib/stages/labels';
import { tiebreakTraits } from '@/lib/engine';
import { swissCriterionLabel, standingDecidedByLabel, standingsIntro } from '@/lib/stages/ranking-text';
import { deriveOverallPlacements } from '@/lib/stages/overall';
import { OverallPlacementsBlock } from '@/app/(app)/t/[id]/standings/OverallPlacementsBlock';
import {
  placementSeedsForStageData,
  planPropagation,
  resolveStagePlacements,
} from '@/lib/stages/propagate';
import {
  isEliminationFormat,
  pendingPlacementMatchLabels,
} from '@/lib/stages/result-view';
import { provisionalNote } from '@/lib/stages/provisional-note';
import { buildStageStandings, countOutstanding } from '@/lib/stages/results';
import { advancementSubmitted } from '@/lib/stages/group-confirmation';
import { showsTiePlayoffNotice, tiePlayoffNoticeText } from '@/lib/stages/tie-prompt';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { StageEntryRecord } from '@/lib/stages/repository';
import type { TieResolutionRecord } from '@/lib/stages/tie-resolution-records';
import type { TeamRecord } from '@/lib/teams/repository';
import { publicAdvancement } from '@/lib/public/info';
import type { PublicAdvancementAdjustmentV1 } from '@/lib/public/contract/v1';
import {
  adjustmentOf,
  adjustmentTagText,
  disqualifiedTeamIdsOf,
  namesWithAdjustmentTags,
} from '@/lib/public/advancement-adjustments';
import { awardPlacesByDivision, type DivisionAwardSetting } from '@/lib/divisions/award-places';
import styles from './panels.module.css';

export interface PublicStandingsProps {
  manualRankings?: readonly ManualRankingRecord[];
  stages: readonly StageRecord[];
  matches: readonly MatchRecord[];
  teams: readonly TeamRecord[];
  entries: readonly StageEntryRecord[];
  /** #19: recorded play-offs; their ties are ordered and marked. */
  tieResolutions?: readonly TieResolutionRecord[];
  /** 主辦方調整: removed teams are marked next to their names (never the reason). */
  advancementAdjustments?: readonly PublicAdvancementAdjustmentV1[];
  /** 頒獎名額 per division (only those that are set). */
  awardSettings?: readonly DivisionAwardSetting[];
  preview?: boolean;
  viewer?: boolean;
}

export function PublicStandings(props: PublicStandingsProps) {
  const teamNames = new Map(props.teams.map((team) => [team.id, team.name]));
  const ordered = [...props.stages].sort((x, y) => x.stageOrder - y.stageOrder);
  const placementSeedsByStage = placementSeedsForStageData(props.entries, props.teams);

  /*
   * Fixtures the draw has already settled without anybody playing them — today
   * only a reset grand final the winners'-bracket champion won in game one.
   * Recomputed here exactly as the private pages recompute it, so the two cannot
   * disagree about whether a stage is finished.
   */
  const voided = new Set(planPropagation(ordered, props.matches, placementSeedsByStage).voided);

  const anyMatches = ordered.some((stage) => props.matches.some((match) => match.stageId === stage.id));
  const sections = ordered
    // A knockout stage still to be drawn keeps its final placements on the
    // page, every place 待定; a round robin appears once it has games.
    .filter((stage) => isEliminationFormat(stage.format)
      || props.matches.some((match) => match.stageId === stage.id))
    .map((stage) => {
      const stageMatches = props.matches.filter((match) => match.stageId === stage.id);
      const next = ordered.find((entry) => entry.stageOrder > stage.stageOrder) ?? null;
      const outstanding = countOutstanding(stageMatches, voided);
      const nextEntryTeamIds = new Set(
        next === null ? [] : props.entries.filter((entry) => entry.stageId === next.id).map((entry) => entry.teamId),
      );

      if (isEliminationFormat(stage.format)) {
        return {
          kind: 'placements' as const,
          stage,
          next,
          outstanding,
          nextEntryTeamIds,
          placements: stageMatches.length === 0 ? null : resolveStagePlacements(
            stage,
            stageMatches,
            placementSeedsByStage.get(stage.id),
          ),
          pendingMatchLabels: pendingPlacementMatchLabels(
            stageMatches,
            voided,
            (key) => describeStageMatchKey(key, ordered, stage.id),
          ),
        };
      }

      return {
        kind: 'standings' as const,
        stage,
        next,
        outstanding,
        nextEntryTeamIds,
        standings: buildStageStandings({
          stage,
          matches: stageMatches,
          teams: props.teams,
          entries: props.entries.filter((entry) => entry.stageId === stage.id),
          voided,
          tieResolutions: props.tieResolutions,
          manualRankings: props.manualRankings ?? [],
        }),
      };
    });

  // Final placements lead the tab: the question most visitors open it with.
  const shown = [
    ...sections.filter((section) => section.kind === 'placements'),
    ...sections.filter((section) => section.kind === 'standings'),
  ];
  const firstStandings = shown.findIndex((section) => section.kind === 'standings');
  // #19: one sentence when every table uses the same rule, else one per stage.
  const standingRules = new Set(
    shown.flatMap((section) => (section.kind === 'standings' ? [section.standings.tiebreakRule] : [])),
  );
  const sharedRule = standingRules.size === 1 ? [...standingRules][0] : null;
  // #19: one overall table per division whose last stage asks for bands.
  // 取消資格 comes from the same public adjustments the contract uses, so this
  // page and the API list the same teams.
  const disqualifiedTeamIds = disqualifiedTeamIdsOf(props.advancementAdjustments);
  const awardPlaces = awardPlacesByDivision(props.awardSettings);
  const overallByDivision = [...new Set(props.stages.map((stage) => stage.divisionId))].flatMap((divisionId) => {
    const stages = props.stages.filter((stage) => stage.divisionId === divisionId);
    const stageIds = new Set(stages.map((stage) => stage.id));
    const overall = deriveOverallPlacements({
      stages,
      matches: props.matches.filter((match) => stageIds.has(match.stageId)),
      entries: props.entries.filter((entry) => stageIds.has(entry.stageId)),
      teams: props.teams.filter((team) => team.divisionId === divisionId),
      tieResolutions: props.tieResolutions,
      disqualifiedTeamIds,
    });
    return overall === null ? [] : [{ divisionId, overall }];
  });

  if (!anyMatches) {
    return <p className={styles.meta}>{props.preview
      ? '尚無成績。比分輸入後重新開啟預覽即可查看。'
      : '尚無成績。比分輸入之後，這一頁會自動更新。'}</p>;
  }

  return (
    <div className={styles.panel}>
      {overallByDivision.map(({ divisionId, overall }) => (
        <section key={divisionId} className={styles.standingsStage}>
          <OverallPlacementsBlock
            overall={overall}
            // The block writes the 取消資格 tag itself; only 棄賽 rides on the name.
            teamNames={namesWithAdjustmentTags(
              teamNames,
              props.advancementAdjustments?.filter((adjustment) => !disqualifiedTeamIds.has(adjustment.teamId)),
              null,
            )}
            awardPlaces={awardPlaces.get(divisionId) ?? null}
          />
        </section>
      ))}
      {shown.map((section, index) => {
        const { stage, next } = section;
        const stageTeamNames = namesWithAdjustmentTags(teamNames, props.advancementAdjustments, stage.id);
        const stageMatches = props.matches.filter((match) => match.stageId === stage.id);
        // #67: a Swiss ranking adds its first picked criterion to the phone
        // table (分差 is already there); the rest are in the full table below it.
        const firstSwiss = section.kind === 'standings'
          ? tiebreakTraits(section.standings.tiebreakRule).swissCriteria?.find((code) => code !== 'h2h' && code !== 'pd') ?? null
          : null;
        const provisional =
          section.kind === 'placements'
            ? section.placements?.complete !== true
            : section.standings.provisional;

        return (
        <Fragment key={stage.id}>
        {index === firstStandings && sharedRule !== null && (
          <section className={styles.standingsIntro}>
            <p className={styles.meta}>{standingsIntro(sharedRule)}</p>
          </section>
        )}
        <section className={styles.standingsStage}>
          <div className={styles.stageHeader}>
            <h3 className={styles.stageTitle}>{stage.name}</h3>
            <Badge tone="neutral">{FORMAT_LABELS[stage.format]}</Badge>
            <StatusBadge status={provisional ? 'prov' : 'final'} />
          </div>

          {section.kind === 'standings' && sharedRule === null && (
            <p className={styles.meta}>{standingsIntro(section.standings.tiebreakRule, stage.format === 'round_robin' && stage.config.allowDraws === true)}</p>
          )}

          {section.kind === 'standings' && section.standings.provisional && (
            <p className={`standings-provisional ${styles.meta}`}>
              {provisionalNote(stage, stageMatches)}，還不是最終名次。
            </p>
          )}

          {section.kind === 'placements' ? (
            <FinalPlacementsBlock
              scrollLabel={props.viewer ? `${stage.name} 最終名次，可左右捲動` : undefined}
              stageName={stage.name}
              stageId={stage.id}
              stageFormat={stage.format}
              placements={section.placements}
              scope={stage.config.placementScope ?? 2}
              teamNames={stageTeamNames}
              outstanding={section.outstanding}
              pendingMatchLabels={section.pendingMatchLabels}
              groupLabelForLocal={(groupNo) => groupLetter(ordered, stage.id, groupNo)}
              matchNoByKey={new Map(stageMatches.map((match) => [match.matchKey, match.matchNo]))}
              highlightLeader={false}
              groupCount={stage.format === 'group_double_elim' ? stage.config.groupCount : undefined}
              // As on the organizer's page: only a stage with a next one says who
              // goes through; without these every row read 「最後階段」.
              advanceCount={next === null ? undefined : stage.config.advanceCount}
              nextStageName={next?.name ?? null}
              advancedTeamIds={[...section.nextEntryTeamIds]}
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
                // #330: the same tie the organizer is asked to settle, or one already settled.
                const tiePlayoff = showsTiePlayoffNotice(table, next === null, stage.format !== 'swiss' || !section.standings.provisional, { seedingTies: next !== null && !advancementSubmitted(stage, props) });
                const rankCounts = new Map<number, number>();
                for (const { rank } of table.standings) rankCounts.set(rank, (rankCounts.get(rank) ?? 0) + 1);
                const renderTiedMark = (decidedBy: string | null) => isPendingTie(tiePlayoff, true, decidedBy)
                  ? <span className={styles.rankMark} data-rank-tie-mark>並列</span> : null;
                const tieNoticeLine = tiePlayoffNoticeText(table, section.standings.tiebreakRule, stage.format, next === null, stage.format !== 'swiss' || !section.standings.provisional, { seedingTies: next !== null && !advancementSubmitted(stage, props) });
                const tieNotice = tieNoticeLine !== null && <p className={`standings-tie-playoff ${styles.tieNotice}`}>{tieNoticeLine}</p>;
                return (
                <div key={`${stage.id}-${table.group ?? 'all'}`} className={styles.tableGrid}>
                  <div className={styles.desktopStandings}>
                    {tieNotice}
                    <StandingsBlock
                      minWidth={props.viewer ? `${768 + (tiebreakTraits(section.standings.tiebreakRule).swissCriteria?.filter((code) => code !== 'h2h' && code !== 'pd' && code !== 'pf').length ?? 0) * 80}px` : '0'}
                      scrollLabel={props.viewer ? `${stage.name} 完整排名，可左右捲動` : undefined}
                      table={table}
                      stageProvisional={section.standings.provisional}
                      teamNames={stageTeamNames}
                      stageName={stage.name}
                      nextStageName={next?.name ?? null}
                      highlightLeader={false}
                      advancedTeamIds={[...section.nextEntryTeamIds]}
                      groupLabelForLocal={(groupNo) => groupLetter(ordered, stage.id, groupNo)}
                      tiebreakRule={section.kind === 'standings' ? section.standings.tiebreakRule : undefined}
                      allowDraws={stage.format === 'round_robin' && stage.config.allowDraws === true}
                      crossGroupRule={section.kind === 'standings' ? section.standings.crossGroupRule : undefined}
                      renderTiedMark={renderTiedMark}
                    />
                  </div>
                  <section className={styles.mobileStandings}>
                    <div className={styles.mobileStandingsHead}>
                      <h4>{table.group === null ? stage.name : `${stage.name} · ${groupLetter(ordered, stage.id, table.group)} 組`}</h4>
                      {next !== null && (table.slots?.guaranteed ?? 0) > 0 && <span className={styles.meta}>前 {table.slots?.guaranteed} 名晉級</span>}
                    </div>
                    {table.drawnOutstanding > 0 && <p className={styles.meta}>暫定名次 · 尚有 {table.drawnOutstanding} 場未完成</p>}
                    {tieNotice}
                    <div className={styles.mobileStandingsCard}>
                      <table>
                        <caption className={styles.srOnly}>{stage.name}{table.group === null ? '' : ` ${groupLetter(ordered, stage.id, table.group)} 組`}積分榜</caption>
                        <thead><tr><th scope="col">名次</th><th scope="col">隊伍</th><th scope="col">賽</th>{stage.config.allowDraws && <th scope="col">積分</th>}<th scope="col">勝</th>{stage.config.allowDraws && <th scope="col">和</th>}{firstSwiss !== null && <th scope="col">{swissCriterionLabel(section.standings.tiebreakRule, firstSwiss)}</th>}<th scope="col">分差</th></tr></thead>
                        <tbody>{table.standings.map((standing) => <tr key={standing.teamId} data-my-team-row>
                          <td className={styles.mobileRank}>{standing.rank}{standing.tieResolution
                            ? <span className={styles.rankMark} data-rank-tie-mark>{standing.tieResolution === 'lot' ? '抽籤' : '加賽'}</span>
                            : (rankCounts.get(standing.rank) ?? 0) > 1 && renderTiedMark(standingDecidedByLabel(section.standings.tiebreakRule, standing))}</td>
                          <td><details className={styles.standingDetails}><summary><span data-team-id={standing.teamId} className={styles.standingName}>{teamNames.get(standing.teamId) ?? '（已刪除的隊伍）'}</span>{(() => {
                            const advancement = publicAdvancement({
                              teamId: standing.teamId,
                              hasNext: next !== null,
                              nextEntryTeamIds: section.nextEntryTeamIds,
                              outstanding: table.outstanding,
                              stageProvisional: section.standings.provisional,
                              state: table.advancement.get(standing.teamId),
                              removed: adjustmentOf(props.advancementAdjustments, stage.id, standing.teamId) !== undefined,
                            });
                            return advancement === null ? null : <StatusBadge status={advancement} />;
                          })()}{(() => {
                            const adjustment = adjustmentOf(props.advancementAdjustments, stage.id, standing.teamId);
                            return adjustment === undefined ? null : <span className={styles.adjustTag}>{adjustmentTagText(adjustment.kind)}</span>;
                          })()}</summary><span>敗 {standing.lost} · 得分 {standing.pointsFor} · 失分 {standing.pointsAgainst}</span></details></td>
                          <td>{standing.played}</td>{stage.config.allowDraws && <td>{standing.points}</td>}<td>{standing.won}</td>{stage.config.allowDraws && <td>{standing.drawn}</td>}{firstSwiss !== null && <td>{swissValueText(firstSwiss, standing.tiebreakValues?.find((entry) => entry.code === firstSwiss)?.value ?? null)}</td>}<td>{standing.pointsDiff > 0 ? `+${standing.pointsDiff}` : standing.pointsDiff}</td>
                        </tr>)}</tbody>
                      </table>
                    </div>
                    <details className={styles.mobileFullTable}>
                      <summary>查看完整積分與晉級說明</summary>
                      <StandingsBlock
                        table={table}
                        stageProvisional={section.standings.provisional}
                        teamNames={stageTeamNames}
                        stageName={stage.name}
                        nextStageName={next?.name ?? null}
                        highlightLeader={false}
                        advancedTeamIds={[...section.nextEntryTeamIds]}
                        groupLabelForLocal={(groupNo) => groupLetter(ordered, stage.id, groupNo)}
                      tiebreakRule={section.kind === 'standings' ? section.standings.tiebreakRule : undefined}
                      allowDraws={stage.format === 'round_robin' && stage.config.allowDraws === true}
                      crossGroupRule={section.kind === 'standings' ? section.standings.crossGroupRule : undefined}
                      renderTiedMark={renderTiedMark}
                      />
                    </details>
                  </section>
                </div>
                );
              })}
            </StageGroupTabs>
          )}
        </section>
        </Fragment>
        );
      })}
    </div>
  );
}
