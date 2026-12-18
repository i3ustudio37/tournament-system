import { parsePlanBaseline, type PlanBaseline } from '@/lib/stages/plan-baseline';
import { parseStagePlanDraft, type StagePlanDraft } from '@/lib/stages/stage-plan';

export type StagePlanSessionDraft = { draft: StagePlanDraft; baseline: PlanBaseline | null };

/** A tab-local draft belongs to exactly one tournament and division. */
export function stagePlanSessionKey(tournamentId: string, divisionId: string): string {
  return `stage-plan-draft:v1:${tournamentId}:${divisionId}`;
}

export function stagePlanLeavePhase({
  pending, dirty, savedAt, settledSavedAt, saveError,
}: {
  pending: boolean;
  dirty: boolean;
  savedAt: number | null;
  settledSavedAt: number | null;
  saveError: string | null;
}): 'saving' | 'saved' | 'draft' {
  // Keep the destructive choice blocked between the action result arriving and
  // the editor clearing its dirty state after a successful apply.
  if (pending || (dirty && saveError === null && savedAt !== null && savedAt !== settledSavedAt)) {
    return 'saving';
  }
  if (!dirty && savedAt !== null && saveError === null) return 'saved';
  return 'draft';
}

export function parseStagePlanSession(raw: string, divisionId: string): StagePlanSessionDraft | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const wrapped = 'draft' in value;
  if (wrapped && Object.keys(value).some((key) => key !== 'draft' && key !== 'baseline')) return null;
  const record = wrapped ? value.draft : value;
  if (!isRecord(record)) return null;
  const draft = parseSessionDraft(wrapped ? JSON.stringify(record) : raw, record, divisionId);
  if (draft === null) return null;
  return { draft, baseline: wrapped ? parsePlanBaseline(value.baseline) : null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSessionDraft(raw: string, record: Record<string, unknown>, divisionId: string): StagePlanDraft | null {
  const parsed = parseStagePlanDraft(raw);
  if (parsed.ok) return parsed.value.divisionId === divisionId ? parsed.value : null;

  // The action rejects zero stages because it cannot be applied. The editor can
  // still hold that intermediate draft after choosing "空白自訂" or removing all stages.
  if (new TextEncoder().encode(raw).length > 65_536) return null;
  const keys = Object.keys(record).sort();
  if (
    keys.length !== 3 ||
    keys[0] !== 'divisionId' || keys[1] !== 'expectedRevision' || keys[2] !== 'stages' ||
    record.divisionId !== divisionId ||
    !Number.isSafeInteger(record.expectedRevision) ||
    (record.expectedRevision as number) < 0 ||
    !Array.isArray(record.stages) || record.stages.length !== 0
  ) return null;

  return { divisionId, expectedRevision: record.expectedRevision as number, stages: [] };
}
