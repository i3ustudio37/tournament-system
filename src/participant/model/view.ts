/**
 * 公開快照 → 畫面要顯示的東西。只做查表、分組、排序與文字；
 * 排名、晉級、最終名次、冠軍一律照 `results` 原樣顯示，不在 App 推導（規格 §3.2）。
 * 待定一律顯示「待定」，不臆測。
 */
import type {
  PublicMatchV1,
  PublicStageV1,
  PublicStandingRowV1,
  PublicStandingsTableV1,
  PublicTeamStaffV1,
  PublicTeamV1,
  PublicTournamentV1,
} from '@contract/v1';
import { advancementLabel, matchBadge, matchBadgeLabel, stageProgressLabel, unitLines, type MatchBadge } from './labels';
import { adjustmentOf, anyAdjustmentOf } from './adjustments';
import { matchOutcome } from './outcome';
import { dateKey, formatDay, formatMinute, matchTime } from './format';
import { formatEventDayTitle } from './event-day-title';
import { stageGroupLabel } from './group-label';
import { matchTitle, type MatchTitle } from './match-title';
import { normalizeSlotLabel } from './slot-label';
import { isSwissV3Order, SWISS_V3_TERMS } from './tiebreakTerms';

export const TBD = '待定';

export interface Lookup {
  teams: Map<string, PublicTeamV1>;
  stages: Map<string, PublicStageV1>;
  divisions: Map<string, string>;
  courts: Map<number, string | null>;
  lastWinnersRounds: ReadonlyMap<string, number>;
  groupLabel(stageId: string, groupNo: number | null): string | null;
  /** 有兩個以上組別時，場次要標組別名稱。 */
  multiDivision: boolean;
}

export function buildLookup(snapshot: PublicTournamentV1): Lookup {
  const divisions = new Map(snapshot.schedule.divisions.map((d) => [d.id, d.name]));
  const stages = new Map(snapshot.stages.map((s) => [s.id, s]));
  const lastWinnersRounds = new Map<string, number>();
  for (const match of snapshot.matches) {
    if (stages.get(match.stageId)?.format !== 'single_elim') continue;
    const region = match.titleMeta?.region ?? match.bracket?.region;
    const round = match.titleMeta?.bracketRound ?? match.bracket?.round;
    if (region === 'winners' && round !== undefined && Number.isSafeInteger(round) && round > (lastWinnersRounds.get(match.stageId) ?? 0)) {
      lastWinnersRounds.set(match.stageId, round);
    }
  }
  const legacyGroupLabels = new Map<string, string | null>();
  return {
    teams: new Map(snapshot.teams.map((t) => [t.id, t])),
    stages,
    divisions,
    courts: new Map(snapshot.schedule.courts.map((c) => [c.courtNo, c.name])),
    multiDivision: divisions.size > 1,
    lastWinnersRounds,
    groupLabel(stageId, groupNo) {
      if (groupNo === null) return null;
      const key = `${stageId}:${groupNo}`;
      const cached = legacyGroupLabels.get(key);
      if (cached !== undefined) return cached;
      const label = stageGroupLabel(snapshot, stageId, groupNo);
      legacyGroupLabels.set(key, label);
      return label;
    },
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

// ---- 賽程 ----------------------------------------------------------------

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
  /** Populated by matchRow. Synthetic rows may omit it. */
  title?: MatchTitle;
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

export function matchSideDisplayName(side: MatchSide): string {
  return side.teamId === null && side.name === TBD ? side.hint || side.name : side.name;
}

function side(lookup: Lookup, teamId: string | null, slotLabel: string | null, winner: boolean): MatchSide {
  const known = teamId !== null && lookup.teams.has(teamId);
  return {
    name: known ? teamName(lookup, teamId) : TBD,
    hint: known ? null : normalizeSlotLabel(slotLabel),
    teamId: known ? teamId : null,
    winner,
  };
}

export function matchRowTitle(lookup: Lookup, match: PublicMatchV1): MatchTitle {
  const stage = lookup.stages.get(match.stageId);
  const meta = match.titleMeta;
  const bracket = match.bracket;
  return matchTitle({
    stageName: stage?.name,
    format: stage?.format,
    roundNo: match.roundNo,
    region: meta?.region ?? bracket?.region,
    bracketRound: meta?.bracketRound ?? bracket?.round,
    lastWinnersRound: lookup.lastWinnersRounds.get(match.stageId),
    groupLabel: meta?.groupLabel ?? (stage?.format === 'round_robin' || stage?.format === 'group_double_elim'
      ? lookup.groupLabel(match.stageId, match.groupNo ?? bracket?.group ?? null) : null),
    cycles: stage?.cycles,
    cycleNo: match.cycleNo,
    placeFrom: meta?.placeFrom,
    placeTo: meta?.placeTo,
    classificationSemi: meta?.classificationSemi,
  });
}

export function matchRow(lookup: Lookup, match: PublicMatchV1, timeZone: string): MatchRow & { title: MatchTitle } {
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
    title: matchRowTitle(lookup, match),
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

export interface ScheduleDay {
  /** `YYYY-MM-DD`；沒有時間的比賽歸在 `null`（日期待定）。 */
  date: string | null;
  title: string;
  /** 這一天有比賽的場地號碼，由小到大；有場地待定的比賽時最後多一個 `null`。 */
  courts: (number | null)[];
  matches: MatchRow[];
}

export interface Schedule {
  days: ScheduleDay[];
  /** 輪空不佔場地與時間，另外列出。 */
  byes: MatchRow[];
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

/** 依日期分天，天內依時間、場地、場次排序（與公開頁一樣：先時間，同時段依場地）。 */
export function buildSchedule(snapshot: PublicTournamentV1, lookup: Lookup = buildLookup(snapshot)): Schedule {
  const { timeZone } = snapshot;
  const byDate = new Map<string | null, PublicMatchV1[]>();
  const byes: PublicMatchV1[] = [];

  for (const match of snapshot.matches) {
    if (match.bye) {
      byes.push(match);
      continue;
    }
    const key = dateKey(match.scheduledAt, timeZone);
    const list = byDate.get(key) ?? [];
    list.push(match);
    byDate.set(key, list);
  }

  const dates = [...byDate.keys()].sort((a, b) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)));
  const eventDays = new Map(snapshot.schedule.days.map((d) => [d.date, d.dayOrder]));

  const days = dates.map((date): ScheduleDay => {
    const matches = byDate.get(date)!.sort(compareMatches);
    const courtNos = [...new Set(matches.map((m) => m.courtNo))];
    const placed = courtNos.filter((c): c is number => c !== null).sort((x, y) => x - y);
    const dayOrder = date === null ? undefined : eventDays.get(date);
    return {
      date,
      title: date === null ? '日期待定' : `${dayOrder ? `第 ${dayOrder} 天 · ` : ''}${formatDay(date)}`,
      courts: courtNos.includes(null) ? [...placed, null] : placed,
      matches: matches.map((m) => matchRow(lookup, m, timeZone)),
    };
  });

  return { days, byes: byes.sort(compareMatches).map((m) => matchRow(lookup, m, timeZone)) };
}

// ---- 積分榜 ----------------------------------------------------------------

/** #67 比序數值欄（瑞士制）；`criterion` 是契約的固定詞彙。 */
export interface ValueColumn {
  criterion: string;
  label: string;
}

export interface StandingsRow {
  swissValues?: SwissRankValues;
  rank: number;
  /** 同一張表有別隊同名次（「1 並列」，#118）。 */
  tied: boolean;
  tiedPending: boolean;
  /** 名次由主辦方記錄的加賽或抽籤決定。 */
  resolution: '加賽' | '抽籤' | null;
  teamId: string;
  team: string;
  played: number;
  won: number;
  lost: number;
  drawn?: number;
  points?: number;
  pointsFor: number;
  pointsAgainst: number;
  pointsDiff: string;
  /** 全組商率（參考），小數 3 位；失分 0 或舊伺服器為 `null`。 */
  pointsRatio: string | null;
  /** 和下一名分開的比序項目。 */
  decidedBy: string | null;
  /** 依 `valueColumns` 順序的數值文字；沒有數值為 `—`。 */
  values: string[];
  /** `phoneColumn` 的數值文字。 */
  phoneValue: string | null;
  advancement: string | null;
  /** #168 主辦方調整標記（例如「主辦方調整・棄賽」），沒有為 `null`。 */
  adjustment: string | null;
}

/** 瑞士比序代碼來自公開的表級文字及列級數值。 */
export const SWISS_RANK_LABELS = {
  ow: '對手勝場',
  owc1: '對手勝場（去最低）',
  owm: '對手勝場（中間）',
  oow: '對手的對手勝場',
  bow: '打敗對手的勝場',
  prog: '累進分',
  pd: '得失分差',
  pr: '商率',
  pf: '得分',
  h2h: '兩隊對戰',
} as const;
export type SwissRankCriterion = keyof typeof SWISS_RANK_LABELS;
export type SwissRankValues = Partial<Record<SwissRankCriterion, number | null>>;
export const LEGACY_SWISS_RANK_CRITERIA = ['pd', 'pf', 'h2h'] as const satisfies readonly SwissRankCriterion[];

const SWISS_WORD_PREFIXES = [
  ['對手勝場去最低', 'owc1'], ['對手勝場中間值', 'owm'],
  ['得失分商率', 'pr'], ['小分差', 'pd'],
  ...Object.entries(SWISS_RANK_LABELS)
    .sort(([, a], [, b]) => b.length - a.length)
    .map(([code, label]) => [label, code as SwissRankCriterion] as const),
] satisfies readonly (readonly [string, SwissRankCriterion])[];

function swissCriteriaFromWords(words: string[] | null | undefined): SwissRankCriterion[] {
  if (words && isSwissV3Order(words)) {
    // v3 的表級完整名稱與賽制摘要縮寫都以「勝場」開頭，並以加賽／抽籤結尾。
    return [...new Set(words.flatMap(word => {
      const code = Object.entries(SWISS_V3_TERMS).find(([, { full, short }]) => word === full || word === short)?.[0];
      return code ? [code as SwissRankCriterion] : [];
    }))];
  }
  return [...new Set((words ?? []).flatMap((word) => {
    const code = SWISS_WORD_PREFIXES.find(([prefix]) => word.startsWith(prefix))?.[1];
    return code ? [code] : [];
  }))];
}

export interface StandingsTable {
  swissCriteria?: readonly SwissRankCriterion[];
  confirmation?: PublicStandingsTableV1['confirmation'];
  key: string;
  title: string;
  /** 還有比賽沒打完：名次暫定。 */
  provisional: boolean;
  outstanding: number;
  note: string | null;
  /** 這張表套用的比序（#19）；舊伺服器沒有時為 `null`。 */
  tiebreakers: string[] | null;
  tiebreakNote?: string;
  /** 寬版的比序數值欄（不含已有欄位的小分差、得分）。 */
  valueColumns: ValueColumn[];
  /** 手機多出的一欄：第一個比序項目（不含小分差），同網頁；沒有比序數值為 `null`。 */
  phoneColumn: ValueColumn | null;
  /** 寬版顯示全組商率欄（只有兩隊對戰類的循環比序）。 */
  showRatio: boolean;
  /** 寬版顯示「比序」欄（有任一列 `decidedBy`）。 */
  showDecidedBy: boolean;
  /** #330：表下寫「比序相同，由大會加賽決定最終名次」（伺服器 `tiePlayoffNotice`，沒有時 `tiePlayoffShown`）。 */
  tiePlayoff: boolean;
  rows: StandingsRow[];
}

export function numericRankStatus({ outstanding, provisional }: Pick<StandingsTable, 'outstanding' | 'provisional'>) {
  return outstanding > 0 ? `暫定 · 尚有 ${outstanding} 場未完成` : provisional ? '暫定' : '已完成';
}

/**
 * #330：較舊的伺服器沒有 `tiePlayoffNotice` 時的估計，比照網站 `showsTiePlayoffNotice`。有加賽紀錄決定的名次；或這張表打完、
 * 比序用完仍並列（2–8 隊、都出賽過），而且這個並列會決定名次：沒有下一階段，
 * 或並列跨過保證晉級線。公開資料沒有跨組待選名額，所以只看保證名額。
 */
export function tiePlayoffShown(
  table: Pick<PublicStandingsTableV1, 'outstanding' | 'guaranteedPlaces'> & {
    rows: Pick<PublicStandingRowV1, 'rank' | 'played' | 'tieResolution'>[];
  },
): boolean {
  if (table.rows.some((row) => row.tieResolution === 'playoff' || row.tieResolution === 'lot')) return true;
  if (table.outstanding > 0) return false;
  const clusters = new Map<number, Pick<PublicStandingRowV1, 'played'>[]>();
  for (const row of table.rows) clusters.set(row.rank, [...(clusters.get(row.rank) ?? []), row]);
  return [...clusters].some(([rank, rows]) => {
    if (rows.length < 2 || rows.length > 8 || rows.some((row) => row.played === 0)) return false;
    const line = table.guaranteedPlaces;
    return line === null || (rank <= line && rank + rows.length - 1 > line);
  });
}

function stageTitle(lookup: Lookup, stageId: string | null): string {
  if (stageId === null) return '';
  const stage = lookup.stages.get(stageId);
  if (!stage) return '';
  const division = lookup.multiDivision ? lookup.divisions.get(stage.divisionId) : undefined;
  return [division, stage.name].filter(Boolean).join(' · ');
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/** 一個比序數值的文字（同網頁 `swissValueText`）。 */
export function tiebreakValueText(criterion: string, value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (criterion === 'pd') return signed(value);
  if (criterion === 'pr') return value.toFixed(2);
  return String(value);
}

/** 已有欄位的項目不再重複一欄（小分差＝分差、得分）。 */
const SHOWN_ELSEWHERE = new Set(['pd', 'pf']);

const RESOLUTION: Record<string, '加賽' | '抽籤'> = { playoff: '加賽', lot: '抽籤' };

export function isPendingTie(tiePlayoff: boolean, tied: boolean, decidedBy: string | null): boolean {
  return tiePlayoff && tied && decidedBy === null;
}

export function buildStandings(snapshot: PublicTournamentV1, lookup: Lookup = buildLookup(snapshot)): StandingsTable[] {
  const stageSummaries = snapshot.summary?.flatMap(({ stages }) => stages) ?? [];
  return snapshot.results.standings.map((table) => {
    const title = [stageTitle(lookup, table.stageId), table.groupLabel ? `${table.groupLabel} 組` : null]
      .filter(Boolean)
      .join(' · ');
    const provisional = table.provisional ?? table.outstanding > 0;
    const notes = [
      table.outstanding > 0 ? `尚有 ${table.outstanding} 場未完成，名次暫定` : provisional ? '名次暫定' : null,
      table.guaranteedPlaces !== null ? `前 ${table.guaranteedPlaces} 名晉級` : null,
    ].filter(Boolean);

    // 欄位順序取第一列有數值的列（同一張表的每一列順序相同）。
    const sample = table.rows.find((r) => Array.isArray(r.tiebreakValues) && r.tiebreakValues.length > 0)?.tiebreakValues ?? [];
    const all: ValueColumn[] = sample
      .filter((v) => typeof v?.criterion === 'string')
      .map((v) => ({ criterion: v.criterion, label: typeof v.label === 'string' ? v.label : v.criterion }));
    const valueColumns = all.filter((c) => !SHOWN_ELSEWHERE.has(c.criterion));
    const phoneColumn = all.find((c) => c.criterion !== 'pd') ?? null;

    const tiebreakers = Array.isArray(table.tiebreakers) ? table.tiebreakers : null;
    let swissCriteria: readonly SwissRankCriterion[] | undefined;
    const stageSummary = stageSummaries.find((stage) => stage.stageId === table.stageId);
    if (table.stageId !== null && lookup.stages.get(table.stageId)?.format === 'swiss') {
      const tableCriteria = swissCriteriaFromWords(tiebreakers);
      const stageWords = stageSummary?.tiebreakers;
      const stageCriteria = swissCriteriaFromWords(stageWords);
      const rowCriteria = all.map(({ criterion }) => criterion)
        .filter((criterion): criterion is SwissRankCriterion => Object.hasOwn(SWISS_RANK_LABELS, criterion));
      if (isSwissV3Order(tiebreakers) || tableCriteria.length) swissCriteria = tableCriteria;
      else if (isSwissV3Order(stageWords) || stageCriteria.length) swissCriteria = stageCriteria;
      else swissCriteria = rowCriteria.length ? rowCriteria : LEGACY_SWISS_RANK_CRITERIA;
    }
    // #330：伺服器給的 `tiePlayoffNotice` 是唯一依據；較舊的伺服器沒有這個 key 才自己估。
    const tiePlayoff = typeof table.tiePlayoffNotice === 'boolean' ? table.tiePlayoffNotice : tiePlayoffShown(table);
    const rankCount = new Map<number, number>();
    for (const row of table.rows) rankCount.set(row.rank, (rankCount.get(row.rank) ?? 0) + 1);

    const rows = table.rows.map((row): StandingsRow => {
      const byCriterion = new Map((Array.isArray(row.tiebreakValues) ? row.tiebreakValues : []).map((v) => [v.criterion, v.value]));
      const tied = (rankCount.get(row.rank) ?? 0) > 1;
      const resolution = (row.tieResolution && RESOLUTION[row.tieResolution]) || null;
      const decidedBy = typeof row.decidedBy === 'string' && row.decidedBy !== '' ? row.decidedBy : null;
      return {
        rank: row.rank,
        tied,
        tiedPending: isPendingTie(tiePlayoff, tied, decidedBy ?? resolution),
        resolution,
        teamId: row.teamId,
        team: teamName(lookup, row.teamId),
        played: row.played,
        won: row.won,
        lost: row.lost,
        ...(row.points !== undefined ? { drawn: row.drawn ?? 0, points: row.points } : {}),
        pointsFor: row.pointsFor,
        pointsAgainst: row.pointsAgainst,
        pointsDiff: signed(row.pointsDiff),
        pointsRatio: typeof row.pointsRatio === 'number' ? row.pointsRatio.toFixed(2) : null,
        decidedBy,
        ...(swissCriteria ? { swissValues: Object.fromEntries(byCriterion) } : {}),
        values: valueColumns.map((c) => tiebreakValueText(c.criterion, byCriterion.get(c.criterion))),
        phoneValue: phoneColumn && tiebreakValueText(phoneColumn.criterion, byCriterion.get(phoneColumn.criterion)),
        advancement: advancementLabel(row.advancement),
        adjustment: adjustmentOf(snapshot.advancementAdjustments, table.stageId, row.teamId),
      };
    });

    return {
      key: `${table.stageId}:${table.groupNo ?? 'all'}`,
      title,
      provisional,
      outstanding: table.outstanding,
      ...(table.confirmation === undefined ? {} : { confirmation: table.confirmation }),
      note: notes.length > 0 ? notes.join(' · ') : null,
      tiebreakers,
      ...(tiebreakers?.[0] === '積分' && stageSummary?.tiebreakNote ? { tiebreakNote: stageSummary.tiebreakNote } : {}),
      ...(swissCriteria ? { swissCriteria } : {}),
      valueColumns,
      phoneColumn,
      showRatio: all.length === 0 && (tiebreakers ?? []).some((t) => t.includes('商率')),
      showDecidedBy: rows.some((r) => r.decidedBy !== null),
      tiePlayoff,
      rows,
    };
  });
}

/**
 * 積分榜上方的比序說明：每張表都一樣時說一次（`shared`），不一樣時每張表各自說
 * （同網頁 `standingsIntro`）。舊伺服器沒有每張表的比序 → 用組別摘要。
 */
export function standingsTiebreakers(
  snapshot: PublicTournamentV1,
  tables: StandingsTable[],
): { shared: string | null; perTable: boolean } {
  const lists = tables.map((t) => t.tiebreakers);
  if (lists.length > 0 && lists.every((l) => l !== null)) {
    const texts = new Set(lists.map((l) => l!.join(' → ')));
    if (texts.size === 1) return { shared: `比序：${[...texts][0]}`, perTable: false };
    return { shared: null, perTable: true };
  }
  return { shared: snapshot.summary.length === 1 ? `比序：${snapshot.summary[0].tiebreakers.join(' → ')}` : null, perTable: false };
}

// ---- 總名次（#19） -------------------------------------------------------------

export interface OverallList {
  confirmation?: 'reference' | 'confirmed';
  key: string;
  /** 組別名稱，供「現在」摘要使用，單一組別也保留。 */
  divisionName: string | null;
  awardPlaces: number | null;
  /** 組別名稱；單一組別時為 `null`。 */
  title: string | null;
  complete: boolean;
  bands: {
    key: string;
    startPlace: number;
    place: string;
    teams: { teamId: string; name: string; adjustment: string | null }[];
    tied: boolean;
    /** 只有設了頒獎名額 X、且這一段的起始名次大於 X 時才是 `false`（並列段跨過 X 仍算頒獎）。 */
    awarded: boolean;
  }[];
  /** 「取 X 名頒獎，其餘名次僅供參考」；沒有頒獎名額時為 `null`。 */
  awardLine: string | null;
  /** 取消資格的隊伍（不佔名次，放在最後），依伺服器給的順序。 */
  disqualified: { teamId: string; name: string }[];
}

export const OVERALL_REFERENCE_ONLY = '僅供參考';
export const OVERALL_DISQUALIFIED_PLACE = '取消資格';

/** 「第 9–12 名（並列）」；同一段的隊伍合成一列。 */
export function overallPlaceLabel(place: number, bandEnd: number | null): string {
  return bandEnd === null ? `第 ${place} 名` : `第 ${place}–${bandEnd} 名（並列）`;
}

export function buildOverall(snapshot: PublicTournamentV1, lookup: Lookup = buildLookup(snapshot)): OverallList[] {
  const lists = Array.isArray(snapshot.results.overallPlacements) ? snapshot.results.overallPlacements : [];
  return lists.map((entry, i) => {
    const bands: OverallList['bands'] = [];
    // 較舊的伺服器沒有這兩個欄位：一律當作沒設頒獎名額、沒有取消資格的隊伍。
    const x = typeof entry.awardPlaces === 'number' && Number.isInteger(entry.awardPlaces) && entry.awardPlaces >= 1 ? entry.awardPlaces : null;
    const dq = Array.isArray(entry.disqualified) ? entry.disqualified : [];
    for (const p of Array.isArray(entry.places) ? entry.places : []) {
      const place = overallPlaceLabel(p.place, p.bandEnd ?? null);
      const team = { teamId: p.teamId, name: teamName(lookup, p.teamId), adjustment: anyAdjustmentOf(snapshot.advancementAdjustments, p.teamId) };
      const last = bands[bands.length - 1];
      if (last && last.place === place) last.teams.push(team);
      else bands.push({ key: `${p.place}:${bands.length}`, startPlace: p.place, place, teams: [team], tied: false, awarded: x === null || p.place <= x });
    }
    for (const band of bands) band.tied = band.teams.length > 1;
    return {
      key: `${entry.divisionId ?? 'all'}:${i}`,
      divisionName: entry.divisionId !== null ? lookup.divisions.get(entry.divisionId) ?? null : null,
      awardPlaces: x,
      title: entry.divisionId !== null && lookup.multiDivision ? lookup.divisions.get(entry.divisionId) ?? null : null,
      complete: entry.complete,
      ...(entry.confirmation === undefined ? {} : { confirmation: entry.confirmation }),
      bands,
      awardLine: x === null ? null : `取 ${x} 名頒獎，其餘名次${OVERALL_REFERENCE_ONLY}`,
      disqualified: dq.map((teamId) => ({ teamId, name: teamName(lookup, teamId) })),
    };
  });
}

// ---- 最終名次與冠軍 -------------------------------------------------------

export interface PlacementList {
  confirmation?: 'reference' | 'confirmed';
  key: string;
  title: string;
  status: string;
  rows: { key: string; place: string; team: string; teamId: string | null; group: string | null; adjustment: string | null }[];
}

/** `places: null` → `1..scope` 全部待定（規格 §3.2）；同一名次多筆照樣列出，寫「並列第 N 名」（#118）。 */
export function buildPlacements(snapshot: PublicTournamentV1, lookup: Lookup = buildLookup(snapshot)): PlacementList[] {
  return snapshot.results.finalPlacements.map((entry) => {
    const places =
      entry.places ?? Array.from({ length: Math.max(0, entry.scope) }, (_, i) => ({ place: i + 1, teamId: null, groupNo: null }));
    const count = new Map<number, number>();
    for (const p of places) count.set(p.place, (count.get(p.place) ?? 0) + 1);
    return {
      key: entry.stageId,
      ...(entry.confirmation === undefined ? {} : { confirmation: entry.confirmation }),
      title: stageTitle(lookup, entry.stageId),
      status: entry.complete ? '已完成' : entry.outstanding > 0 ? `暫定 · 尚有 ${entry.outstanding} 場未完成` : '暫定',
      rows: places.map((p, i) => ({
        key: `${p.place}:${i}`,
        place: (count.get(p.place) ?? 0) > 1 ? `並列第 ${p.place} 名` : `第 ${p.place} 名`,
        team: teamName(lookup, p.teamId),
        teamId: p.teamId !== null && lookup.teams.has(p.teamId) ? p.teamId : null,
        group: p.groupNo === null ? null : `第 ${p.groupNo} 組`,
        adjustment: adjustmentOf(snapshot.advancementAdjustments, entry.stageId, p.teamId),
      })),
    };
  });
}

export interface ChampionRow {
  key: string;
  /** 組別名稱；沒有組別的賽事為 `null`。 */
  division: string | null;
  team: string;
  teamId: string | null;
  stage: string | null;
}

export function buildChampions(snapshot: PublicTournamentV1, lookup: Lookup = buildLookup(snapshot)): ChampionRow[] {
  return snapshot.results.champions.map((c, i) => ({
    key: `${c.divisionId ?? 'all'}:${i}`,
    division: c.divisionId === null ? null : lookup.divisions.get(c.divisionId) ?? null,
    team: teamName(lookup, c.teamId),
    teamId: c.teamId !== null && lookup.teams.has(c.teamId) ? c.teamId : null,
    stage: c.stageId === null ? null : lookup.stages.get(c.stageId)?.name ?? null,
  }));
}

// ---- 資訊：隊職員、賽事單位、賽制摘要 --------------------------------------

export interface RosterTeam {
  id: string;
  name: string;
  org: string | null;
  teamNo: number;
  /** 「公開組 · A 組」：多組別時的組別名稱，加上積分榜上這隊所在的小組；都沒有為 `null`。 */
  meta: string | null;
  lines: { label: string; value: string }[];
}

export interface RosterDivision {
  key: string;
  title: string | null;
  teams: RosterTeam[];
}

function staffLines(staff: PublicTeamStaffV1 | undefined): { label: string; value: string }[] {
  if (!staff) return [];
  const lines: { label: string; value: string }[] = [];
  if (staff.leader) lines.push({ label: '領隊', value: staff.leader });
  if (staff.manager) lines.push({ label: '管理', value: staff.manager });
  if (staff.coach) lines.push({ label: '教練', value: staff.coach });
  const members = Array.isArray(staff.members) ? staff.members.filter((m) => typeof m === 'string' && m.trim() !== '') : [];
  if (members.length > 0) lines.push({ label: '隊員', value: members.join('、') });
  return lines;
}

/** 依組別順序；組內保持契約順序（teamNo）。 */
export function buildRoster(snapshot: PublicTournamentV1, lookup: Lookup = buildLookup(snapshot)): RosterDivision[] {
  const order = [...snapshot.schedule.divisions].sort((a, b) => a.divisionOrder - b.divisionOrder).map((d) => d.id);
  const groups = new Map<string, PublicTeamV1[]>();
  for (const team of snapshot.teams) {
    const list = groups.get(team.divisionId) ?? [];
    list.push(team);
    groups.set(team.divisionId, list);
  }
  const keys = [...order.filter((id) => groups.has(id)), ...[...groups.keys()].filter((id) => !order.includes(id))];
  // 小組：取積分榜裡這隊所在、最早階段的組名。
  const stageOrder = new Map(snapshot.stages.map((s) => [s.id, s.stageOrder]));
  const groupOf = new Map<string, { order: number; label: string }>();
  for (const table of snapshot.results.standings) {
    if (!table.groupLabel) continue;
    const order = stageOrder.get(table.stageId) ?? Number.POSITIVE_INFINITY;
    for (const row of table.rows) {
      const known = groupOf.get(row.teamId);
      if (!known || order < known.order) groupOf.set(row.teamId, { order, label: `${table.groupLabel} 組` });
    }
  }
  return keys.map((id) => {
    const title = lookup.multiDivision ? lookup.divisions.get(id) ?? null : null;
    return {
      key: id,
      title,
      teams: groups.get(id)!.map((team) => ({
        id: team.id,
        name: team.name,
        org: team.org,
        teamNo: team.teamNo,
        meta: [title, groupOf.get(team.id)?.label].filter(Boolean).join(' · ') || null,
        lines: staffLines(team.staff),
      })),
    };
  });
}

/**
 * 隊伍搜尋（App 1.1.0 S5）：隊名或單位包含搜尋字，不分大小寫（zh-Hant），同網頁
 * `findPublicTeams`。空白搜尋回全部；沒有符合的組別整組拿掉。
 */
export function searchRoster(roster: RosterDivision[], rawQuery: string): RosterDivision[] {
  const query = rawQuery.trim().toLocaleLowerCase('zh-Hant');
  if (query === '') return roster;
  const hit = (text: string | null) => (text ?? '').toLocaleLowerCase('zh-Hant').includes(query);
  return roster
    .map((division) => ({ ...division, teams: division.teams.filter((team) => hit(team.name) || hit(team.org)) }))
    .filter((division) => division.teams.length > 0);
}

export interface TournamentInfo {
  name: string;
  venue: string | null;
  dates: string;
  hours: string[];
  units: { label: string; names: string[] }[];
  /** `status`：階段進度文字；伺服器沒給 `progress` 時為 `null`。 */
  stages: { id: string; title: string; status: string | null }[];
  summaries: PublicTournamentV1['summary'];
}

export function buildInfo(snapshot: PublicTournamentV1, lookup: Lookup = buildLookup(snapshot)): TournamentInfo {
  const days = [...snapshot.schedule.days].sort((a, b) => a.dayOrder - b.dayOrder);
  const dates = formatEventDayTitle(days.map(({ date }) => date)) || '日期待定';
  const hours = days.map((day) => {
    const breaks = (day.breaks ?? []).map(
      (b) => `${b.label ?? '休息'} ${formatMinute(b.startMinute)}–${formatMinute(b.startMinute + b.durationMinutes)}`,
    );
    return [`${formatDay(day.date)} ${formatMinute(day.startMinute)}–${formatMinute(day.endMinute)}`, ...breaks].join('，');
  });
  return {
    name: snapshot.tournament.name,
    venue: snapshot.tournament.venue,
    dates,
    hours,
    units: unitLines(snapshot.tournament.units),
    stages: snapshot.stages.map((s) => ({
      id: s.id,
      title: [stageTitle(lookup, s.id), s.formatLabel].filter(Boolean).join(' · '),
      status: stageProgressLabel(s.progress),
    })),
    summaries: snapshot.summary,
  };
}

/** 組別名稱，給賽制摘要的標題用。 */
export function divisionName(lookup: Lookup, divisionId: string | null): string | null {
  if (divisionId === null || !lookup.multiDivision) return null;
  return lookup.divisions.get(divisionId) ?? null;
}
