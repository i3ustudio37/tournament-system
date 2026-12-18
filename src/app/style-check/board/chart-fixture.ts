import type { StageChart } from '@participant/model/bracket';
import type { MatchRow } from '@participant/model/view';
import type { BoardInitialUi } from '@/app/(board)/board/[id]/Board';
import type { ChartInitialUi } from '@/app/(board)/board/[id]/charts/StageChart';
import type { OpsView, StandingsRow, StageListRow } from '@/lib/board/ops-model';
import { opsFixture, opsBoardFixture } from './ops-fixture';
import raw from './chart-fixtures.json';

interface Fixture { stageRows: Pick<StageListRow, 'divisionName' | 'stageName' | 'played' | 'total' | 'pending' | 'submitted' | 'state'>[]; chart: StageChart; initialUi: ChartInitialUi; bronzeId: string | null; standings: StandingsRow[] | null }
const fixtures = raw as unknown as Record<string, Fixture>;

/** Canvas-only display data. Production charts always come from buildOpsView's public serializer. */
export function chartFixture(board: string) {
  const fixture = fixtures[board === '280' || board === '281' ? '217' : board];
  if (!fixture) return null;
  const { chart } = fixture;
  const stageId = chart.key;
  const rows: MatchRow[] = chart.kind === 'elimination' ? chart.sections.flatMap((s) => s.rounds.flatMap((r) => r.matches.map((m) => m.row))) : chart.kind === 'swiss' ? chart.rounds.flatMap((r) => r.matches.map((m) => m.row)) : chart.groups.flatMap((g) => g.cells.flatMap((cells) => cells.flatMap((cell) => cell ? [cell.row] : [])));
  const data = opsBoardFixture();
  const matches = [...new Map(rows.map((row) => [row.id, row])).values()].map((row) => ({ ...data.matches[0], id: row.id, stageId, teamA: row.a.name, teamB: row.b.name, teamAId: row.a.teamId, teamBId: row.b.teamId,
    scoreA: row.score ? Number(row.score.split(' : ')[0]) : null, scoreB: row.score ? Number(row.score.split(' : ')[1]) : null,
    court: null, status: row.badge === 'done' ? 'done' as const : row.badge === 'playing' ? 'playing' as const : 'pending' as const,
    boardStatus: row.badge === 'done' ? 'dn' as const : row.badge === 'playing' ? 'lv' as const : 'no' as const,
    availability: { kind: 'ready' as const },
  }));
  const ops: OpsView = { ...opsFixture, charts: [chart], bronzeIds: fixture.bronzeId ? { [stageId]: fixture.bronzeId } : {}, list: { ...opsFixture.list, stages: opsFixture.list.stages.map((s, i) => ({ ...s, ...fixture.stageRows[i], ...(s.stageId === stageId ? { format: chart.kind === 'swiss' ? 'swiss' : chart.kind === 'round_robin' ? 'round_robin' : 'single_elim', nextRound: board === '264' ? 4 : null } : {}) })) },
    standings: { ...opsFixture.standings, ...(fixture.standings ? { [stageId]: { allowDraws: false, tables: [{ group: null, advanceCount: null, notes: [], rows: fixture.standings }] } } : {}) },
  };
  const initialUi: BoardInitialUi = { tab: 'ops', stage: stageId, view: 'chart', chart: fixture.initialUi };
  if (board === '280' || board === '281') {
    const done = board === '281';
    const match = matches.find((match) => match.teamA === (done ? '仁愛隊' : '百齡隊') && match.teamB === (done ? '安和隊' : '頤年隊'))!;
    Object.assign(match, { court: done ? 7 : 2, divisionName: '長青組', roundLabel: done ? '預賽 · A 組' : '預賽 · B 組', matchNoLabel: done ? '#1' : '#8', actualStartedAt: '2026-11-12T10:05:00+08:00' });
    initialUi.readOnlyMatchId = match.id;
  }
  return { data: { ...data, ...(board === '280' ? { renderedAt: Date.parse('2026-11-12T10:39:00+08:00') } : {}), matches: [...data.matches, ...matches] }, ops, initialUi };
}
