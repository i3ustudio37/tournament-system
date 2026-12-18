import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireUser } from '@/lib/supabase/auth';
import { parseTournamentId } from '@/lib/tournaments/validate';
import { loadTournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { listCourtDisables, listMatchCalls } from '@/lib/calls/repository';
import { buildBoardData } from '@/lib/board/model';
import { loadOpsData } from '@/lib/board/ops-data';
import { buildOpsView } from '@/lib/board/ops-model';
import { defaultBoardDay } from '@/lib/board/model';
import { buildInfoView } from '@/lib/board/info-model';
import { buildBoardFormat } from '@/lib/board/format-model';
import { toBoardPublicSnapshot } from '@/lib/board/public-shape';
import { loadOperationLog } from '@/lib/board/operation-log-data';
import { readScheduleRevision, readSwissWithdrawalData } from '@/lib/stages/repository';
import { listTeamWithdrawals } from '@/lib/teams/withdrawal';
import { Board } from './Board';

export const metadata: Metadata = { title: '主控板 · 賽事資訊' };
export const dynamic = 'force-dynamic';
export default async function BoardPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ d?: string }> }) {
  const [user, { id: rawId }, query] = await Promise.all([requireUser(), params, searchParams]);
  const id = parseTournamentId(rawId);
  if (id === null) notFound();
  let snapshot;
  let data;
  let ops;
  let info;
  let operationLog;
  let withdrawalAvailable = false;
  try {
    snapshot = await loadTournamentRenderSnapshot(id, user.id, true);
    if (snapshot !== null) {
      const hasSwissStage = snapshot.stages.some((stage) => stage.format === 'swiss');
      const [calls, opsData, disabledCourts, log, withdrawals, withdrawalData] = await Promise.all([
        listMatchCalls(id), loadOpsData(id, user.id, snapshot), listCourtDisables(id), loadOperationLog(id, hasSwissStage),
        listTeamWithdrawals(id).catch(() => null),
        hasSwissStage ? readSwissWithdrawalData(id).catch(() => null) : Promise.resolve(null),
      ]);
      if (await readScheduleRevision(id) !== snapshot.revision) {
        throw new Error('Board snapshot revision changed during ops read');
      }
      // eslint-disable-next-line react-hooks/purity -- force-dynamic render clock.
      data = buildBoardData(snapshot, calls, Date.now(), new Set(disabledCourts));
      operationLog = log;
      withdrawalAvailable = withdrawals !== null;
      const withdrawnTeamIds = withdrawals === null ? null : new Set(withdrawals.map((row) => row.teamId));
      const publicSnapshot = toBoardPublicSnapshot(snapshot, opsData);
      info = {
        ...buildInfoView(snapshot, opsData, data.matches, withdrawnTeamIds ?? new Set()),
        format: buildBoardFormat(snapshot, publicSnapshot),
      };
      ops = buildOpsView(snapshot, opsData, defaultBoardDay(data.days, data.renderedAt), publicSnapshot,
        { withdrawalData, withdrawnTeamIds, operationLog });
    }
  } catch (error) {
    console.error('[board] render snapshot failed:', error);
    return <Board features={{ announce: true, courtDisable: true }} data={null} tournamentId={id} initialDivisionOrder={query.d} />;
  }
  if (snapshot === null) notFound();
  return <Board features={{ announce: true, courtDisable: true }} withdrawalAvailable={withdrawalAvailable} operationLog={operationLog} ops={ops} info={info} data={data ?? null} tournamentId={id} initialDivisionOrder={query.d} />;
}
