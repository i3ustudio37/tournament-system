/**
 * Trial scheduling: generate the whole event without writing anything.
 *
 * The preparation page and the schedule advice both need to know "what would
 * generation do?" before the director commits. When a stage has no draw yet,
 * the trial draws it with a fixed-seed generator (`seededRng(stageId)`) so the
 * same input always trials to the same answer. That draw is **never saved**:
 * the real `generateSchedule` still draws with the server RNG. A schedule's
 * shape — and so its times — depends on the field size and the group count, not
 * on which team lands in which group, so the trial's end time equals the real
 * one.
 *
 * Pure: no database, no clock, no `server-only` (the tests run it directly).
 */

import {
  type DrawRng,
  type DrawSnapshot,
} from '@/lib/engine';

import {
  drawRequestedSnapshot,
  generateTournamentSchedule,
  type GenerationInput,
  type GenerationResult,
} from './generate';

/** FNV-1a over the seed text, then a small LCG: stable across runs and machines. */
export function seededRng(seed: string): DrawRng {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  let state = hash >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

export interface TrialOutcome {
  result: GenerationResult;
  /** True when at least one stage was drawn with the temporary fixed-seed draw. */
  temporaryDraw: boolean;
}

/**
 * Generate once; when stages still need a draw, give them the temporary
 * fixed-seed draw and generate again. Real saved draws in the input are kept.
 */
export function trialSchedule(given: GenerationInput): TrialOutcome {
  // `generateSchedule` always passes the saved draws (possibly none), which makes
  // an opening elimination stage require one. The trial does the same.
  const input: GenerationInput = { ...given, drawSnapshots: given.drawSnapshots ?? {} };
  const first = generateTournamentSchedule(input);
  if (first.ok || !('needsDraw' in first)) return { result: first, temporaryDraw: false };

  try {
    const snapshots: Record<string, DrawSnapshot> = { ...input.drawSnapshots };
    for (const request of first.needsDraw) {
      const rng = seededRng(request.stageId);
      snapshots[request.stageId] = drawRequestedSnapshot(request, rng);
    }
    return {
      result: generateTournamentSchedule({ ...input, drawSnapshots: snapshots }),
      temporaryDraw: true,
    };
  } catch {
    return { result: first, temporaryDraw: false };
  }
}
