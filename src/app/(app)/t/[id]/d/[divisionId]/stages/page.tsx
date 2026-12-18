import { StageExpansion } from '../../../stages/StageExpansion';
import { StagesView } from '../../../stages/StagesView';
import { loadScheduleEditFields } from '@/lib/organizer-flow-data';
import type { Metadata } from 'next';

import { markQuickSetupApplied, readQuickSetup } from '@/app/(app)/new/actions';
import { listDivisionAwardSettings } from '@/lib/divisions/award-settings';
import { finalRankingRuleOf } from '@/lib/stages/ranking-text';
import { buildSwissRoundWithdrawal } from '@/lib/board/ops-model';
import { readPlanDivisionSnapshot, readPlanRevision } from '@/lib/stages/plan-autosave-repository';
import {
  listCurrentDrawRecords,
  listStageDrawAuditHistory,
  listStageEntriesForDivision,
  readScheduleRevision,
  readStageTiebreakEditable,
  readSwissWithdrawalData,
} from '@/lib/stages/repository';
import type { ScoredMatchRecord } from '@/lib/stages/results';
import type { StagePlanItem } from '@/lib/stages/stage-plan';
import { latestNonReservedSwissRound, planSwissNextRound, SWISS_WITHDRAWAL_READ_ERROR, swissStageField } from '@/lib/stages/swiss';
import type { StageRecord } from '@/lib/stages/types';
import { isStageAvailableForManualAdjustment, lockedAdjustmentMatches } from '@/lib/stages/manual-adjustment';
import {
  deriveStageDrawState,
  isStageSetupDrawable,
  snapshotMatchesStageInput,
  stageGraphLocked,
} from '@/lib/stages/setup-draw';

import { resolveDivisionRoute } from '../../../division-routing';
import { readRosterConfirmations, rosterConfirmedFor } from '@/lib/teams/roster-confirmation';
import { AwardPlacesBar } from '../../../stages/AwardPlacesBar';
import { StagePlanEditor } from '../../../stages/StagePlanEditor';
import { tiebreakLockedFromEditable } from '../../../stages/tiebreak-order/stage-has-scores';
import {
  applyStagePlanFromDivision,
  previewStagePlanFromDivision,
  saveStagePlan,
} from '../../../stages/plan-actions';
import type { PlanBaseline } from '@/lib/stages/plan-baseline';
import type { StageRedrawData, StageSetupDrawData } from '../../../stages/StageRedrawDialog';
import type { StageAdjustData } from '../../../stages/StageAdjustDialog';
import { SwissRoundPanel } from '../../../stages/SwissRoundPanel';
import { clearStagePlan, setPendingTemplate } from '../../../stages/template-flow-actions';

export const metadata: Metadata = {
  title: '賽制與賽程 · 賽事資訊',
};

/** Reads the session cookie, the stages and the schedule on every render. */
export const dynamic = 'force-dynamic';

/** Existing rows enter the planner without changing their stable database ids. */
function toPlanItem(stage: StageRecord): StagePlanItem {
  return {
    clientKey: stage.id,
    existingStageId: stage.id,
    name: stage.name,
    config: stage.config,
  };
}

export default async function DivisionStagesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; divisionId: string }>;
  /** `?stage=` opens that stage's detail, e.g. from the Swiss next-round prompt (#103 X3). */
  searchParams: Promise<{ stage?: string | string[] }>;
}) {
  const [{ tournament, division, divisions, snapshot }, query] = await Promise.all([
    resolveDivisionRoute(params), searchParams,
  ]);
  const requestedStageId = typeof query.stage === 'string' ? query.stage : undefined;
  const eventStarted = snapshot.matches.some((match) =>
    match.status === 'playing'
      || match.status === 'done'
      || match.scoreA !== null
      || match.scoreB !== null
      || match.endScores !== null,
  );
  const stages = snapshot.stages.filter((stage) => stage.divisionId === division.id);
  const stageIds = new Set(stages.map((stage) => stage.id));
  const teams = snapshot.teams.filter((team) => team.divisionId === division.id);
  const matches = snapshot.matches.filter((match) => stageIds.has(match.stageId));
  const scheduleEditFields = await loadScheduleEditFields(snapshot);
  const lockedIds = new Set(scheduleEditFields?.filter(row => row.schedule_locked).map(row => row.id));
  const lockedMatchCount = matches.filter(match => lockedIds.has(match.id)).length;
  const firstStage = stages[0];
  const redrawFormat = firstStage !== undefined && (
    firstStage.format === 'round_robin'
    || firstStage.format === 'single_elim'
    || firstStage.format === 'double_elim'
    || firstStage.format === 'group_double_elim'
    || (firstStage.format === 'swiss' && firstStage.stageOrder === 1)
  );
  // 頒獎名額 (M17) belongs to the 總名次 list, which only a last stage with
  // 最終名次 = bands-v1 produces. The rules' 獎勵規則 is only a reference here:
  // a rules page that cannot be read just leaves the reference out.
  const lastStage = stages.at(-1);
  const awardApplies = lastStage !== undefined && finalRankingRuleOf(lastStage.config) === 'bands-v1';
  const hasSwissStage = stages.some((stage) => stage.format === 'swiss');
  const [entries, drawSnapshots, planRevision, planSnapshot, awardSettings, rosterConfirmations, quickSetupResult, withdrawals, swissWithdrawalData, editableMap] = await Promise.all([
    listStageEntriesForDivision(tournament.id, division.id),
    listCurrentDrawRecords(tournament.id),
    readPlanRevision(tournament.id),
    readPlanDivisionSnapshot(tournament.id, division.id),
    awardApplies ? listDivisionAwardSettings(tournament.id) : Promise.resolve([]),
    readRosterConfirmations(tournament.id),
    readQuickSetup(tournament.id),
    hasSwissStage
      ? import('@/lib/teams/withdrawal').then(({ listTeamWithdrawals }) => listTeamWithdrawals(tournament.id)).catch(() => null)
      : Promise.resolve([]),
    hasSwissStage ? readSwissWithdrawalData(tournament.id).catch(() => null) : Promise.resolve(null),
    readStageTiebreakEditable(tournament.id, division.id),
  ]);
  const quickSetup = quickSetupResult.status === 'ready'
    ? quickSetupResult.divisions.find((entry) => entry.divisionId === division.id)
    : undefined;
  const rosterConfirmed = rosterConfirmations.readable
    ? rosterConfirmedFor(rosterConfirmations, division.id)
    : undefined;
  const crossApplyDivisions = divisions
    .filter((entry) => entry.id !== division.id)
    .map((entry) => {
      const divStages = snapshot.stages
        .filter((s) => s.divisionId === entry.id)
        .sort((a, b) => a.stageOrder - b.stageOrder);
      return {
        id: entry.id,
        name: entry.name,
        hasStages: divStages.length > 0,
        stageSummary: divStages.length === 0
          ? '尚無階段'
          : divStages.map((s) => s.name || `階段 ${s.stageOrder}`).join(' → '),
      };
    });
  const planBaseline: PlanBaseline = {
    revision: planRevision,
    stages: planSnapshot.stages.map((stage) => ({
      id: stage.id,
      order: stage.order,
      name: stage.name,
      format: stage.format,
      config: stage.config,
    })),
    matchCount: planSnapshot.matchCount,
    currentDraws: planSnapshot.currentDraws,
    rosterCount: planSnapshot.rosterCount,
  };
  const planLocked = planSnapshot.published || planSnapshot.startedCount > 0 || eventStarted;
  const { schedule } = snapshot;

  const matchesByStage = new Map<string, ScoredMatchRecord[]>();

  for (const match of matches) {
    const list = matchesByStage.get(match.stageId);

    if (list) list.push(match);
    else matchesByStage.set(match.stageId, [match]);
  }

  const candidateDraw = firstStage === undefined ? undefined : drawSnapshots[firstStage.id];
  const currentDraw = firstStage !== undefined
    && firstStage.stageOrder === 1
    && candidateDraw !== undefined
    && snapshotMatchesStageInput(firstStage, candidateDraw.snapshot, teams)
    ? candidateDraw
    : undefined;
  const divisionHasMatches = matches.length > 0;
  // Before any match exists the first stage can be drawn on this page (#16).
  const setupDrawable = !divisionHasMatches && firstStage !== undefined
    && firstStage.stageOrder === 1 && isStageSetupDrawable(firstStage);
  const drawState = setupDrawable
    ? deriveStageDrawState(firstStage, candidateDraw?.snapshot, teams)
    : 'none';
  const redrawAudits = firstStage === undefined || (currentDraw === undefined && !(setupDrawable && candidateDraw !== undefined))
    ? []
    : await listStageDrawAuditHistory(tournament.id, firstStage.id);
  const blockedStageIds = new Set(stages.map((stage) => stage.id));
  const affectedMatches = matches.filter((match) => blockedStageIds.has(match.stageId));
  const redrawData: StageRedrawData | StageSetupDrawData | undefined =
    firstStage !== undefined && setupDrawable
      ? {
          stageId: firstStage.id,
          stageOrder: firstStage.stageOrder,
          format: firstStage.format,
          entrantCount: teams.length,
          drawVersion: candidateDraw?.drawVersion ?? null,
          snapshot: currentDraw?.snapshot ?? null,
          teams: teams.map((team) => ({ id: team.id, name: team.name })),
          affectedStages: [],
          affectedMatchCount: 0,
          blockedMatchCount: 0,
          audits: redrawAudits,
          beforeSchedule: { drawState },
        }
      : firstStage !== undefined && currentDraw !== undefined && redrawFormat
      ? {
          stageId: firstStage.id,
          stageOrder: firstStage.stageOrder,
          format: firstStage.format,
          entrantCount: currentDraw.snapshot.inputTeamIds.length,
          drawVersion: currentDraw.drawVersion,
          snapshot: currentDraw.snapshot,
          teams: teams.map((team) => ({ id: team.id, name: team.name })),
          affectedStages: stages.map((stage) => ({
            stageOrder: stage.stageOrder,
            name: stage.name,
            matchCount: matchesByStage.get(stage.id)?.length ?? 0,
          })),
          affectedMatchCount: affectedMatches.length,
          lockedMatchCount,
          blockedMatchCount: affectedMatches.filter((match) =>
            match.status === 'playing'
              || match.status === 'done'
              || match.scoreA !== null
              || match.scoreB !== null
              || match.endScores !== null,
          ).length,
          audits: redrawAudits,
        }
      : undefined;
  const adjustmentData: StageAdjustData | undefined =
    firstStage !== undefined && currentDraw !== undefined &&
    isStageAvailableForManualAdjustment(
      firstStage,
      currentDraw.snapshot,
      teams.map((team) => team.id),
      matches,
      // Published means either flag, matching the DB's redraw guard.
      tournament.isPublic || tournament.publishedAt !== null,
    )
      ? {
          stageId: firstStage.id,
          stageOrder: firstStage.stageOrder,
          drawVersion: currentDraw.drawVersion,
          format: firstStage.format,
          snapshot: currentDraw.snapshot,
          teams: teams.map((team) => ({ id: team.id, name: team.name, org: team.org })),
          ...(divisionHasMatches ? {
            divisionName: division.name,
            scheduleConfirmation: scheduleEditFields === null ? undefined : {
              revision: snapshot.revision,
              lockedMatches: lockedAdjustmentMatches(firstStage, stages, matches, lockedIds, teams),
            },
          } : { beforeSchedule: true as const }),
        }
      : undefined;

  const selectedScheduleDivision = schedule.divisions.find((entry) => entry.id === division.id);

  /*
   * Whether the next Swiss round can be drawn — and if not, exactly why — comes
   * from the same function that would perform the draw, run in dry form. Two
   * copies of that rule would disagree the day one of them was edited, and the
   * copy a director reads is the one that has to be right.
   */
  // 組別由階段自己說（`stages.division_id`），不是一律拿第一個。拿第一個的話，
  // 第二個組別的瑞士制會用別人的場地與比賽日去試排，而試排出來的那句「可以抽」
  // 或「抽不了」正是主辦方唯一看得到的東西。
  //
  // 認不出組別的階段就沒有面板：一個組別都讀不到的賽事也不可能有比賽
  // （`matches.division_id` 是 NOT NULL），所以那不是一個要處理的例外。
  const withdrawnTeamIds = withdrawals === null ? null : new Set(withdrawals.map(({ teamId }) => teamId));
  const withdrawalReadRevision = swissWithdrawalData === null
    ? null : await readScheduleRevision(tournament.id).catch(() => null);
  const roundWithdrawals = new Map(stages.map((stage) => [stage.id, buildSwissRoundWithdrawal(snapshot, stage, entries, {
    withdrawnTeamIds, withdrawalData: withdrawalReadRevision === snapshot.revision ? swissWithdrawalData : null,
  })]));
  const roundWithdrawalProps = (stageId: string) => ({
    withdrawal: roundWithdrawals.get(stageId), withdrawalRevision: snapshot.revision,
  });
  const swissPanels = stages
    .filter((stage) => stage.format === 'swiss' && (matchesByStage.get(stage.id)?.length ?? 0) > 0)
    .flatMap((stage) => {
      if (selectedScheduleDivision === undefined) return [];

      const stageMatches = matchesByStage.get(stage.id) ?? [];
      const drawn = latestNonReservedSwissRound(stageMatches);
      const total = stage.config.roundCount ?? drawn;

      const attempt = withdrawnTeamIds === null
        ? { ok: false as const, error: SWISS_WITHDRAWAL_READ_ERROR }
        : planSwissNextRound({
            tournamentId: tournament.id,
            stage,
            stages: snapshot.stages,
            matches: snapshot.matches,
            teams: swissStageField(stage.id, entries, stageMatches, teams),
            withdrawnTeamIds,
            division: selectedScheduleDivision,
            resources: schedule,
          });

      return [{
        stage,
        totalRounds: total,
        nextRound: drawn >= total ? null : attempt.ok ? attempt.value.round : drawn + 1,
        // "There is no next round" is said by the button, not twice.
        blockedReason: attempt.ok || drawn >= total ? null : attempt.error,
      }];
    });

  return <StagesView tournament={tournament} division={division} divisions={divisions}
    stages={stages} teams={teams} matches={matches} swissPanels={swissPanels}
    planner={<StagePlanEditor key={division.id} tournamentId={tournament.id} divisionId={division.id} divisionName={division.name}
      tournamentName={tournament.name}
      isPublished={planSnapshot.published}
      lockedMatchCount={lockedMatchCount}
      rosterCount={teams.length}
      rosterConfirmed={rosterConfirmed}
      expectedRevision={planRevision}
      baseline={planBaseline}
      quickSetup={quickSetup}
      markQuickSetupAppliedAction={quickSetup === undefined ? undefined : markQuickSetupApplied}
      autosaveAction={saveStagePlan}
      clearStagePlanAction={clearStagePlan}
      setPendingTemplateAction={setPendingTemplate}
      previewCrossApplyAction={previewStagePlanFromDivision}
      applyCrossApplyAction={applyStagePlanFromDivision}
      crossApplyDivisions={crossApplyDivisions}
      initialStages={stages.map(toPlanItem)}
      initialSelectedStageId={requestedStageId}
      awardSlot={awardApplies && lastStage !== undefined ? {
        stageId: lastStage.id,
        node: <AwardPlacesBar key={division.id} tournamentId={tournament.id} divisionId={division.id}
          initialValue={awardSettings.find((setting) => setting.divisionId === division.id)?.awardPlaces ?? null}
          teamCount={teams.length} />,
      } : undefined}
      drawnStageIds={stages.filter((stage) => (currentDraw !== undefined && stage.id === firstStage?.id) || entries.some((entry) => entry.stageId === stage.id)).map((stage) => stage.id)}
      stageMatchCounts={Object.fromEntries(stages.map((stage) => [stage.id, (matchesByStage.get(stage.id) ?? []).length]))}
      drawPanel={{
        stages,
        teams: teams.map((team) => ({ id: team.id, name: team.name, org: team.org, seed: team.seed })),
        rows: stages.map((stage) => {
          const panel = swissPanels.find((item) => item.stage.id === stage.id);
          const stageDraw = stage.id === firstStage?.id
            ? currentDraw?.snapshot
            : drawSnapshots[stage.id]?.snapshot;
          return {
            stage,
            entries: entries.filter((entry) => entry.stageId === stage.id),
            matches: matchesByStage.get(stage.id) ?? [],
            draw: stageDraw,
            drawState: stage.id === firstStage?.id && setupDrawable ? drawState : undefined,
            swissPanel: panel && (
              <SwissRoundPanel
                tournamentId={tournament.id}
                divisionId={division.id}
                stageId={panel.stage.id}
                stageName={panel.stage.name}
                nextRound={panel.nextRound}
                totalRounds={panel.totalRounds}
                blockedReason={panel.blockedReason}
                {...roundWithdrawalProps(panel.stage.id)}
              />
            ),
          };
        }),
      }}
      stageExpansions={Object.fromEntries(stages.map((stage) => {
        const panel = swissPanels.find((panel) => panel.stage.id === stage.id);
        return [stage.id, <StageExpansion key={stage.id} tournamentId={tournament.id} divisionOrder={division.divisionOrder}
          stage={stage} stages={stages} entries={entries} teams={teams} matches={matchesByStage.get(stage.id) ?? []}
          draw={stage.id === firstStage?.id ? currentDraw?.snapshot : undefined}
          drawState={stage.id === firstStage?.id && setupDrawable ? drawState : undefined}
          swissPanel={panel && <SwissRoundPanel tournamentId={tournament.id} divisionId={division.id}
            stageId={stage.id} stageName={stage.name} nextRound={panel.nextRound} totalRounds={panel.totalRounds} blockedReason={panel.blockedReason}
            {...roundWithdrawalProps(stage.id)} />} />];
      }))}
      hasScheduledMatches={divisionHasMatches}
      drawState={drawState}
      currentDrawStageIds={stages.filter((stage) => drawSnapshots[stage.id] !== undefined).map((stage) => stage.id)}
      allocatedCourtCount={new Set(selectedScheduleDivision?.courtNos ?? []).size}
      eventStarted={eventStarted || planSnapshot.startedCount > 0}
      redrawData={redrawData}
      adjustmentData={adjustmentData}
      lockedStageDetails={stages.map((stage, index) => {
        const stageMatches = matchesByStage.get(stage.id) ?? [];
        const nextStage = stages[index + 1];
        const nextMatches = nextStage === undefined ? [] : (matchesByStage.get(nextStage.id) ?? []);
        return {
          stageId: stage.id,
          graphLocked: stageGraphLocked({
            index,
            stageHasMatches: stageMatches.length > 0,
            successorHasMatches: nextMatches.length > 0,
            stageDrawn: drawSnapshots[stage.id] !== undefined,
            successorDrawn: nextStage !== undefined && drawSnapshots[nextStage.id] !== undefined,
            divisionHasMatches,
          }),
          scoredMatchCount: stageMatches.filter((match) => match.scoreA !== null || match.scoreB !== null).length,
          hasScores: tiebreakLockedFromEditable(editableMap, stage.id),
        };
      })}
      locked={planLocked} />}
    renderSwissPanel={(panel) => <SwissRoundPanel tournamentId={tournament.id} divisionId={division.id}
      stageId={panel.stage.id} stageName={panel.stage.name} nextRound={panel.nextRound}
      totalRounds={panel.totalRounds} blockedReason={panel.blockedReason} {...roundWithdrawalProps(panel.stage.id)} />}
  />;
}
