/**
 * 主辦方調整 (#168 S1): row parsing for the two M14 tables.
 *
 * Kept free of `@supabase` and `server-only` so the public contract
 * (`src/lib/public/contract`) can take records as data. Database access lives
 * in `./advancement-overrides`; the derivation lives in `./advance`.
 */

import type { AdvancementOverride } from './advance';

export const ADVANCEMENT_OVERRIDE_KINDS = ['disqualified', 'withdrawn'] as const;
export type AdvancementOverrideKind = (typeof ADVANCEMENT_OVERRIDE_KINDS)[number];

export const ADVANCEMENT_OVERRIDE_REASON_MAX_LENGTH = 200;

export const ADVANCEMENT_OVERRIDE_KIND_LABELS: Record<AdvancementOverrideKind, string> = {
  disqualified: '取消資格',
  withdrawn: '棄賽',
};

/** The latest `record` audit of a removed team: owner only. */
export interface AdvancementOverrideAudit {
  stageId: string;
  teamId: string;
  reason: string;
  createdAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isKind(value: unknown): value is AdvancementOverrideKind {
  return (ADVANCEMENT_OVERRIDE_KINDS as readonly unknown[]).includes(value);
}

/** A `stage_advancement_overrides` row, or `null` when it is not one this build can read. */
export function readAdvancementOverrideRow(raw: unknown): AdvancementOverride | null {
  if (!isRecord(raw)) return null;
  const { stage_id, team_id, kind, replacement_team_id, created_at } = raw;
  if (
    typeof stage_id !== 'string' ||
    typeof team_id !== 'string' ||
    !isKind(kind) ||
    typeof replacement_team_id !== 'string' ||
    replacement_team_id === team_id ||
    typeof created_at !== 'string'
  ) {
    return null;
  }
  return {
    stageId: stage_id,
    teamId: team_id,
    kind,
    replacementTeamId: replacement_team_id,
    createdAt: created_at,
  };
}

/** A `record` row of `stage_advancement_override_audits`, or `null`. */
export function readAdvancementOverrideAuditRow(raw: unknown): AdvancementOverrideAudit | null {
  if (!isRecord(raw)) return null;
  const { stage_id, team_id, action, reason, created_at } = raw;
  if (
    typeof stage_id !== 'string' ||
    typeof team_id !== 'string' ||
    action !== 'record' ||
    typeof reason !== 'string' ||
    typeof created_at !== 'string'
  ) {
    return null;
  }
  return { stageId: stage_id, teamId: team_id, reason, createdAt: created_at };
}

/** The records of one source stage. */
export function advancementOverridesFor(
  records: readonly AdvancementOverride[],
  stageId: string,
): AdvancementOverride[] {
  return records.filter((record) => record.stageId === stageId);
}

/** The reason shown to the director: the newest `record` audit of that team. */
export function latestOverrideReason(
  audits: readonly AdvancementOverrideAudit[],
  stageId: string,
  teamId: string,
): AdvancementOverrideAudit | null {
  let latest: AdvancementOverrideAudit | null = null;
  for (const audit of audits) {
    if (audit.stageId !== stageId || audit.teamId !== teamId) continue;
    if (latest === null || audit.createdAt >= latest.createdAt) latest = audit;
  }
  return latest;
}
