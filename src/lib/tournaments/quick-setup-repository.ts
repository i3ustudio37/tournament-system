import { createClient } from '@/lib/supabase/server';
import type { StageTemplateId } from '@/lib/stages/templates';
import { MAX_EVENT_TEAMS, MAX_TEAMS } from '@/lib/teams/types';
import { isQuickSetupTemplateId, type QuickSetupPayload } from './quick-setup';
import { parseTournamentId } from './validate';

const READ_COLUMNS = 'division_id,template_id,estimated_team_count,applied_team_count';

type DatabaseReply = PromiseLike<{ data: unknown; error: unknown }>;

// Keep the new SQL surface local until the generated schema includes S05.
interface QuickSetupClient {
  rpc(fn: 'create_tournament_quick_v1', args: { p_payload: QuickSetupPayload }): DatabaseReply;
  rpc(fn: 'set_division_quick_setup_applied_v1', args: {
    p_tournament_id: string;
    p_division_id: string;
  }): DatabaseReply;
  from(table: 'division_quick_setup'): {
    select(columns: typeof READ_COLUMNS): {
      eq(column: 'tournament_id', id: string): DatabaseReply;
    };
  };
}

type CreateResult =
  | { status: 'created'; tournamentId: string; divisionIds: string[] }
  | { status: 'slug_conflict' }
  | { status: 'error' };

export interface DivisionQuickSetup {
  divisionId: string;
  templateId: StageTemplateId | null;
  estimatedTeamCount: number | null;
  appliedTeamCount: number | null;
}

type ReadResult =
  | { status: 'ready'; divisions: DivisionQuickSetup[] }
  | { status: 'error' };

type MarkResult = { status: 'applied' } | { status: 'error' };

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

function isCount(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

export async function createQuickSetup(payload: QuickSetupPayload): Promise<CreateResult> {
  try {
    const client = (await createClient()) as unknown as QuickSetupClient;
    // Forward the validated dayNos for each division as part of the v1 payload.
    const { data, error } = await client.rpc('create_tournament_quick_v1', { p_payload: payload });
    if (error || !isRecord(data) || data.version !== 1) return { status: 'error' };
    if (data.ok === false && data.code === 'slug_conflict') return { status: 'slug_conflict' };
    if (data.ok !== true || data.code !== 'created' || !Array.isArray(data.division_ids)
      || data.division_ids.length !== payload.divisions.length) {
      return { status: 'error' };
    }

    const tournamentId = parseTournamentId(data.tournament_id);
    const divisionIds = data.division_ids.map(parseTournamentId);
    if (tournamentId === null || !divisionIds.every((id) => id !== null)) return { status: 'error' };
    return { status: 'created', tournamentId, divisionIds };
  } catch {
    return { status: 'error' };
  }
}

export async function setQuickSetupApplied(tournamentId: string, divisionId: string): Promise<MarkResult> {
  try {
    const client = (await createClient()) as unknown as QuickSetupClient;
    const { data, error } = await client.rpc('set_division_quick_setup_applied_v1', {
      p_tournament_id: tournamentId,
      p_division_id: divisionId,
    });
    if (error || !isRecord(data) || data.version !== 1 || data.ok !== true
      || data.code !== 'applied' || !isCount(data.applied_team_count, 0, MAX_EVENT_TEAMS)) {
      return { status: 'error' };
    }
    return { status: 'applied' };
  } catch {
    return { status: 'error' };
  }
}

export async function listQuickSetup(tournamentId: string): Promise<ReadResult> {
  try {
    const client = (await createClient()) as unknown as QuickSetupClient;
    const { data, error } = await client.from('division_quick_setup').select(READ_COLUMNS)
      .eq('tournament_id', tournamentId);
    if (error || !Array.isArray(data)) return { status: 'error' };

    const divisions: DivisionQuickSetup[] = [];
    for (const row of data) {
      if (!isRecord(row)) return { status: 'error' };
      const divisionId = parseTournamentId(row.division_id);
      const { template_id, estimated_team_count, applied_team_count } = row;
      if (divisionId === null
        || (template_id !== null && !isQuickSetupTemplateId(template_id))
        || (estimated_team_count !== null && !isCount(estimated_team_count, 2, MAX_TEAMS))
        || (applied_team_count !== null && !isCount(applied_team_count, 0, MAX_EVENT_TEAMS))) {
        return { status: 'error' };
      }
      divisions.push({
        divisionId,
        templateId: template_id,
        estimatedTeamCount: estimated_team_count,
        appliedTeamCount: applied_team_count,
      });
    }
    return { status: 'ready', divisions };
  } catch {
    return { status: 'error' };
  }
}
