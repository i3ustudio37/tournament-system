import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { readGroupConfirmation, readConfirmationResult } from './group-confirmation-records';
import type { GroupRank } from './group-confirmation';

export async function listGroupConfirmations(tournamentId: string) {
  const client = await createClient();
  const { data, error } = await client.from('stage_group_confirmations')
    .select('stage_id,group_no,ranking,legacy,confirmed_at').eq('tournament_id', tournamentId);
  if (error) throw new Error('group confirmations could not be read');
  return (data ?? []).map(row => {
    const record = readGroupConfirmation(row);
    if (!record) throw new Error('invalid group confirmation');
    return record;
  });
}
export async function writeGroupConfirmation(tournamentId: string, revision: number, stageId: string, groupNo: number, ranking: GroupRank[] | null) {
  const client = await createClient();
  const args = { p_tournament_id: tournamentId, p_expected_revision: revision, p_stage_id: stageId, p_group_no: groupNo };
  const { data, error } = ranking === null ? await client.rpc('unconfirm_stage_group_v1', args)
    : await client.rpc('confirm_stage_group_v1', { ...args, p_ranking: ranking.map(r => ({ teamId: r.teamId, rank: r.rank })) });
  return error ? { status: 'unknown' as const } : readConfirmationResult(data, revision);
}
