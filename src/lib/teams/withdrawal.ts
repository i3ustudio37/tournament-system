import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { listScoredMatches, listStageEntries, listStages, readScheduleRevision } from '@/lib/stages/repository';
import { placementSeedsForStageData } from '@/lib/stages/propagate';
import { listTeams } from './repository';
import { prepareForfeit, type ForfeitContext } from './forfeit-core';

export interface Withdrawal { teamId: string; withdrawnAt: string }
export async function listTeamWithdrawals(tournamentId: string): Promise<Withdrawal[]> {
 const client = await createClient();
 const { data, error } = await client.from('team_withdrawals').select('team_id,withdrawn_at').eq('tournament_id',tournamentId);
 if (error) throw new Error('withdrawal read failed');
 return data.map((row) => ({ teamId: row.team_id, withdrawnAt: row.withdrawn_at }));
}
export async function loadWithdrawalSnapshot(tournamentId: string) {
 const revision = await readScheduleRevision(tournamentId);
 const [stages,matches,entries,teams,withdrawals] = await Promise.all([
  listStages(tournamentId),listScoredMatches(tournamentId),listStageEntries(tournamentId),listTeams(tournamentId),listTeamWithdrawals(tournamentId),
 ]);
 if (revision !== await readScheduleRevision(tournamentId)) throw new Error('stale_revision');
 return { revision,stages,matches,teams,withdrawals,placementSeedsByStage: placementSeedsForStageData(entries,teams) };
}
// Preserve Postgres microseconds when two teams withdraw in the same millisecond.
function withdrawalTime(value: string): number {
 const fraction = value.match(/\.(\d+)/)?.[1] ?? '';
 return Date.parse(value)*1000 + Number((fraction+'000000').slice(3,6));
}
export function withdrawalCandidates(context: ForfeitContext, withdrawals: readonly Withdrawal[], includePlaying: boolean) {
 const withdrawn = new Map(withdrawals.map((row) => [row.teamId,withdrawalTime(row.withdrawnAt)]));
 return context.matches.flatMap((match) => {
  if (!includePlaying && match.status !== 'pending') return [];
  const a = withdrawn.get(match.teamAId ?? ''); const b = withdrawn.get(match.teamBId ?? '');
  if (a === undefined && b === undefined) return [];
  const side = a === undefined ? 'b' : b === undefined ? 'a' : a < b ? 'a' : 'b';
  const stage = context.stages.find((stage) => stage.id === match.stageId);
  if (!stage) return [];
  const prepared = prepareForfeit(context,match,stage,side);
  return prepared.ok ? [{ match,stage,side: side as 'a' | 'b',next: prepared.value }] : [];
 }).sort((a,b) => (a.match.matchNo ?? Infinity)-(b.match.matchNo ?? Infinity) || a.match.id.localeCompare(b.match.id));
}
export async function previewWithdrawal(tournamentId: string, teamId: string) {
 const snapshot = await loadWithdrawalSnapshot(tournamentId);
 if (!snapshot.teams.some((team) => team.id === teamId)) throw new Error('invalid_team');
 const assumed = snapshot.withdrawals.some((row) => row.teamId === teamId) ? snapshot.withdrawals
  : [...snapshot.withdrawals,{ teamId,withdrawnAt: new Date().toISOString() }];
 return { revision: snapshot.revision, matches: withdrawalCandidates(snapshot,assumed,true).filter(({match}) => match.teamAId === teamId || match.teamBId === teamId).map(({ match,side,next }) => ({
  matchNo: match.matchNo, opponent: snapshot.teams.find((team) => team.id === (match.teamAId === teamId ? match.teamBId : match.teamAId))?.name ?? '—',
  forfeitWinScore: side === 'a' ? next.scoreB : next.scoreA,
  forfeitLoseScore: side === 'a' ? next.scoreA : next.scoreB,
  side, opponentWins: (side === 'a' ? match.teamAId : match.teamBId) === teamId,
 })) };
}
export async function writeWithdrawal(tournamentId: string, teamId: string, expectedRevision: number, count: number) {
 const client = await createClient();
 const { data,error } = await client.rpc('withdraw_team_v1',{p_tournament_id:tournamentId,p_team_id:teamId,p_expected_revision:expectedRevision,p_forfeit_count:count});
 if (error) throw new Error('withdrawal write failed');
 return readResult(data);
}
export async function writeReinstatement(tournamentId: string, teamId: string) {
 const client = await createClient();
 const { data,error } = await client.rpc('reinstate_team_v1',{p_tournament_id:tournamentId,p_team_id:teamId});
 if (error) throw new Error('reinstate write failed');
 return readResult(data);
}
function readResult(data: unknown): {ok: boolean; code: string; revision?: number} {
 if (typeof data !== 'object' || !data || !('ok' in data) || !('code' in data)) throw new Error('invalid withdrawal response');
 return {ok:data.ok === true,code:String(data.code),...('revision' in data && typeof data.revision === 'number' ? {revision:data.revision} : {})};
}
