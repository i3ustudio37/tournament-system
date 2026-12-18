import 'server-only';

import { revalidatePath } from 'next/cache';
import { readConsistently } from '@/lib/stages/plan-autosave';
import {
  readPlanDivisionSnapshot,
  readPlanRevision,
  type PlanDivisionSnapshot,
} from '@/lib/stages/plan-autosave-repository';
import type { SaveStagePlanResult } from '@/app/(app)/t/[id]/stages/plan-actions';
import type { PlanBaseline } from '@/lib/stages/plan-baseline';

const UNAVAILABLE = { status: 'error', code: 'unavailable' } as const;

export type Snapshot = { revision: number; state: PlanDivisionSnapshot };

export async function readSnapshot(
  tournamentId: string,
  divisionId: string,
): Promise<{ ok: true; snapshot: Snapshot } | { ok: false; result: SaveStagePlanResult }> {
  try {
    const read = await readConsistently(
      () => readPlanRevision(tournamentId),
      () => readPlanDivisionSnapshot(tournamentId, divisionId),
    );
    if (!read.ok) return { ok: false, result: { status: 'conflict', revision: read.revision } };
    return { ok: true, snapshot: { revision: read.revision, state: read.state } };
  } catch {
    return { ok: false, result: UNAVAILABLE };
  }
}

export function toBaseline(snapshot: Snapshot): PlanBaseline {
  return {
    revision: snapshot.revision,
    stages: snapshot.state.stages.map((stage) => ({
      id: stage.id, order: stage.order, name: stage.name, format: stage.format, config: stage.config,
    })),
    matchCount: snapshot.state.matchCount,
    currentDraws: snapshot.state.currentDraws.map((draw) => ({ ...draw })),
    rosterCount: snapshot.state.rosterCount,
  };
}

export async function reloadedBaseline(
  tournamentId: string,
  divisionId: string,
): Promise<PlanBaseline | null> {
  const read = await readSnapshot(tournamentId, divisionId);
  return read.ok ? toBaseline(read.snapshot) : null;
}

/** Stage paths, the same set `stages/actions.ts` revalidates after a stage write. */
export function revalidateDivisionStages(id: string, divisionId: string): void {
  revalidatePath(`/t/${id}/d/${divisionId}/stages`);
  revalidatePath(`/t/${id}/stages`);
  revalidatePath(`/t/${id}`);
  revalidatePath('/');
  revalidatePath(`/t/${id}/schedule`);
  revalidatePath(`/t/${id}/bracket`);
  revalidatePath(`/t/${id}/standings`);
  revalidatePath(`/t/${id}/summary`);
}
