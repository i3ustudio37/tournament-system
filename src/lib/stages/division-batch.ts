/**
 * 分批產生賽程的規劃（plan §5、§6.2），純函式：`generateDivisionSchedules` 與手動調
 * 整分組共用，server action 只負責授權、讀資料、寫入。
 *
 * 規劃做的事：
 *  1. 伺服器自己算每個組別的狀態（已產生／可產生／未就緒），再依 `mode` 決定目標組
 *     別；不信任前端傳來的組別清單。
 *  2. 不在目標裡的組別的場次＝保留場次：它們佔著場地（補空檔），可改號的會一起依
 *     時間重新編號。
 *  3. 只為目標組別抽籤（沿用 `needsDraw`）。舊抽籤對不上名單的視同未抽籤並重抽。
 *  4. 排不下就回傳排不進資訊，不寫入。
 *
 * 沒有資料庫：寫入由呼叫端用 `persistDivisionSchedulesAtomically`。
 */

import {
  type DrawRng,
  type DrawSnapshot,
} from '@/lib/engine';
import type { EventSchedule } from '@/lib/divisions/types';

import {
  drawRequestedSnapshot,
  generateTournamentSchedule,
  type GenerationDiagnostics,
  type GeneratedStage,
  type RenumberEntry,
} from './generate';
import { classifyDivisionStatuses, type ReadinessInput } from './generate-readiness';
import {
  resolveBatchTargets,
  resolveSingleDivisionTarget,
  type BatchMode,
  type DivisionGenerationStatus,
} from './generation-status';
import { toRetainedMatches, type RetainableMatch, type RetainedMatch } from './retained-matches';
import type { ScoredMatchRecord } from './results';
import type { StageRecord } from './types';

export interface BatchPlanInput {
  mode: BatchMode;
  onlyDivisionId?: string;
  tournamentId: string;
  schedule: EventSchedule;
  teams: ReadinessInput['teams'];
  stages: readonly StageRecord[];
  /** Every stored match of the tournament, with per-end scores. */
  matches: readonly ScoredMatchRecord[];
  drawSnapshots: Readonly<Record<string, DrawSnapshot>>;
  /** A fresh RNG per draw; the server uses the crypto one, tests a seeded one. */
  rng: () => DrawRng;
}

export const RETAINED_NO_YIELD_NOTE =
  '先排的組別已佔用的時段不會讓出；要重新公平分配請按「全部重新產生」。';
export const RENUMBER_NOTICE = '場次號已依時間重新編號，之前列印的賽程表請重印。';
export const STALE_DRAW_REDRAWN_WARNING = '隊伍名單在抽籤後有變更，已自動重新抽籤；請到賽制頁確認分組或籤表。';

export type BatchPlan =
  | {
    ok: true;
    targetDivisionIds: string[];
    generated: GeneratedStage[];
    renumber: RenumberEntry[];
    retained: RetainedMatch[];
    warnings: string[];
    /** Match rows written for the target divisions (placed and unplaced alike). */
    matchCount: number;
    redrawnStaleStages: number;
    statuses: Map<string, DivisionGenerationStatus>;
  }
  | {
    ok: false;
    error: string;
    /** Present when the matches did not fit; names the unplaced rounds per division. */
    diagnostics?: GenerationDiagnostics;
  };

export function isScoredMatch(match: ScoredMatchRecord): boolean {
  return match.scoreA !== null || match.scoreB !== null || match.endScores !== null
    || match.status === 'done';
}

/** Recorded play makes this match's existing number and coordinate historical. */
export function hasRecordedPlay(match: ScoredMatchRecord): boolean {
  return isScoredMatch(match) || match.status === 'playing' || match.actualStartedAt != null;
}

/**
 * Generate the named division when provided, otherwise the targets of `mode`.
 * Matches of other divisions hold their courts. The caller persists `generated`
 * and `renumber`.
 */
export function planDivisionBatch(input: BatchPlanInput): BatchPlan {
  const readiness: ReadinessInput = {
    schedule: input.schedule,
    teams: input.teams,
    stages: input.stages,
    drawSnapshots: input.drawSnapshots,
    matches: input.matches,
  };
  const { entries, statuses } = classifyDivisionStatuses(readiness);
  const divisions = entries.map((entry) => ({
    id: entry.division.id,
    name: entry.division.name,
    generation: statuses.get(entry.division.id)!,
  }));
  const targets = input.onlyDivisionId !== undefined
    ? resolveSingleDivisionTarget(input.onlyDivisionId, divisions)
    : resolveBatchTargets(input.mode, divisions);

  if (!targets.ok) return { ok: false, error: targets.error };

  const targetSet = new Set(targets.targetDivisionIds);
  const retained = toRetainedMatches(
    input.matches as readonly RetainableMatch[],
    input.stages,
    input.schedule.days[0]?.date ?? null,
    targetSet,
  );
  const targetStageIds = new Set(
    input.stages.filter((stage) => targetSet.has(stage.divisionId)).map((stage) => stage.id),
  );
  const generationInput = {
    tournamentId: input.tournamentId,
    resources: input.schedule,
    divisions: entries,
    targetDivisionIds: targets.targetDivisionIds,
    existingMatches: input.matches,
    retainedMatches: retained,
    scoredMatches: input.matches
      .filter((match) => targetStageIds.has(match.stageId) && hasRecordedPlay(match)),
  };

  let generated = generateTournamentSchedule({ ...generationInput, drawSnapshots: input.drawSnapshots });
  let redrawnStaleStages = 0;

  if (!generated.ok && 'needsDraw' in generated) {
    const snapshots: Record<string, DrawSnapshot> = { ...input.drawSnapshots };

    for (const request of generated.needsDraw) {
      if (input.drawSnapshots[request.stageId] !== undefined) redrawnStaleStages += 1;
      const rng = input.rng();
      snapshots[request.stageId] = drawRequestedSnapshot(request, rng);
    }

    generated = generateTournamentSchedule({ ...generationInput, drawSnapshots: snapshots });
  }

  if (!generated.ok) {
    if ('needsDraw' in generated) {
      return { ok: false, error: generated.error };
    }
    const unplaced = (generated.diagnostics?.unplaced.length ?? 0) > 0;

    return {
      ok: false,
      error: unplaced && retained.length > 0
        ? `${generated.error}${RETAINED_NO_YIELD_NOTE}`
        : generated.error,
      ...(generated.diagnostics === undefined ? {} : { diagnostics: generated.diagnostics }),
    };
  }

  const renumbered = retained.length > 0 || generated.renumber.length > 0;

  return {
    ok: true,
    targetDivisionIds: targets.targetDivisionIds,
    generated: generated.stages,
    renumber: generated.renumber,
    retained,
    warnings: [
      ...generated.warnings,
      ...(redrawnStaleStages > 0 ? [STALE_DRAW_REDRAWN_WARNING] : []),
      ...(renumbered ? [RENUMBER_NOTICE] : []),
    ],
    matchCount: generated.stages.reduce((total, entry) => total + entry.rows.length, 0),
    redrawnStaleStages,
    statuses,
  };
}
