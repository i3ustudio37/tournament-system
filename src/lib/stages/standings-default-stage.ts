/**
 * Which stage tab the organizer standings page opens on (#93 W4).
 *
 * Normally the last stage (the final placements). But when an earlier stage
 * has finished and its advancement list is still waiting to be sent, the
 * 「送出晉級名單」 panel lives on that stage's tab — open there instead, or the
 * director lands on an empty final and never finds the button.
 */
export interface StandingsStageState {
  stageId: string;
  /** The stage feeds a later one with an advancement count. */
  advances: boolean;
  /** `AdvancementPlan.blockedReason`; null once the stage is finished and the list can be sent. */
  blockedReason: string | null;
  /** Teams already placed in the next stage. */
  advancedCount: number;
}

export function awaitingAdvancementStageId(stages: readonly StandingsStageState[]): string | null {
  return stages.find((stage) => stage.advances && stage.blockedReason === null && stage.advancedCount === 0)?.stageId ?? null;
}
