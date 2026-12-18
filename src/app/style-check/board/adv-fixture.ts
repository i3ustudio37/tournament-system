import type { OpsView } from '@/lib/board/ops-model';
import type { StageChart } from '@participant/model/bracket';
import { opsFixture, opsBoardFixture } from './ops-fixture';
import { chartFixture } from './chart-fixture';
import chartData from './adv-chart.json';

export function advancementFixture(board: string) {
  if (!['202', '219', '220', '221'].includes(board)) return null;
  const ops: OpsView = structuredClone(opsFixture);
  const row = ops.list.stages.find((stage) => stage.stageId === 'senior-rr')!;
  const chart = chartData as StageChart;
  const plan = { outstanding: 0, qualified: [{ teamId: 'a', rank: 1, group: 1 }, { teamId: 'b', rank: 2, group: 1 }], contenders: [], openPlaces: 0, advanceCount: 2, blockedReason: null };
  const choices = { suggestedTeamId: 'c', options: [{ teamId: 'c', label: '福壽隊' }, { teamId: 'd', label: '常青隊' }] };
  ops.charts = [chart];
  ops.advancement = { 'senior-rr': {
    confirmationError: null, seatMismatch: 'none', seatMismatchNote: null, submittedCandidates: plan.qualified, step: board === '202' ? 'tie' : board === '220' ? 'done' : 'submit', nextStageName: '名次賽', reason: null,
    ties: board === '202' ? [{ groupNo: null, rank: 2, teamIds: ['b', 'c'] }] : [], records: board === '202' ? [] : [{ id: 'resolution', stageId: 'senior-rr', groupNo: null, scope: 'group', teamIds: ['b', 'c'], method: 'playoff', note: null, createdAt: '2026-11-12T00:00:00Z' }],
    names: { a: '仁愛隊', b: '安和隊', c: '福壽隊', d: '常青隊' }, plan,
    overrideView: { plan, qualified: plan.qualified.map((team) => ({ teamId: team.teamId, label: team.teamId === 'a' ? '仁愛隊' : '安和隊', adjust: { teamId: team.teamId, teamLabel: team.teamId === 'a' ? '仁愛隊' : '安和隊', choices } })), adjustments: [], adjustDisabledReason: null, alreadyAdvanced: board === '220' },
    withdraw: { enabled: true, reason: null }, redraw: { teamCount: 2, enabled: true, visible: true, reason: null }, adjust: { enabled: true, reason: null },
  } };
  if (board === '220') { row.pending = false; row.submitted = true; ops.list.stages.sort((a, b) => Number(a.submitted) - Number(b.submitted)); }
  if (board === '221') {
    const swiss = chartFixture('247')!;
    swiss.ops.rounds = { swiss: [1, 2, 3, 4, 5].map((round) => ({ round, played: round < 3 ? 6 : round === 3 ? 2 : 0, total: round <= 3 ? 6 : 0, state: round < 3 ? 'done' : round === 3 ? 'playing' : 'undrawn', canDraw: false })) };
    swiss.initialUi.view = 'draw'; return swiss;
  }
  return { data: opsBoardFixture(), ops, initialUi: { tab: 'ops' as const, stage: 'senior-rr', view: 'adv' as const } };
}
