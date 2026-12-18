// Frozen declarations from 0edb56d1 (App 2.1.1).
// Keep the runtime reader and its dependencies at the archived revision.
import type { PublicMatchV1, PublicStageV1, PublicTeamV1, PublicTournamentV1 } from '../v1';

// api/client.ts
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseSnapshot(body: unknown): PublicTournamentV1 | null {
  if (!isObject(body) || body.contractVersion !== 1) return null;
  const { tournament, schedule, results } = body;
  if (!isObject(tournament) || typeof tournament.code !== 'string' || typeof tournament.id !== 'string') return null;
  if (typeof tournament.name !== 'string' || typeof body.readAt !== 'string') return null;
  if (!isObject(schedule) || !Array.isArray(schedule.days) || !Array.isArray(schedule.courts) || !Array.isArray(schedule.divisions)) return null;
  if (!Array.isArray(body.teams) || !Array.isArray(body.stages) || !Array.isArray(body.matches) || !Array.isArray(body.summary)) return null;
  if (!isObject(results) || !Array.isArray(results.standings) || !Array.isArray(results.finalPlacements) || !Array.isArray(results.champions)) return null;
  for (const entries of [body.teams, body.stages, body.matches, schedule.divisions]) {
    if (!entries.every(entry => isObject(entry) && typeof entry.id === 'string')) return null;
  }
  if (!results.standings.every(entry => isObject(entry) && typeof entry.stageId === 'string' && Array.isArray(entry.rows))) return null;
  return body as unknown as PublicTournamentV1;
}

// model/labels.ts
export const OTHER = '其他';

export type MatchBadge = 'bye' | 'voided' | 'reserved' | 'playing' | 'done' | 'pending' | 'other';

const BADGE_LABELS: Record<MatchBadge, string> = {
  bye: '輪空',
  voided: '不用打',
  reserved: '保留時段',
  playing: '進行中',
  done: '已完賽',
  pending: '待賽',
  other: OTHER,
};

export function matchBadge(match: Pick<PublicMatchV1, 'bye' | 'voided' | 'reserved' | 'status'>): MatchBadge {
  if (match.bye) return 'bye';
  if (match.voided) return 'voided';
  if (match.reserved) return 'reserved';
  switch (match.status) {
    case 'playing':
    case 'done':
    case 'pending':
      return match.status;
    default:
      return 'other';
  }
}

export function matchBadgeLabel(badge: MatchBadge): string {
  return BADGE_LABELS[badge];
}

// model/outcome.ts
export function matchOutcome({ status, scoreA, scoreB }: {
  status: string; scoreA: number | null; scoreB: number | null;
}): 'a' | 'b' | 'draw' | null {
  if (status !== 'done' || scoreA === null || scoreB === null) return null;
  if (scoreA === scoreB) return 'draw';
  return scoreA > scoreB ? 'a' : 'b';
}

// model/format.ts
const FALLBACK_OFFSET_MINUTES: Record<string, number> = { 'Asia/Taipei': 480 };

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(iso: string, timeZone: string): WallClock | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    let formatter = formatters.get(timeZone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        hourCycle: 'h23',
      });
      formatters.set(timeZone, formatter);
    }
    const parts = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]));
    return {
      year: Number(parts.year),
      month: Number(parts.month),
      day: Number(parts.day),
      hour: Number(parts.hour) % 24,
      minute: Number(parts.minute),
    };
  } catch {
    const shifted = new Date(date.getTime() + (FALLBACK_OFFSET_MINUTES[timeZone] ?? 0) * 60000);
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
    };
  }
}

const pad = (n: number) => String(n).padStart(2, '0');

export function formatClock(iso: string | null, timeZone: string): string | null {
  if (!iso) return null;
  const t = wallClock(iso, timeZone);
  return t ? `${pad(t.hour)}:${pad(t.minute)}` : null;
}

export function matchTime(scheduledAt: string | null, exactTime: boolean, timeZone: string): string | null {
  const clock = formatClock(scheduledAt, timeZone);
  if (clock === null) return null;
  return exactTime ? clock : `約 ${clock}`;
}

// model/view.ts
export const TBD = '待定';

export interface Lookup {
  teams: Map<string, PublicTeamV1>;
  stages: Map<string, PublicStageV1>;
  divisions: Map<string, string>;
  courts: Map<number, string | null>;
  /** 有兩個以上組別時，場次要標組別名稱。 */
  multiDivision: boolean;
}

export function buildLookup(snapshot: PublicTournamentV1): Lookup {
  const divisions = new Map(snapshot.schedule.divisions.map((d) => [d.id, d.name]));
  return {
    teams: new Map(snapshot.teams.map((t) => [t.id, t])),
    stages: new Map(snapshot.stages.map((s) => [s.id, s])),
    divisions,
    courts: new Map(snapshot.schedule.courts.map((c) => [c.courtNo, c.name])),
    multiDivision: divisions.size > 1,
  };
}

export function teamName(lookup: Lookup, teamId: string | null): string {
  if (teamId === null) return TBD;
  return lookup.teams.get(teamId)?.name ?? TBD;
}

export function courtLabel(lookup: Lookup, courtNo: number | null): string {
  if (courtNo === null) return '場地待定';
  const name = lookup.courts.get(courtNo);
  return name ? `場地 ${courtNo} · ${name}` : `場地 ${courtNo}`;
}

export interface MatchSide {
  name: string;
  /** 待定時的來源說明（「「預賽」第 1 名」）。 */
  hint: string | null;
  teamId: string | null;
  winner: boolean;
}

export interface MatchRow {
  /** 只在和局出現，保留舊資料的 model 形狀。 */
  outcome?: 'draw';
  id: string;
  /** 「場次 7」；輪空沒有號碼。 */
  matchNo: string | null;
  label: string;
  /** 階段名稱，多組別時前面加組別。 */
  context: string;
  time: string;
  court: string;
  /** 主辦方場地名稱；未命名時「場地 N」，未分配時「場地待定」。 */
  courtName: string;
  courtNo: number | null;
  badge: MatchBadge;
  badgeLabel: string;
  conditional: boolean;
  a: MatchSide;
  b: MatchSide;
  /** 有任一邊比分時 `13 : 5`，缺的一邊 `—`。 */
  score: string | null;
  /** 瑞士 V2 輪空比分，實隊分數在前。 */
  byeScore?: string;
}

function side(lookup: Lookup, teamId: string | null, slotLabel: string | null, winner: boolean): MatchSide {
  const known = teamId !== null && lookup.teams.has(teamId);
  return {
    name: known ? teamName(lookup, teamId) : TBD,
    hint: known ? null : slotLabel,
    teamId: known ? teamId : null,
    winner,
  };
}

export function matchRow(lookup: Lookup, match: PublicMatchV1, timeZone: string): MatchRow {
  const stage = lookup.stages.get(match.stageId);
  const division = stage ? lookup.divisions.get(stage.divisionId) : undefined;
  const context = [lookup.multiDivision ? division : undefined, stage?.name].filter(Boolean).join(' · ');
  const badge = matchBadge(match);
  const hasScore = match.scoreA !== null || match.scoreB !== null;
  const outcome = badge === 'done' ? matchOutcome(match) : null;
  const bye = match.byeScore;
  const byeScore = stage?.format === 'swiss' && badge === 'bye' && (match.teamAId === null) !== (match.teamBId === null)
    && bye && Number.isFinite(bye.a) && Number.isFinite(bye.b)
    ? match.teamAId === null ? `${bye.b} : ${bye.a}` : `${bye.a} : ${bye.b}`
    : undefined;
  return {
    id: match.id,
    matchNo: match.matchNo === null ? null : `場次 ${match.matchNo}`,
    label: match.label,
    context,
    time: match.bye ? '不佔用時間' : matchTime(match.scheduledAt, match.exactTime, timeZone) ?? '時間待定',
    court: match.bye ? '不佔用場地' : courtLabel(lookup, match.courtNo),
    courtName: match.courtNo === null || match.bye ? '場地待定' : lookup.courts.get(match.courtNo) || `場地 ${match.courtNo}`,
    courtNo: match.bye ? null : match.courtNo,
    badge,
    badgeLabel: matchBadgeLabel(badge),
    conditional: match.conditional && !match.reserved,
    ...(outcome === 'draw' ? { outcome } : {}),
    a: side(lookup, match.teamAId, match.slotALabel, outcome === 'a'),
    b: side(lookup, match.teamBId, match.slotBLabel, outcome === 'b'),
    ...(byeScore === undefined ? {} : { byeScore }),
    score: hasScore && !match.reserved ? `${match.scoreA ?? '—'} : ${match.scoreB ?? '—'}` : null,
  };
}

// model/matchDisplay.ts
export interface MatchDisplayOptions {
  showScore?: boolean; scoreAtEnd?: boolean; showResult?: boolean; showDone?: boolean;
}

export function matchDisplay(row: MatchRow, context: string, options: MatchDisplayOptions = {}) {
  const score = options.showScore && (!options.scoreAtEnd || row.badge === 'done') ? row.score : null;
  return {
    meta: [row.matchNo ?? '場次待定', context].filter(Boolean).join(' · '),
    court: row.courtNo === null ? row.court : `${row.courtNo} 號場`,
    a: row.a.name, b: row.b.name, score,
    draw: !!score && row.outcome === 'draw',
    decided: !!(options.showResult && row.badge === 'done' && (row.a.winner || row.b.winner)),
    winnerA: !!(options.showResult && row.badge === 'done' && row.a.winner),
    winnerB: !!(options.showResult && row.badge === 'done' && row.b.winner),
    playing: row.badge === 'playing', done: !!options.showDone && row.badge === 'done',
  };
}

export function cardDisplay(row: MatchRow) {
  const sides = row.badge !== 'reserved';
  return { time: row.time, court: row.court, meta: [row.matchNo, row.context, row.label].filter(Boolean).join(' · '),
    sides, a: sides ? row.a : null, b: sides ? row.b : null, score: sides ? row.score : null,
    badge: row.badge, badgeLabel: row.badgeLabel, conditional: row.conditional };
}
