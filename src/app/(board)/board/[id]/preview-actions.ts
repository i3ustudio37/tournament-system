'use server';

import type { PreviewResult } from '@/lib/board/advancement-preview';
import { applyAdvancementOverrides, resolveAdvancement } from '@/lib/stages/advance';
import { formPicks, loadAdvanceContext, planAdvancementWrite, planSeatReuse, seatReusePreview } from '@/app/(app)/t/[id]/standings/advancement-core';

/** Same authenticated, revision-guarded planner as submit; never persists a draw. */
export async function previewAdvancement(form: FormData, seatMode?: 'reuse' | 'redraw'): Promise<PreviewResult> {
  const loaded = await loadAdvanceContext(form);
  if (!loaded.ok) return { error: loaded.error, random: false, fills: [] };
  const { ctx } = loaded;
  const resolved = resolveAdvancement(ctx.plan, formPicks(form));
  if (!resolved.ok) return { error: resolved.error, random: false, fills: [] };
  const applied = applyAdvancementOverrides(resolved, ctx.overrides, ctx.teamNames);
  if (applied.blockedReason !== null) return { error: applied.blockedReason, random: false, fills: [] };
  const seats = planSeatReuse(ctx, applied);
  const seatReuse = seatReusePreview(ctx, seats);
  if (seatReuse.error) return { error: seatReuse.error, random: false, fills: [], seatReuse };
  let random = false;
  const result = planAdvancementWrite(ctx, applied, {
    overridePairs: ctx.overrides.map((record) => ({ from: record.teamId, to: record.replacementTeamId })),
    removedTeamIds: ctx.overrides.map((record) => record.teamId),
  }, () => { random = true; return 0.5; }, seats.kind === 'reuse' && (seatMode ?? form.get('seatMode')) === 'reuse'
    ? seats.snapshot : ctx.savedAdvancementSnapshot);
  return { seatReuse, seatPlanKey: seats.seatPlanKey, error: result.ok ? null : result.error, random, fills: result.ok && !random ? result.payload.fills : [] };
}
