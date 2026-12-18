import { resolveAdvancement, type AdvancementDrawSnapshot, type AdvancementPlan } from '@/lib/stages/advance';
import type { StageEntryRecord } from '@/lib/stages/repository';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { EndScore } from '@/lib/stages/results';

/** Display availability from the page's existing snapshot; the action rechecks the draw. */
export function redrawAvailability({
  publishedAt, source, target, advancement, entries, matches, snapshot,
}: {
  publishedAt: string | null;
  source: StageRecord;
  target: StageRecord | null;
  advancement: AdvancementPlan;
  entries: readonly StageEntryRecord[];
  matches: readonly (MatchRecord & { endScores?: readonly EndScore[] | null })[];
  /**
   * The receiving stage's current advancement snapshot, as the action reads it:
   * `null` when none exists, `undefined` when it could not be loaded.
   */
  snapshot: Pick<AdvancementDrawSnapshot, 'qualified'> | null | undefined;
}): { visible: boolean; reason: string | null; teamCount: number } {
  const teamCount = advancement.advanceCount ?? 0;
  const visible = target !== null && target.stageOrder > source.stageOrder && teamCount > 0
    && (source.format === 'round_robin' || source.format === 'group_double_elim')
    && (target.format === 'single_elim' || target.format === 'double_elim');
  if (!visible || target === null) return { visible: false, reason: null, teamCount };
  let reason: string | null = null;
  const targetMatches = matches.filter((match) => match.stageId === target.id);
  const targetIds = new Set(entries.filter((entry) => entry.stageId === target.id).map((entry) => entry.teamId));
  const eligibleIds = new Set([...advancement.qualified, ...advancement.contenders].map((candidate) => candidate.teamId));
  const advanced = targetIds.size === teamCount
    && advancement.qualified.every((candidate) => targetIds.has(candidate.teamId))
    && [...targetIds].every((id) => eligibleIds.has(id));
  if (publishedAt === null) reason = '已發布後才能使用。';
  else if (target.config.pairingRule !== 'draw-v1') reason = target.config.pairingRule === 'avoid-v1'
    ? '此階段不是隨機抽籤配對，不提供重抽。' : '此階段使用固定交叉配對，不需要重抽。';
  else if (targetMatches.some((match) => match.status !== 'pending' || match.scoreA !== null || match.scoreB !== null || (match.endScores?.length ?? 0) > 0)) {
    reason = `無法重新抽籤，因為「${target.name}」已有開始或完成的場次。`;
  } else if (advancement.blockedReason !== null || advancement.outstanding > 0 || !advanced || targetMatches.length === 0) {
    reason = '前一階段名次確定並晉級後才能使用。';
  } else if (snapshot === undefined) {
    reason = '無法確認晉級抽籤紀錄，請重新整理頁面。';
  } else if (snapshot === null) {
    reason = '這個階段尚未有可重新抽籤的晉級紀錄，請先完成晉級。';
  } else if (!snapshotMatchesStandings(advancement, snapshot)) {
    reason = '前一階段名次已變更，請先重新執行晉級。';
  }
  return { visible, reason, teamCount };
}

/** Mirrors the action's check that the saved qualifiers still hold the same group and rank. */
function snapshotMatchesStandings(
  advancement: AdvancementPlan,
  snapshot: Pick<AdvancementDrawSnapshot, 'qualified'>,
): boolean {
  const autoIds = new Set(advancement.qualified.map((candidate) => candidate.teamId));
  const picks = snapshot.qualified.map((candidate) => candidate.teamId).filter((teamId) => !autoIds.has(teamId));
  const resolved = resolveAdvancement(advancement, picks);
  if (!resolved.ok) return false;
  const saved = new Map(snapshot.qualified.map((candidate) => [candidate.teamId, `${candidate.group}:${candidate.rank}`]));
  return resolved.qualifiers.length === saved.size
    && resolved.qualifiers.every((candidate) => saved.get(candidate.teamId) === `${candidate.group}:${candidate.rank}`);
}
