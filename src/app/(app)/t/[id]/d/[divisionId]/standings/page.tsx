import type { Metadata } from 'next';
import { listDivisionAwardSettings } from '@/lib/divisions/award-settings';
import { listAdvancementOverrideAudits, listAdvancementOverrides } from '@/lib/stages/advancement-overrides';
import { listManualRankings } from '@/lib/stages/manual-rankings';
import { listStageEntriesForDivision, readCurrentAdvancementSnapshot, readScheduleRevision } from '@/lib/stages/repository';
import { listTieResolutions } from '@/lib/stages/tie-resolutions';
import { resolveDivisionRoute } from '../../../division-routing';
import { DivisionStandingsView } from './DivisionStandingsView';

export const metadata: Metadata = {
  title: '排名 · 賽事資訊',
};

/** Reads the selected division's stages, teams and matches on every render. */
export const dynamic = 'force-dynamic';

/** Standings and advancement derived only from the selected division. */
export default async function DivisionStandingsPage({
  params,
}: {
  params: Promise<{ id: string; divisionId: string }>;
}) {
  const { tournament, division, snapshot } = await resolveDivisionRoute(params);
  const stages = snapshot.stages.filter((stage) => stage.divisionId === division.id);
  const stageIds = new Set(stages.map((stage) => stage.id));
  const [entries, tieResolutions, overrides, overrideAudits, awardSettings, manualRankings, withdrawals] = await Promise.all([
    listStageEntriesForDivision(tournament.id, division.id),
    listTieResolutions(tournament.id, [...stageIds]),
    // #168: a removed team must never reappear, so a failed read fails the page.
    listAdvancementOverrides(tournament.id, [...stageIds]),
    // The reasons are display only: without them the page still works.
    listAdvancementOverrideAudits(tournament.id, [...stageIds]).catch(() => []),
    // 頒獎名額: a failed read fails the page, like the public page, so the two cannot disagree.
    listDivisionAwardSettings(tournament.id),
    listManualRankings(tournament.id),
    import('@/lib/teams/withdrawal').then(({ listTeamWithdrawals }) => listTeamWithdrawals(tournament.id)).catch(() => null),
  ]);
  const orderedForRedraw = [...stages].sort((x, y) => x.stageOrder - y.stageOrder);
  // The receiving stage's current advancement draw, read the way the actions read it:
  // the redraw control needs it, and so do the replacement choices (best-next fillers).
  const redrawSnapshots = new Map(await Promise.all(orderedForRedraw.flatMap((target, index) => {
    if (orderedForRedraw[index - 1] === undefined) return [];
    return [readCurrentAdvancementSnapshot(tournament.id, target.id)
      .then((snapshot) => [target.id, snapshot] as const)
      .catch(() => [target.id, undefined] as const)];
  })));
  const revision = await readScheduleRevision(tournament.id).catch(() => null);
  const tieRevision = revision === snapshot.revision ? revision : null;
  return <DivisionStandingsView tieRevision={tieRevision} tournament={tournament} division={division} snapshot={snapshot}
    entries={entries} tieResolutions={tieResolutions} overrides={overrides} overrideAudits={overrideAudits}
    awardSettings={awardSettings} manualRankings={manualRankings} redrawSnapshots={redrawSnapshots}
    withdrawnTeamIds={new Set(withdrawals?.map(({ teamId }) => teamId))} withdrawalsUnknown={withdrawals === null} />;
}
