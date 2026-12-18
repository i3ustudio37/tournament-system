import 'server-only';
import { createClient } from '@/lib/supabase/server';
import type { OperationLogData, OperationLogRow } from './operation-log';

export async function loadOperationLog(tournamentId: string, includeSwissEvidence = false): Promise<OperationLogData> {
  const unavailable: OperationLogData = { available: false, rows: [], truncated: false };
  const columns = includeSwissEvidence ? 'id,created_at,action,division_id,stage_id,match_id,match_no,court_no,detail'
    : 'id,created_at,action,division_id,match_no,court_no,detail';
  try {
    const client = await createClient();
    const rows: OperationLogRow[] = [];
    for (let offset = 0; offset <= 5000; offset += 1000) {
      const { data, error } = await client.from('operation_log').select(columns)
        .eq('tournament_id', tournamentId)
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .range(offset, offset === 5000 ? offset : offset + 999);
      if (error) return unavailable;
      const page = data as unknown as OperationLogRow[];
      if (offset === 5000) return { available: true, rows, truncated: page.length > 0 };
      rows.push(...page);
      if (page.length < 1000) return { available: true, rows, truncated: false };
    }
    return { available: true, rows, truncated: false };
  } catch {
    return unavailable;
  }
}
