import type { StageConfig } from '@/lib/engine';

export type PlanBaseline = {
  revision: number;
  stages: { id: string; order: number; name: string; format: string; config: StageConfig }[];
  matchCount: number;
  currentDraws: { stageId: string; version: number }[];
  rosterCount: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BASELINE_STAGES = 64;
const MAX_BASELINE_DRAWS = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Parse the baseline shared by local drafts and Server Action inputs. */
export function parsePlanBaseline(raw: unknown): PlanBaseline | null {
  if (
    !isRecord(raw) || !isCount(raw.revision) || !Array.isArray(raw.stages)
    || raw.stages.length > MAX_BASELINE_STAGES || !isCount(raw.matchCount)
    || !Array.isArray(raw.currentDraws) || raw.currentDraws.length > MAX_BASELINE_DRAWS
    || !isCount(raw.rosterCount)
  ) return null;
  const stages: PlanBaseline['stages'] = [];
  for (const stage of raw.stages) {
    if (
      !isRecord(stage) || typeof stage.id !== 'string' || !UUID.test(stage.id) || !isCount(stage.order)
      || typeof stage.name !== 'string' || typeof stage.format !== 'string' || !isRecord(stage.config)
    ) return null;
    // This config describes saved state for comparison. Only the draft is written.
    stages.push({
      id: stage.id, order: stage.order, name: stage.name, format: stage.format,
      config: stage.config as unknown as StageConfig,
    });
  }
  const currentDraws: PlanBaseline['currentDraws'] = [];
  for (const draw of raw.currentDraws) {
    if (!isRecord(draw) || typeof draw.stageId !== 'string' || !UUID.test(draw.stageId) || !isCount(draw.version)) {
      return null;
    }
    currentDraws.push({ stageId: draw.stageId, version: draw.version });
  }
  return { revision: raw.revision, stages, matchCount: raw.matchCount, currentDraws, rosterCount: raw.rosterCount };
}
