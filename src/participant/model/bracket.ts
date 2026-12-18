/**
 * 賽程圖（App 1.1.0 S7）：循環賽交叉表／逐隊列表、瑞士制逐輪、淘汰賽依輪次與樹狀圖。
 *
 * 淘汰賽的位置只看 #135 的 `match.bracket`（區、輪、第幾場、組號、輪次標題）；App 不解析
 * `matchKey`。舊伺服器沒有這個欄位時退回「依輪次列表」：輪次由顯示用的 `label` 去掉結尾的
 * 「第 N 場」而來，順序照契約（已依階段、輪次排好）。只是分組、排序，不推導晉級或名次。
 */
import type { PublicMatchV1, PublicStageV1, PublicTournamentV1 } from '@contract/v1';
import { matchOutcome } from './outcome';
import { stageGroupLabel } from './group-label';
import { buildLookup, compareMatches, matchRow, teamName, type Lookup, type MatchRow } from './view';

// ---- #135 籤表位置（契約 v1 新增的可選欄位；型別在網站上線前先在 App 端描述） -----

export type BracketRegion = 'winners' | 'losers' | 'grand_final' | 'placement';

export interface BracketPosition {
  region: BracketRegion;
  round: number;
  index: number;
  group: number | null;
  roundLabel: string;
}

const REGIONS: readonly BracketRegion[] = ['winners', 'losers', 'grand_final', 'placement'];

const posInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1;

/** 讀 `match.bracket`；不存在、`null` 或形狀不對都當作沒有（不報錯）。 */
export function bracketPosition(match: PublicMatchV1): BracketPosition | null {
  const raw = (match as { bracket?: unknown }).bracket;
  if (typeof raw !== 'object' || raw === null) return null;
  const b = raw as Record<string, unknown>;
  if (!REGIONS.includes(b.region as BracketRegion) || !posInt(b.round) || !posInt(b.index)) return null;
  const group = posInt(b.group) ? b.group : null;
  const roundLabel = typeof b.roundLabel === 'string' && b.roundLabel.trim() !== '' ? b.roundLabel : `第 ${b.round} 輪`;
  return { region: b.region as BracketRegion, round: b.round, index: b.index, group, roundLabel };
}

// ---- 共用 ------------------------------------------------------------------------

export interface BracketCard {
  row: MatchRow;
  /** 樹狀圖用：輪內第幾場（1 起算）；退路列表為 `null`。 */
  index: number | null;
  scheduledAt?: string | null;
  seeds?: [number | null, number | null];
}

export interface BracketRound {
  key: string;
  title: string;
  matches: BracketCard[];
}

export function swissRoundProgress({ matches }: BracketRound) {
  // A scheduled opening round can still be waiting for every team to advance.
  const undrawn = matches.every(({ row }) => row.badge === 'reserved' ||
    (row.badge === 'pending' && row.score === null && row.a.teamId === null && row.b.teamId === null));
  if (undrawn) return { undrawn, played: 0, total: 0 };
  const playable = matches.filter(({ row }) => row.badge !== 'reserved' && row.badge !== 'bye' && row.badge !== 'voided');
  const completed = playable.filter(({ row }) => row.badge === 'done' && (row.a.winner || row.b.winner || row.outcome === 'draw')).length;
  return { undrawn, played: completed, total: playable.length };
}

export function defaultSwissRound(rounds: readonly BracketRound[]): number {
  const progress = rounds.map(swissRoundProgress);
  const open = progress.findIndex((round) => !round.undrawn && round.played < round.total);
  if (open >= 0) return open;
  const lastDrawn = progress.findLastIndex((round) => !round.undrawn);
  return progress[lastDrawn + 1]?.undrawn ? lastDrawn + 1 : Math.max(0, lastDrawn);
}

export interface BracketSection {
  key: string;
  /** 「勝部」「敗部」「冠軍賽」「名次賽」，分組雙敗前面加組名；單敗或退路列表為 `null`。 */
  title: string | null;
  rounds: BracketRound[];
  group?: number | null;
  groupLabel?: string | null;
  region?: BracketRegion | null;
}

export type StageChart =
  | { kind: 'round_robin'; key: string; title: string; groups: RoundRobinGroup[] }
  | { kind: 'swiss'; key: string; title: string; rounds: BracketRound[] }
  | { kind: 'elimination'; key: string; title: string; name?: string; doubleElim?: boolean; tree: boolean; sections: BracketSection[] };

function stageTitle(lookup: Lookup, stage: PublicStageV1): string {
  const division = lookup.multiDivision ? lookup.divisions.get(stage.divisionId) : undefined;
  return [division, stage.name, stage.formatLabel].filter(Boolean).join(' · ');
}

// ---- 循環賽 ------------------------------------------------------------------------

export interface RoundRobinCell {
  /** 從列隊伍的角度：「13 : 5」；沒打完是時間或「待賽」。 */
  text: string;
  /** 列隊伍贏了／輸了；沒有結果為 `null`。 */
  result: 'win' | 'loss' | 'draw' | null;
  matchId: string;
  row: MatchRow;
}

export interface RoundRobinGroup {
  /** Original group/stage heading for the decorative diagram text. */
  watermarkTitle?: string;
  key: string;
  title: string;
  groupNo?: number | null;
  groupLabel?: string | null;
  teams: { teamId: string; name: string }[];
  /** `cells[i][j]`：第 i 隊對第 j 隊；自己對自己或沒有對戰為 `null`。 */
  cells: (RoundRobinCell | null)[][];
}

function cellFor(match: PublicMatchV1, row: MatchRow, teamId: string): RoundRobinCell {
  const isA = match.teamAId === teamId;
  const mine = isA ? match.scoreA : match.scoreB;
  const theirs = isA ? match.scoreB : match.scoreA;
  if (mine !== null && theirs !== null && !match.reserved) {
    const outcome = matchOutcome(match);
    const result = outcome === 'draw' ? 'draw' : outcome === null ? null : outcome === (isA ? 'a' : 'b') ? 'win' : 'loss';
    return { text: `${mine} : ${theirs}`, result, matchId: match.id, row };
  }
  return { text: row.badge === 'playing' ? '進行中' : row.badge === 'pending' ? row.time : row.badgeLabel, result: null, matchId: match.id, row };
}

function roundRobinGroups(snapshot: PublicTournamentV1, lookup: Lookup, stage: PublicStageV1, matches: PublicMatchV1[]): RoundRobinGroup[] {
  const groupNos = [...new Set(matches.map((m) => m.groupNo))].sort((a, b) => (a ?? 0) - (b ?? 0));
  return groupNos.map((groupNo) => {
    const own = matches.filter((m) => m.groupNo === groupNo && !m.bye).sort(compareMatches);
    const tables = snapshot.results.standings.filter((t) => t.stageId === stage.id);
    // 不分組的階段：比賽帶第 1 組、積分榜不帶組別，視為同一張表。
    const table = tables.find((t) => t.groupNo === groupNo) ?? (groupNos.length === 1 && tables.length === 1 ? tables[0] : undefined);
    // 隊伍順序固定照隊伍編號，比賽中不會因名次變動而換位置。
    const ids: string[] = table ? table.rows.map((r) => r.teamId) : [];
    for (const m of own) for (const id of [m.teamAId, m.teamBId]) if (id !== null && lookup.teams.has(id) && !ids.includes(id)) ids.push(id);
    const no = (id: string) => lookup.teams.get(id)?.teamNo ?? Number.MAX_SAFE_INTEGER;
    ids.sort((a, b) => no(a) - no(b));
    const index = new Map(ids.map((id, i) => [id, i]));
    const cells: (RoundRobinCell | null)[][] = ids.map(() => ids.map(() => null));
    for (const m of own) {
      if (m.teamAId === null || m.teamBId === null) continue;
      const a = index.get(m.teamAId);
      const b = index.get(m.teamBId);
      if (a === undefined || b === undefined) continue;
      const row = matchRow(lookup, m, snapshot.timeZone);
      const forA = cellFor(m, row, m.teamAId);
      const forB = cellFor(m, row, m.teamBId);
      cells[a][b] = forA;
      cells[b][a] = forB;
    }
    const label = table?.groupLabel ?? null;
    const groupLabel = stageGroupLabel(snapshot, stage.id, groupNo);
    return {
      key: `${stage.id}:${(table ? table.groupNo : groupNo) ?? 'all'}`,
      title: groupLabel ?? (label ? `${label} 組` : groupNo === null ? stage.name : `第 ${groupNo} 組`),
      groupNo,
      groupLabel,
      ...(table?.groupNo === null && groupNo !== null ? { watermarkTitle: stage.name } : {}),
      teams: ids.map((teamId) => ({ teamId, name: teamName(lookup, teamId) })),
      cells,
    };
  });
}

// ---- 瑞士制、淘汰賽退路 ------------------------------------------------------------

/** 「勝部 · 第 2 輪 第 1 場」→「勝部 · 第 2 輪」；說不出來就用第幾輪。 */
export function roundTitle(match: Pick<PublicMatchV1, 'label' | 'roundNo'>): string {
  const stripped = match.label.replace(/\s*第\s*\d+\s*場\s*$/, '').replace(/\s*·\s*$/, '').trim();
  return stripped !== '' ? stripped : `第 ${match.roundNo} 輪`;
}

function roundsBy(
  matches: PublicMatchV1[],
  titleOf: (match: PublicMatchV1) => string,
  card: (match: PublicMatchV1) => BracketCard,
  keyOf?: (match: PublicMatchV1, title: string) => string,
): BracketRound[] {
  const rounds = new Map<string, BracketRound>();
  for (const match of matches) {
    const title = titleOf(match);
    const key = keyOf?.(match, title) ?? title;
    const round = rounds.get(key) ?? { key, title, matches: [] };
    round.matches.push(card(match));
    rounds.set(key, round);
  }
  return [...rounds.values()];
}

// ---- 淘汰賽樹狀圖 ------------------------------------------------------------------

const REGION_TITLES: Record<BracketRegion, string> = { winners: '勝部', losers: '敗部', grand_final: '冠軍賽', placement: '名次賽' };

function treeSections(
  stage: PublicStageV1,
  matches: { match: PublicMatchV1; pos: BracketPosition }[],
  card: (m: PublicMatchV1, index: number | null) => BracketCard,
  groupLabel: (groupNo: number) => string | null,
): BracketSection[] {
  const keyed = new Map<string, { group: number | null; region: BracketRegion; items: typeof matches }>();
  for (const item of matches) {
    const key = `${item.pos.group ?? 0}:${item.pos.region}`;
    const entry = keyed.get(key) ?? { group: item.pos.group, region: item.pos.region, items: [] };
    entry.items.push(item);
    keyed.set(key, entry);
  }
  const doubleElim = stage.format === 'double_elim' || stage.format === 'group_double_elim';
  return [...keyed.values()]
    .sort((a, b) => (a.group ?? 0) - (b.group ?? 0) || REGIONS.indexOf(a.region) - REGIONS.indexOf(b.region))
    .map(({ group, region, items }) => {
      const roundNos = [...new Set(items.map((i) => i.pos.round))].sort((a, b) => a - b);
      const showRegion = doubleElim || region === 'placement';
      return {
        key: `${stage.id}:${group ?? 0}:${region}`,
        group, groupLabel: group === null ? null : groupLabel(group), region,
        title: [group !== null ? groupLabel(group) : null, showRegion ? REGION_TITLES[region] : null].filter(Boolean).join(' ') || null,
        rounds: roundNos.map((round) => {
          const inRound = items.filter((i) => i.pos.round === round).sort((a, b) => a.pos.index - b.pos.index);
          return {
            key: `${group ?? 0}:${region}:${round}`,
            title: inRound[0].pos.roundLabel,
            matches: inRound.map((i) => card(i.match, i.pos.index)),
          };
        }),
      };
    });
}

/** 每個階段一張圖；依組別順序、階段順序。 */
export function buildCharts(snapshot: PublicTournamentV1, lookup: Lookup = buildLookup(snapshot)): StageChart[] {
  const divisionOrder = new Map(snapshot.schedule.divisions.map((d) => [d.id, d.divisionOrder]));
  const stages = [...snapshot.stages].sort(
    (a, b) => (divisionOrder.get(a.divisionId) ?? 0) - (divisionOrder.get(b.divisionId) ?? 0) || a.stageOrder - b.stageOrder,
  );
  const card = (m: PublicMatchV1, index: number | null): BracketCard => ({
    row: matchRow(lookup, m, snapshot.timeZone), index, scheduledAt: m.scheduledAt,
    seeds: [m.teamAId, m.teamBId].map((id) => id ? lookup.teams.get(id)?.seed ?? lookup.teams.get(id)?.teamNo ?? null : null) as [number | null, number | null],
  });

  return stages.flatMap((stage): StageChart[] => {
    const matches = snapshot.matches.filter((m) => m.stageId === stage.id);
    const title = stageTitle(lookup, stage);
    switch (stage.format) {
      case 'round_robin':
        return [{ kind: 'round_robin', key: stage.id, title, groups: roundRobinGroups(snapshot, lookup, stage, matches) }];
      case 'swiss': {
        // The v1 bye flag also marks the unplaced odd seat before anyone advances.
        const fixtures = matches.flatMap((m) => {
          if (!m.bye) return [m];
          const hasA = m.teamAId !== null && lookup.teams.has(m.teamAId);
          const hasB = m.teamBId !== null && lookup.teams.has(m.teamBId);
          if (m.voided || (hasA && hasB)) return [{ ...m, bye: false }];
          return hasA || hasB ? [m] : [];
        });
        return [{ kind: 'swiss', key: stage.id, title, rounds: roundsBy(fixtures.sort((a, b) => a.roundNo - b.roundNo), (m) => `第 ${m.roundNo} 輪`, (m) => card(m, null)) }];
      }
      default: {
        // 其他（含不認得的賽制）都當淘汰賽：有籤表位置畫樹，沒有就依輪次列出。
        const placed = matches.map((match) => ({ match, pos: bracketPosition(match) }));
        if (placed.every((p) => p.pos !== null)) {
          const sections = treeSections(stage, placed as { match: PublicMatchV1; pos: BracketPosition }[], card, (g) => stageGroupLabel(snapshot, stage.id, g));
          return [{ kind: 'elimination', key: stage.id, title, name: stage.name, doubleElim: stage.format === 'double_elim' || stage.format === 'group_double_elim', tree: true, sections }];
        }
        const groups = [...new Set(matches.map((m) => m.groupNo))].sort((a, b) => (a ?? 0) - (b ?? 0));
        const sections = groups.map((group): BracketSection => ({
          key: `${stage.id}:list:${group ?? 0}`, title: null, group,
          groupLabel: group === null ? null : stageGroupLabel(snapshot, stage.id, group), region: null,
          rounds: roundsBy(matches.filter((m) => m.groupNo === group), roundTitle, (m) => card(m, null), (match, title) => {
            // 同區段的兩場使用相同標題，保留分欄以維持欄序與晉級提示。
            const semi = match.titleMeta?.classificationSemi;
            return semi === 1 || semi === 2 ? `${title}:${semi}` : title;
          }),
        }));
        return [{ kind: 'elimination', key: stage.id, title, name: stage.name, doubleElim: stage.format === 'double_elim' || stage.format === 'group_double_elim', tree: false, sections }];
      }
    }
  });
}

// ---- 樹狀圖版面 --------------------------------------------------------------------

export interface TreeLayout {
  width: number;
  height: number;
  /** 每一輪每一場的左上角。 */
  boxes: { roundKey: string; matchId: string; x: number; y: number }[];
  /** 連線：從前一輪某場的右邊中點到下一輪某場的左邊中點。 */
  lines: { from: { x: number; y: number }; to: { x: number; y: number } }[];
}

const slots = (r: BracketRound) => Math.max(r.matches.length, ...r.matches.map((m) => m.index ?? 0));

/**
 * 勝隊接下來打的那一場（所在區域的下一輪），和 `layoutTree` 畫線同一套規則：下一輪場數是一半或相同
 * 才對得上（第 i 場接第 ⌈i/2⌉ 或第 i 場）；最後一輪、對不上時回 `null`，不猜。
 */
export function winnerNext(section: BracketSection, card: BracketCard): { round: BracketRound; card: BracketCard } | null {
  const col = section.rounds.findIndex((r) => r.matches.includes(card));
  const next = section.rounds[col + 1];
  if (col < 0 || !next) return null;
  const here = section.rounds[col];
  const n = slots(here);
  const m = slots(next);
  if (m !== n && m * 2 !== n) return null;
  const index = card.index ?? here.matches.indexOf(card) + 1;
  const target = m === n ? index : Math.ceil(index / 2);
  const found = next.matches.find((c, i) => (c.index ?? i + 1) === target);
  return found ? { round: next, card: found } : null;
}

/**
 * 依 `index` 把每一輪均勻排在同一個高度裡：場數減半的下一輪自然落在兩場中間（標準籤表）。
 * 只在「下一輪場數是一半或相同」時畫連線（第 i 場接到第 ⌈i/2⌉ 或第 i 場）；其他形狀不畫線，
 * 不猜誰接誰。
 */
/** 所有輪次縮到每張卡不窄於 minWidth 就能一頁看完時縮卡（分數不會被切到畫面外）；放不下維持原寬、左右滑。 */
export function fitBracketBox<B extends { width: number; colGap: number }>(box: B, rounds: number, viewport: number, minWidth = 112, minGap = 12): B {
  if (viewport <= 0 || rounds < 1 || rounds * box.width + (rounds - 1) * box.colGap <= viewport) return box;
  const width = Math.floor((viewport - (rounds - 1) * minGap) / rounds);
  return width >= minWidth ? { ...box, width, colGap: minGap } : box;
}

export function layoutTree(
  rounds: BracketRound[],
  box: { width: number; height: number; colGap: number; rowGap: number; headerHeight: number },
): TreeLayout {
  const maxSlots = Math.max(1, ...rounds.map(slots));
  const unit = box.height + box.rowGap;
  const height = box.headerHeight + maxSlots * unit;
  const boxes: TreeLayout['boxes'] = [];
  const centers = new Map<string, Map<number, { x: number; y: number; right: number }>>();
  rounds.forEach((round, col) => {
    const n = slots(round);
    const x = col * (box.width + box.colGap);
    const byIndex = new Map<number, { x: number; y: number; right: number }>();
    round.matches.forEach((m, i) => {
      const index = m.index ?? i + 1;
      const centerY = box.headerHeight + ((index - 0.5) * maxSlots * unit) / n;
      const y = centerY - box.height / 2;
      boxes.push({ roundKey: round.key, matchId: m.row.id, x, y });
      byIndex.set(index, { x, y: centerY, right: x + box.width });
    });
    centers.set(round.key, byIndex);
  });
  const lines: TreeLayout['lines'] = [];
  for (let col = 0; col + 1 < rounds.length; col++) {
    const here = rounds[col];
    const next = rounds[col + 1];
    const n = slots(here);
    const m = slots(next);
    if (m !== n && m * 2 !== n) continue;
    const from = centers.get(here.key)!;
    const to = centers.get(next.key)!;
    for (const [index, c] of from) {
      const target = to.get(m === n ? index : Math.ceil(index / 2));
      if (target) lines.push({ from: { x: c.right, y: c.y }, to: { x: target.x, y: target.y } });
    }
  }
  return { width: rounds.length * (box.width + box.colGap) - box.colGap, height, boxes, lines };
}


export type EliminationChart = Extract<StageChart, { kind: 'elimination' }>;
export const bracketRegionTitle = (region: BracketRegion | null | undefined) => region ? REGION_TITLES[region] : '';

/** 最近一場按實際排程距離選取；正在打的追蹤場次優先，沒有時間時保留快照順序。 */
export function bracketScrollTarget(cards: BracketCard[], followed: ReadonlySet<string>, now = Date.now()): BracketCard | undefined {
  const marked = cards.filter(({ row }) => [row.a.teamId, row.b.teamId].some((id) => id !== null && followed.has(id)));
  const distance = (card: BracketCard) => card.scheduledAt ? Math.abs(Date.parse(card.scheduledAt) - now) : Infinity;
  return marked.find((c) => c.row.badge === 'playing')
    ?? [...marked].sort((a, b) => distance(a) - distance(b))[0]
    ?? cards.find((c) => c.row.badge === 'playing')
    ?? cards.find((c) => c.row.badge === 'pending');
}

export function defaultBracketSelection(charts: EliminationChart[], followed: ReadonlySet<string>, now = Date.now()) {
  const target = followed.size ? bracketScrollTarget(charts.flatMap((c) => c.sections.flatMap((s) => s.rounds.flatMap((r) => r.matches))), followed, now) : undefined;
  const followedTarget = target && [target.row.a.teamId, target.row.b.teamId].some((id) => id !== null && followed.has(id)) ? target : undefined;
  const chart = charts.find((c) => c.sections.some((s) => s.rounds.some((r) => r.matches.some((m) => m === followedTarget)))) ?? charts[0];
  const section = chart?.sections.find((s) => s.rounds.some((r) => r.matches.some((m) => m === followedTarget))) ?? chart?.sections[0];
  return { stageId: chart?.key, sectionKey: section?.key };
}

export function bracketOptions(charts: EliminationChart[], chart: EliminationChart, section: BracketSection) {
  const groups = [...new Map(chart.sections.map((s) => [s.group ?? null, { value: s.group ?? null, label: s.groupLabel ?? '' }])).values()];
  return {
    stages: charts.map((c) => ({ id: c.key, name: c.name ?? c.title })), groups,
    regions: chart.sections.filter((s) => (s.group ?? null) === (section.group ?? null)),
    showStages: charts.length > 1, showGroups: groups.length > 1,
  };
}
