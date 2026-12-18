/**
 * 首頁「我的賽況」每場賽事卡片的內容（#123）：每支追蹤的隊伍目前最值得看的一場
 * （進行中 → 下一場 → 最近一場），同場雙方都追蹤只出現一次。
 *
 * 對照 iOS App `apps/participant/src/model/follow-view.ts`。資料來源是公開資料契約 v1
 * 的快照（`GET /api/public/v1/tournaments/{code}`），只查表與排序，不推導排名。
 */

import type { PublicMatchV1, PublicTournamentV1 } from './contract/v1';
import { normalizeSlotLabel } from '@participant/model/slot-label';

export type FocusKind = 'playing' | 'next' | 'last';

export const FOCUS_LABELS: Record<FocusKind, string> = { playing: '進行中', next: '下一場', last: '最近一場' };

export interface FollowedMatchRow {
  id: string;
  kind: FocusKind;
  /** 「場次 7」；沒有號碼時為 null。 */
  matchNo: string | null;
  /** 組別（多組別時）與階段名稱、場次說明。 */
  context: string;
  /** 「10/12 09:30」「約 10/12 10:30」「時間待定」。 */
  time: string;
  court: string;
  teamA: string;
  teamB: string;
  /** 哪一邊是追蹤的隊伍（藍底標示）。 */
  teamAFollowed: boolean;
  teamBFollowed: boolean;
  score: string | null;
  /** 這一場裡被追蹤的隊伍（一或兩支）。 */
  followedTeamIds: string[];
}

export interface FollowSummary {
  matches: FollowedMatchRow[];
  /** 追蹤了但還沒有任何比賽的隊伍。 */
  idle: { teamId: string; name: string }[];
}

const TBD = '待定';

/** 輪空、不用打、預留時段都不是一場要看的比賽。 */
function playable(match: PublicMatchV1): boolean {
  return !match.bye && !match.voided && !match.reserved;
}

export function compareMatches(a: PublicMatchV1, b: PublicMatchV1): number {
  const ta = a.scheduledAt ? Date.parse(a.scheduledAt) : Number.POSITIVE_INFINITY;
  const tb = b.scheduledAt ? Date.parse(b.scheduledAt) : Number.POSITIVE_INFINITY;
  if (ta !== tb) return ta - tb;
  const ca = a.courtNo ?? Number.POSITIVE_INFINITY;
  const cb = b.courtNo ?? Number.POSITIVE_INFINITY;
  if (ca !== cb) return ca - cb;
  return (a.matchNo ?? Number.POSITIVE_INFINITY) - (b.matchNo ?? Number.POSITIVE_INFINITY);
}

function focusFor(matches: readonly PublicMatchV1[], teamId: string): { kind: FocusKind; match: PublicMatchV1 } | null {
  const own = matches.filter((m) => playable(m) && (m.teamAId === teamId || m.teamBId === teamId)).sort(compareMatches);
  const playing = own.find((m) => m.status === 'playing');
  if (playing) return { kind: 'playing', match: playing };
  const next = own.find((m) => m.status === 'pending');
  if (next) return { kind: 'next', match: next };
  const done = own.filter((m) => m.status === 'done');
  if (done.length > 0) return { kind: 'last', match: done[done.length - 1] };
  return null;
}

const ORDER: Record<FocusKind, number> = { playing: 0, next: 1, last: 2 };

const clockFormatters = new Map<string, Intl.DateTimeFormat>();

/** `10/12 09:30`（快照時區）；無法解析回 null。 */
export function formatMatchClock(iso: string, timeZone: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  let formatter = clockFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    clockFormatters.set(timeZone, formatter);
  }
  const parts = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.month}/${parts.day} ${String(Number(parts.hour) % 24).padStart(2, '0')}:${parts.minute}`;
}

/** 只回傳仍在快照名單裡的隊伍（失效的另外提示，不標示）。 */
export function currentFollowedIds(snapshot: PublicTournamentV1, teamIds: readonly string[]): string[] {
  const ids = new Set(snapshot.teams.map((t) => t.id));
  return teamIds.filter((id) => ids.has(id));
}

/** `teamIds` 必須已經過濾成目前名單裡的隊伍（`currentFollowedIds`）。 */
export function buildFollowSummary(snapshot: PublicTournamentV1, teamIds: readonly string[]): FollowSummary {
  const teams = new Map(snapshot.teams.map((t) => [t.id, t.name]));
  const stages = new Map(snapshot.stages.map((s) => [s.id, s]));
  const divisions = new Map(snapshot.schedule.divisions.map((d) => [d.id, d.name]));
  const courts = new Map(snapshot.schedule.courts.map((c) => [c.courtNo, c.name]));
  const multiDivision = divisions.size > 1;
  const name = (id: string | null) => (id === null ? TBD : teams.get(id) ?? TBD);

  const byMatch = new Map<string, { kind: FocusKind; match: PublicMatchV1; teamIds: string[] }>();
  const idle: FollowSummary['idle'] = [];

  for (const teamId of teamIds) {
    const focus = focusFor(snapshot.matches, teamId);
    if (!focus) {
      idle.push({ teamId, name: name(teamId) });
      continue;
    }
    const seen = byMatch.get(focus.match.id);
    if (seen) seen.teamIds.push(teamId);
    else byMatch.set(focus.match.id, { ...focus, teamIds: [teamId] });
  }

  const matches = [...byMatch.values()]
    .sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || compareMatches(a.match, b.match))
    .map(({ kind, match, teamIds: ids }): FollowedMatchRow => {
      const stage = stages.get(match.stageId);
      const division = stage ? divisions.get(stage.divisionId) : undefined;
      const clock = match.scheduledAt ? formatMatchClock(match.scheduledAt, snapshot.timeZone) : null;
      const courtName = match.courtNo === null ? undefined : courts.get(match.courtNo);
      const hasScore = match.scoreA !== null || match.scoreB !== null;
      return {
        id: match.id,
        kind,
        matchNo: match.matchNo === null ? null : `場次 ${match.matchNo}`,
        context: [multiDivision ? division : undefined, stage?.name, match.label].filter(Boolean).join(' · '),
        time: clock === null ? '時間待定' : match.exactTime ? clock : `約 ${clock}`,
        court: match.courtNo === null ? '場地待定' : courtName ? `場地 ${match.courtNo} · ${courtName}` : `場地 ${match.courtNo}`,
        teamA: match.teamAId === null ? normalizeSlotLabel(match.slotALabel) ?? TBD : name(match.teamAId),
        teamB: match.teamBId === null ? normalizeSlotLabel(match.slotBLabel) ?? TBD : name(match.teamBId),
        teamAFollowed: match.teamAId !== null && ids.includes(match.teamAId),
        teamBFollowed: match.teamBId !== null && ids.includes(match.teamBId),
        score: hasScore ? `${match.scoreA ?? '—'} : ${match.scoreB ?? '—'}` : null,
        followedTeamIds: ids,
      };
    });

  return { matches, idle };
}
