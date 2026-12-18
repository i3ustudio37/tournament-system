'use server';

import { parseDivisionId } from '@/lib/divisions/routing';
import { parseTiebreakOrder } from '@/lib/engine/tiebreak-order';
import { readPlanRevision } from '@/lib/stages/plan-autosave-repository';
import { reloadedBaseline, revalidateDivisionStages } from '@/lib/stages/plan-baseline-server';
import type { PlanBaseline } from '@/lib/stages/plan-baseline';
import { requireUser } from '@/lib/supabase/auth';
import { createClient } from '@/lib/supabase/server';
import { parseTournamentId } from '@/lib/tournaments/validate';

export type SetStageTiebreakRuleResult =
  | { status: 'saved'; baseline: PlanBaseline }
  | { status: 'saved_stale'; revision: number }
  | { status: 'conflict'; revision: number }
  | { status: 'has_scores' | 'invalid' | 'unavailable' };

export async function setStageTiebreakRule(input: unknown): Promise<SetStageTiebreakRuleResult> {
  await requireUser();
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { status: 'invalid' };
  const record = input as Record<string, unknown>;
  const tournamentId = parseTournamentId(record.tournamentId);
  const divisionId = parseDivisionId(record.divisionId);
  const stageId = parseTournamentId(record.stageId);
  const { expectedRevision, rule } = record;
  if (tournamentId === null || divisionId === null || stageId === null
    || typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0
    || typeof rule !== 'string' || rule.length > 64 || parseTiebreakOrder(rule) === null) {
    return { status: 'invalid' };
  }

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('set_stage_tiebreak_rule_v1', {
      p_tournament_id: tournamentId,
      p_division_id: divisionId,
      p_stage_id: stageId,
      p_expected_revision: expectedRevision,
      p_rule: rule,
    });
    if (error?.code === '55000' && error.message === 'stage_has_scores') {
      return { status: 'has_scores' };
    }
    if (error || data === null || typeof data !== 'object' || Array.isArray(data)) {
      return { status: 'unavailable' };
    }
    if (data.ok === true) {
      const { revision } = data;
      if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
        return { status: 'unavailable' };
      }
      revalidateDivisionStages(tournamentId, divisionId);
      const baseline = await reloadedBaseline(tournamentId, divisionId).catch(() => null);
      return baseline ? { status: 'saved', baseline } : { status: 'saved_stale', revision };
    }
    if (data.ok === false) {
      switch (data.code) {
        case 'stale_revision': {
          const revision = await readPlanRevision(tournamentId).catch(() => expectedRevision);
          return { status: 'conflict', revision };
        }
        case 'stage_has_scores':
          return { status: 'has_scores' };
        case 'invalid_rule':
        case 'wrong_format':
          return { status: 'invalid' };
      }
    }
    return { status: 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
}
