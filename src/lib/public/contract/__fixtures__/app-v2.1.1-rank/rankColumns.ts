// 凍結來源 0edb56d1 · apps/participant/src/model/rankColumns.ts。
import { SWISS_RANK_LABELS, tiebreakValueText, type StandingsRow, type SwissRankCriterion, type SwissRankValues } from './view';

export type RankColumn<Row = StandingsRow> = { label: string; accessibleLabel?: string; width: number; value: (row: Row) => string };
/** 14pt 等寬數字沿用 compact 算法；表頭也納入最小寬度。 */
export function rankColumns(rows: StandingsRow[], wide = false): RankColumn[] {
  const column = (label: string, minimum: number, value: RankColumn['value']): RankColumn => ({
    label, value, width: Math.max(minimum, ...rows.map(row => value(row).length * 14 * 0.6 + 2)),
  });
  const score = column('得分', 32, row => String(row.pointsFor));
  return [
    ...(rows.some(row => row.points !== undefined) ? [column('賽', 20, row => String(row.played)), column('積分', 28, row => String(row.points ?? 0))] : []),
    column('勝', 20, row => String(row.won)),
    ...(rows.some(row => row.points !== undefined) ? [column('和', 20, row => String(row.drawn ?? 0))] : []),
    column('敗', 20, row => String(row.lost)),
    ...(wide ? [score, column('失分', 32, row => String(row.pointsAgainst))] : []),
    column('分差', 32, row => row.pointsDiff),
    ...(!wide ? [score] : []),
    { label: '商率', width: Math.max(6, ...rows.map(row => (row.pointsRatio?.length ?? 1) + 1)) * 14 * 0.6, value: row => row.pointsRatio ?? '—' },
  ];
}
export function rankTableLayout(available: number, columns: RankColumn[], minimumNames = 72) {
  const numbers = columns.reduce((sum, col) => sum + col.width, 0);
  return { numbers, names: Math.max(minimumNames, available - numbers), scroll: numbers + minimumNames > available };
}

interface SwissRankRow {
  won: number;
  lost: number;
  pointsFor?: number;
  pointsAgainst?: number;
  pointsDiff: string | number;
  swissValues?: SwissRankValues;
}

const SWISS_RANK_EXPLANATIONS = {
  ow: { short: 'BHN', label: SWISS_RANK_LABELS.ow, detail: '加總所有對手的勝場' },
  oow: { short: 'fBHN', label: SWISS_RANK_LABELS.oow, detail: '加總每個對手的 BHN' },
} as const;

export function swissRankSummary(criteria: readonly SwissRankCriterion[]) {
  return {
    order: ['勝場', ...criteria.map(swissRankLabel)],
    explanations: criteria.flatMap((code) => code === 'ow' || code === 'oow' ? [SWISS_RANK_EXPLANATIONS[code]] : []),
  };
}

function swissRankLabel(code: SwissRankCriterion): string {
  if (code === 'ow' || code === 'oow') return SWISS_RANK_EXPLANATIONS[code].short;
  return code === 'pd' ? '分差' : SWISS_RANK_LABELS[code];
}

/** 先按有效比序排列，再補寬版的基本得失分。 */
export function swissRankColumns<Row extends SwissRankRow>(rows: readonly Row[], criteria: readonly SwissRankCriterion[], wide = false) {
  const column = (label: string, value: RankColumn<Row>['value'], accessibleLabel?: string): RankColumn<Row> => ({
    label, value, accessibleLabel, width: Math.max(label.length * 14 + 10, ...rows.map((row) => value(row).length * 9 + 10)),
  });
  const numeric = criteria.flatMap((criterion) => {
    if (criterion === 'h2h') return [];
    const label = swissRankLabel(criterion);
    const full = SWISS_RANK_LABELS[criterion];
    return [column(label, (row) => {
      if (criterion === 'pd') return typeof row.pointsDiff === 'string' ? row.pointsDiff : tiebreakValueText('pd', row.pointsDiff);
      return tiebreakValueText(criterion, criterion === 'pf' ? row.pointsFor : row.swissValues?.[criterion]);
    }, label === full ? undefined : full)];
  });
  return {
    ...swissRankSummary(criteria),
    columns: [
      column('勝', (row) => String(row.won)),
      column('敗', (row) => String(row.lost)),
      ...numeric,
      ...(wide && !criteria.includes('pf') ? [column('得分', (row) => tiebreakValueText('pf', row.pointsFor))] : []),
      ...(wide ? [column('失分', (row) => tiebreakValueText('pa', row.pointsAgainst))] : []),
    ],
  };
}
