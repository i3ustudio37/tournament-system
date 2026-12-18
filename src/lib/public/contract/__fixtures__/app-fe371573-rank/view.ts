// 凍結來源 fe371573 · apps/participant/src/model/view.ts。
// 摘錄查表、場次比分與積分榜邏輯，略去其他畫面和未用到的匯入。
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
  PublicTeamV1,
  PublicTournamentV1,
} from '@contract/v1';
import { advancementLabel, matchBadge, matchBadgeLabel, type MatchBadge } from './labels';
import { adjustmentOf } from './adjustments';
import { matchOutcome } from './outcome';
import { matchTime } from './format';
import { stageGroupLabel } from './group-label';
import { matchTitle, type MatchTitle } from './match-title';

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
    hint: known ? null : slotLabel,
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
  note: string | null;
  /** 這張表套用的比序（#19）；舊伺服器沒有時為 `null`。 */
  tiebreakers: string[] | null;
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
    if (table.stageId !== null && lookup.stages.get(table.stageId)?.format === 'swiss') {
      const tableCriteria = swissCriteriaFromWords(tiebreakers);
      const stageWords = snapshot.summary.flatMap((summary) => summary.stages).find((stage) => stage.stageId === table.stageId)?.tiebreakers;
      const stageCriteria = swissCriteriaFromWords(stageWords);
      const rowCriteria = all.map(({ criterion }) => criterion)
        .filter((criterion): criterion is SwissRankCriterion => Object.hasOwn(SWISS_RANK_LABELS, criterion));
      swissCriteria = tableCriteria.length ? tableCriteria : stageCriteria.length ? stageCriteria
        : rowCriteria.length ? rowCriteria : LEGACY_SWISS_RANK_CRITERIA;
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
      ...(table.confirmation === undefined ? {} : { confirmation: table.confirmation }),
      note: notes.length > 0 ? notes.join(' · ') : null,
      tiebreakers,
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
