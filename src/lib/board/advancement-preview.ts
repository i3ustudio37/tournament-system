import type { StageChart } from '@participant/model/bracket';
import type { MatchRow } from '@participant/model/view';

export interface SeatReusePreview {
  error: string | null;
  kind: 'none' | 'blocked' | 'reuse';
  reason: 'bye' | 'filler' | 'unmatched' | null;
  swaps: { outTeam: string; inTeam: string }[];
  seatPlanKey: string | null;
}

export interface PreviewResult {
  error: string | null;
  random: boolean;
  seatReuse?: SeatReusePreview;
  seatPlanKey?: string;
  fills: { match_id: string; team_a_id: string | null; team_b_id: string | null }[];
}

/** A random preview deliberately exposes no hypothetical team positions. */
export function advancementPreviewChart(chart: StageChart | undefined, preview: PreviewResult, names: Record<string, string>): StageChart | undefined {
  if (!chart) return chart;
  const fills = new Map(preview.fills.map((fill) => [fill.match_id, fill]));
  function row(source: MatchRow): MatchRow {
    const fill = fills.get(source.id);
    const ids = preview.random ? [null, null] : fill ? [fill.team_a_id, fill.team_b_id] : [source.a.teamId, source.b.teamId];
    const sides = [source.a, source.b].map((side, i) => ({ ...side, teamId: ids[i], name: ids[i] ? names[ids[i]!] ?? side.name : '待定',
      ...(ids[i] && !preview.random && preview.seatReuse?.kind === 'reuse' ? { hint: undefined } : {}), winner: false }));
    return { ...source, a: sides[0], b: sides[1], score: null };
  }
  if (chart.kind === 'elimination') return { ...chart, sections: chart.sections.map((section) => ({ ...section, rounds: section.rounds.map((round) => ({ ...round, matches: round.matches.map((card) => ({ ...card, row: row(card.row) })) })) })) };
  if (chart.kind === 'swiss') return { ...chart, rounds: chart.rounds.map((round) => ({ ...round, matches: round.matches.map((card) => ({ ...card, row: row(card.row) })) })) };
  return { ...chart, groups: chart.groups.map((group) => ({ ...group, cells: group.cells.map((cells) => cells.map((cell) => cell ? { ...cell, row: row(cell.row) } : cell)) })) };
}
