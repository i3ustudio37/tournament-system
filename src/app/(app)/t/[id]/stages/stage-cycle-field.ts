import { MAX_ROUND_ROBIN_CYCLES } from '@/lib/engine/round-robin-cycles';

export const CYCLE_COUNT_OPTIONS = Array.from({ length: MAX_ROUND_ROBIN_CYCLES }, (_, index) => {
  const label = String(index + 1);
  return { value: label, label };
});

export function readCycleCountField(formData: FormData): { cycleCount?: number } {
  const value = formData.get('cycleCount');
  if (value === null) return {};
  // Preserve malformed submissions so the stage validator can report the field error.
  return { cycleCount: typeof value === 'string' && /^[0-9]+$/.test(value) ? Number(value) : NaN };
}
