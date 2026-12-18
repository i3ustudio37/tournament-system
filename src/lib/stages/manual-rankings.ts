import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { readManualRanking, readManualRankingResult } from './manual-ranking-records';
import type { ManualRanking } from '@/lib/engine/manual-ranking';

export async function listManualRankings(tournamentId: string) {
  const client = await createClient();
  const { data, error } = await client.from('stage_group_manual_rankings')
    .select('stage_id,group_no,team_ids,basis').eq('tournament_id', tournamentId);
  if (error) throw new Error('manual rankings could not be read');
  return (data ?? []).map(row => {
    const record = readManualRanking(row);
    if (!record) throw new Error('invalid manual ranking');
    return record;
  });
}
export async function writeManualRanking(tournamentId: string, revision: number, stageId: string, groupNo: number, manual: Pick<ManualRanking, 'teamIds' | 'basis'> | null) {
  const client = await createClient();
  const args = { p_tournament_id: tournamentId, p_expected_revision: revision, p_stage_id: stageId, p_group_no: groupNo };
  const { data, error } = manual === null ? await client.rpc('clear_stage_group_manual_ranking_v1', args)
    : await client.rpc('set_stage_group_manual_ranking_v1', { ...args, p_team_ids: [...manual.teamIds], p_basis: manual.basis.map(block => [...block]) });
  return error ? { status: 'unknown' as const } : readManualRankingResult(data, revision);
}
