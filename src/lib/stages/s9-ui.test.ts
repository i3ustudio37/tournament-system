import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { redrawAvailability } from '@/app/(app)/t/[id]/standings/redraw-model';
import type { AdvancementDrawSnapshot } from '@/lib/stages/advance';
import { RedrawAdvancementControl } from '@/app/(app)/t/[id]/standings/RedrawAdvancementControl';
import { redrawAdvancement } from '@/app/(app)/t/[id]/standings/actions';
import { CrossTableView } from '@/app/(app)/t/[id]/bracket/CrossTableView';
import { SwissRounds } from '@/app/(app)/t/[id]/bracket/SwissRounds';
import { buildStageSections, type CrossTable, type SwissRound } from '@/app/(app)/t/[id]/bracket/model';
import { RRDiagram, rrLayout, rrLineStyle } from '@/components/RRDiagram';
import { BracketTree } from '@/components/BracketTree';
import { FinalPlacementsBlock } from '@/app/(app)/t/[id]/standings/FinalPlacementsBlock';
import { StandingsBlock } from '@/app/(app)/t/[id]/standings/StandingsBlock';
import { Button } from '@/ds';
import type { AdvancementPlan } from './advance';
import type { MatchRecord, StageRecord } from './types';
import type { StandingsTable } from './results';

const ui = vi.hoisted(() => ({
  mode: '', opened: null as { savedAt: number | null } | null,
  state: { error: null as string | null, savedAt: null as number | null, advanced: 0 },
  pending: false, reason: '', checked: false, dispatch: vi.fn(), hookAction: vi.fn(),
}));
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>();
  return { ...react,
    useActionState: (action: unknown) => { ui.hookAction(action); return [ui.state, ui.dispatch, ui.pending]; },
    useState: (initial: unknown) => {
      if (ui.mode === 'redraw') {
        if (initial === null) return [ui.opened, (value: typeof ui.opened) => { ui.opened = value; }];
        if (initial === '') return [ui.reason, (value: string) => { ui.reason = value; }];
        if (initial === false) return [ui.checked, (value: boolean) => { ui.checked = value; }];
      }
      return react.useState(initial);
    },
  };
});
vi.mock('@/ds', async (original) => {
  const ds = await original<typeof import('@/ds')>();
  return { ...ds, Button: vi.fn(ds.Button), SegmentedControl: vi.fn(ds.SegmentedControl) };
});
vi.mock('@/app/(app)/t/[id]/standings/actions', () => ({ redrawAdvancement: vi.fn(), advanceToNextStage: vi.fn() }));

const source: StageRecord = { id: 'source', divisionId: 'division', stageOrder: 1, name: '預賽', format: 'round_robin', status: 'complete',
  config: { format: 'round_robin', pointsToWin: 13, time: { mode: 'timed', minutes: 40, bufferMinutes: 5 }, groupCount: 2, advanceCount: 2 } };
const target: StageRecord = { ...source, id: 'target', stageOrder: 2, name: '複賽', format: 'single_elim', status: 'active',
  config: { ...source.config, format: 'single_elim', pairingRule: 'draw-v1' } };
const plan: AdvancementPlan = { advanceCount: 2, qualified: [{ teamId: 'a', group: 1, rank: 1 }, { teamId: 'b', group: 2, rank: 1 }],
  contenders: [], openPlaces: 0, outstanding: 0, blockedReason: null };
function match(overrides: Partial<MatchRecord> = {}): MatchRecord {
  return { id: 'match', stageId: target.id, matchKey: 'se:r1:m1', roundNo: 1, groupNo: null,
    teamAId: 'a', teamBId: 'b', scoreA: null, scoreB: null, matchNo: 1, courtNo: 2,
    scheduledAt: '2026-11-14T02:00:00Z', exactTime: true, conditional: false, status: 'pending', ...overrides };
}
const base = { publishedAt: '2026-11-01T00:00:00Z', source, target, advancement: plan,
  entries: ['a', 'b'].map((teamId) => ({ stageId: target.id, teamId, seedInStage: 1, groupNo: null })), matches: [match()],
  snapshot: { qualified: plan.qualified } as Pick<AdvancementDrawSnapshot, 'qualified'> | null | undefined };

beforeEach(() => {
  vi.clearAllMocks(); ui.mode = ''; ui.opened = null; ui.state = { error: null, savedAt: null, advanced: 0 };
  ui.pending = false; ui.reason = ''; ui.checked = false;
  ui.dispatch.mockImplementation((data: FormData) => redrawAdvancement(ui.state, data));
});

describe('advancement redraw availability from loaded data', () => {
  it('enables a published, advanced group source feeding an untouched draw', () => {
    expect(redrawAvailability(base)).toEqual({ visible: true, reason: null, teamCount: 2 });
    expect(redrawAvailability({ ...base, source: { ...source, format: 'group_double_elim' } }).reason).toBeNull();
  });
  it.each([
    [{ publishedAt: null }, '已發布後才能使用。'],
    [{ target: { ...target, config: { ...target.config, pairingRule: 'crossover-v1' as const } } }, '此階段使用固定交叉配對，不需要重抽。'],
    [{ target: { ...target, config: { ...target.config, pairingRule: 'avoid-v1' as const } } }, '此階段不是隨機抽籤配對，不提供重抽。'],
    [{ matches: [match({ status: 'playing' })] }, '無法重新抽籤，因為「複賽」已有開始或完成的場次。'],
    [{ matches: [match({ status: 'done' })] }, '無法重新抽籤，因為「複賽」已有開始或完成的場次。'],
    [{ matches: [match({ scoreA: 0 })] }, '無法重新抽籤，因為「複賽」已有開始或完成的場次。'],
    [{ matches: [match({ scoreB: 0 })] }, '無法重新抽籤，因為「複賽」已有開始或完成的場次。'],
    [{ advancement: { ...plan, outstanding: 1 } }, '前一階段名次確定並晉級後才能使用。'],
    [{ advancement: { ...plan, blockedReason: '名次待定' } }, '前一階段名次確定並晉級後才能使用。'],
    [{ entries: [] }, '前一階段名次確定並晉級後才能使用。'],
    [{ entries: [{ stageId: target.id, teamId: 'wrong', seedInStage: 1, groupNo: null }, base.entries[1]] }, '前一階段名次確定並晉級後才能使用。'],
    [{ matches: [{ ...match(), endScores: [{ a: 0, b: 0 }] }] }, '無法重新抽籤，因為「複賽」已有開始或完成的場次。'],
    [{ matches: [] }, '前一階段名次確定並晉級後才能使用。'],
    [{ snapshot: null }, '這個階段尚未有可重新抽籤的晉級紀錄，請先完成晉級。'],
    [{ snapshot: undefined }, '無法確認晉級抽籤紀錄，請重新整理頁面。'],
    [{ snapshot: { qualified: [{ teamId: 'a', group: 1, rank: 2 }, { teamId: 'b', group: 2, rank: 1 }] } as Pick<AdvancementDrawSnapshot, 'qualified'> }, '前一階段名次已變更，請先重新執行晉級。'],
  ])('disables for %j', (overrides, reason) => expect(redrawAvailability({ ...base, ...overrides }).reason).toBe(reason));
  it('ignores results in other stages and supports already selected contested qualifiers', () => {
    const advancement = { ...plan, qualified: [plan.qualified[0]], contenders: [plan.qualified[1]], openPlaces: 1 };
    expect(redrawAvailability({ ...base, advancement, matches: [...base.matches, match({ stageId: source.id, status: 'done', scoreA: 13 })] }).reason).toBeNull();
  });
  it.each([null, { ...target, stageOrder: 1 }, { ...target, format: 'swiss' as const }])('omits nonreceiving targets', (receiving) => {
    expect(redrawAvailability({ ...base, target: receiving }).visible).toBe(false);
  });
  it('omits nongroup sources and sources without advancement', () => {
    expect(redrawAvailability({ ...base, source: { ...source, format: 'single_elim' } }).visible).toBe(false);
    expect(redrawAvailability({ ...base, advancement: { ...plan, advanceCount: null } }).visible).toBe(false);
  });
});

const redrawProps = { tournamentId: 'tournament', divisionId: 'division', stageId: 'target', stageName: '複賽', teamCount: 2, blockedReason: null };
function renderRedraw() { ui.mode = 'redraw'; return renderToStaticMarkup(createElement(RedrawAdvancementControl, redrawProps)); }
function confirmButton() { return vi.mocked(Button).mock.calls.map(([props]) => props).findLast((props) => props.type === 'submit')!; }

describe('redraw control native form flow', () => {
  it('opens level 3, blocks blank/unconfirmed reasons and sends the exact action field contract', async () => {
    renderRedraw();
    const trigger = vi.mocked(Button).mock.calls.map(([props]) => props).find((props) => props.iconLeft === 'shuffle')!;
    trigger.onClick?.({} as Parameters<NonNullable<typeof trigger.onClick>>[0]);
    let html = renderRedraw();
    expect(html).not.toContain('強度 3'); expect(html).toContain('我了解複賽的晉級籤位會重新抽');
    expect(html).toContain('重新抽複賽的晉級籤位（2 隊）'); expect(html).toContain('已排好的時間不變');
    expect(html).toContain('保留抽籤版本、時間、操作人與原因');
    expect(confirmButton().disabled).toBe(true);
    ui.reason = '調整籤位'; html = renderRedraw(); expect(confirmButton().disabled).toBe(true);
    ui.checked = true; html = renderRedraw(); expect(confirmButton().disabled).toBe(false);
    expect(html).toContain('目前 4 字'); expect(html).toContain('maxLength="200"');
    const form = new FormData();
    for (const input of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)) form.set(input[1], input[2]);
    const reasonName = html.match(/<textarea[^>]*name="([^"]+)"/)![1]; form.set(reasonName, ui.reason);
    const actionSource = readFileSync(new URL('../../app/(app)/t/[id]/standings/actions.ts', import.meta.url), 'utf8').split('export async function redrawAdvancement(')[1];
    const reads = [...actionSource.matchAll(/formData.get\('([^']+)'\)/g)].map((entry) => entry[1]);
    const checkedInput = html.match(/<input[^>]*type="checkbox"[^>]*>/)![0];
    expect(checkedInput).toContain('checked');
    form.set(checkedInput.match(/name="([^"]+)"/)![1], checkedInput.match(/value="([^"]+)"/)![1]);
    expect(reads.every((name) => form.has(name))).toBe(true);
    expect([...form.keys()].sort()).toEqual([...new Set([...reads, 'confirmed'])].sort());
    expect(Object.fromEntries(form)).toEqual({ tournamentId: 'tournament', divisionId: 'division', stageId: 'target', reason: '調整籤位', confirmed: 'yes' });
    expect(ui.hookAction).toHaveBeenCalledWith(redrawAdvancement);
    await ui.dispatch(form); expect(redrawAdvancement).toHaveBeenCalledWith(ui.state, form);
    ui.reason = ' '.repeat(2); renderRedraw(); expect(confirmButton().disabled).toBe(true);
    ui.reason = '字'.repeat(201); renderRedraw(); expect(confirmButton().disabled).toBe(true);
  });
  it('renders a disabled trigger with the explanation', () => {
    ui.mode = 'redraw'; const html = renderToStaticMarkup(createElement(RedrawAdvancementControl, { ...redrawProps, blockedReason: '已發布後才能使用。' }));
    expect(html).toContain('已發布後才能使用。'); expect(vi.mocked(Button).mock.lastCall?.[0].disabled).toBe(true);
  });
  it('locks pending confirmation, shows action errors, and closes after success', () => {
    ui.opened = { savedAt: null }; ui.reason = '重新抽籤'; ui.checked = true; ui.pending = true;
    let html = renderRedraw(); expect(confirmButton().disabled).toBe(true); expect(html).toContain('處理中…');
    ui.pending = false; ui.state.error = '場次已有比分'; html = renderRedraw(); expect(html).toContain('場次已有比分');
    ui.state = { savedAt: 123, error: null, advanced: 2 }; html = renderRedraw();
    expect(html).toContain('已重抽晉級籤'); expect(html).not.toContain('role="dialog"');
  });
});

function crossTable(count = 4): CrossTable {
  const entrants = Array.from({ length: count }, (_, i) => ({ id: String(i), name: `隊伍 ${i + 1}` }));
  const cells: CrossTable['cells'] = new Map();
  let no = 1;
  entrants.forEach((a, i) => entrants.slice(i + 1).forEach((b) => {
    const state = (['done', 'live', 'sched', 'nop', 'done', 'sched'] as const)[(no - 1) % 6];
    const aCells = cells.get(a.id) ?? new Map(); const bCells = cells.get(b.id) ?? new Map();
    aCells.set(b.id, { text: state === 'done' ? '13 : 7' : state === 'live' ? '0 : 0' : '—', outcome: state === 'done' ? 'win' : 'pending', status: state, matchNo: no, actualClock: null, timing: null });
    bCells.set(a.id, { text: state === 'done' ? '7 : 13' : state === 'live' ? '0 : 0' : '—', outcome: state === 'done' ? 'loss' : 'pending', status: state, matchNo: no, actualClock: null, timing: null });
    cells.set(a.id, aCells); cells.set(b.id, bCells); no++;
  }));
  return { groupNo: 1, label: 'A', entrants, cells };
}

describe('round robin diagram', () => {
  it.each([2, 7, 8, 9])('does not render a diagram at %s teams', (count) => {
    expect(renderToStaticMarkup(createElement(RRDiagram, { table: crossTable(count), stageName: '預賽' }))).toBe('');
  });
  it('renders six connections, correct line states, winners and records', () => {
    const html = renderToStaticMarkup(createElement(RRDiagram, { table: crossTable(), stageName: '預賽' }));
    expect(html).toContain('預賽 · A 組 循環賽連線圖，4 隊 6 場');
    expect(html.match(/data-status=/g)).toHaveLength(6);
    expect(html.match(/<circle /g)).toHaveLength(6);
    expect(html).toContain('stroke:var(--text);stroke-width:2;stroke-dasharray:none');
    expect(html).toContain('stroke:var(--accent);stroke-width:4;stroke-dasharray:10 3');
    expect(html).toContain('stroke-width:1.5;stroke-dasharray:5 4');
    expect(html).toContain('stroke-width:1;stroke-dasharray:2 4');
    expect(html).toContain('bocce-live-breathe'); expect(html).toContain('labelPulse'); expect(html).toContain('進行中');
    expect(html).toContain('1 勝 0 敗'); expect(html).toContain('0 勝 1 敗');
  });
  it.each([3, 5, 6])('renders a polygon diagram for %s teams', (count) => {
    const html = renderToStaticMarkup(createElement(RRDiagram, { table: crossTable(count), stageName: '預賽' }));
    expect(html).toContain(`預賽 · A 組 循環賽連線圖，${count} 隊 ${(count * (count - 1)) / 2} 場`);
    expect(html.match(/data-status=/g)).toHaveLength((count * (count - 1)) / 2);
  });
  it('maps each line state to the handoff specification', () => {
    expect(rrLineStyle('done')).toEqual({ stroke: 'var(--text)', strokeWidth: 2, strokeDasharray: 'none' });
    expect(rrLineStyle('live')).toEqual({ stroke: 'var(--accent)', strokeWidth: 4, strokeDasharray: '10 3' });
    expect(rrLineStyle('sched')).toEqual({ stroke: 'var(--text-muted)', strokeWidth: 1.5, strokeDasharray: '5 4' });
    expect(rrLineStyle('nop')).toEqual({ stroke: 'var(--text-muted)', strokeWidth: 1, strokeDasharray: '2 4' });
  });
  it('projects live scores separately from completed outcomes and shows bracket metadata', () => {
    const current = match({ stageId: source.id, matchKey: 'rr:g1:r1:m1', groupNo: 1, status: 'playing', scoreA: 3, scoreB: 1 });
    const section = buildStageSections({ stages: [source], matches: [current], teamNames: new Map([['a', '甲'], ['b', '乙']]), teamOrder: ['a', 'b'] })[0];
    expect(section.kind).toBe('round_robin');
    if (section.kind !== 'round_robin') throw new Error('Expected RR');
    expect(section.tables[0].cells.get('a')?.get('b')).toMatchObject({ status: 'live', text: '3 : 1', court: '場地 2' });
    const html = renderToStaticMarkup(createElement(BracketTree, { caption: '決賽對戰圖', matches: [{ key: 'se:r1:m1', matchNo: 1,
      a: { name: '甲', score: 3, won: true, empty: false }, b: { name: '場次 2 勝隊', score: 1, won: false, empty: false, pending: true },
      conditional: false, highlighted: false, status: 'live', time: '10:00', court: '場地 2' }] }));
    expect(html).toContain('10:00'); expect(html).toContain('場地 2'); expect(html).toContain('冠軍路徑'); expect(html).toContain('bocce-live-pulse');
    expect(html).not.toContain('bracket-node-win');
  });
});

describe('authoritative ranking presentation', () => {
  it('keeps both teams tied at rank 3 and skips rank 4', () => {
    const html = renderToStaticMarkup(createElement(FinalPlacementsBlock, { stageName: '決賽', stageId: 'final', scope: 4,
      placements: { scope: 4, complete: true, placements: [{ rank: 1, teamId: 'a', decidedBy: 'se:r2:m1' }, { rank: 2, teamId: 'b', decidedBy: 'se:r2:m1' }, { rank: 3, teamId: 'c', decidedBy: 'se:r1:m1' }, { rank: 3, teamId: 'd', decidedBy: 'se:r1:m2' }] },
      teamNames: new Map([['a', '甲'], ['b', '乙'], ['c', '丙'], ['d', '丁']]), outstanding: 0, matchNoByKey: new Map([['se:r2:m1', 10]]) }));
    expect(html).toContain('丙'); expect(html).toContain('丁'); expect(html.match(/>並列</g)).toHaveLength(2);
    expect(html.match(/>待定</g)).toBeNull(); expect(html).toContain('決定場次'); expect(html).toContain('場次 10'); expect(html).toContain('最後階段');
  });
  it('shows standings columns, ties, and already advanced status without changing results', () => {
    const table: StandingsTable = { group: 1, standings: ['a', 'b'].map((teamId) => ({ teamId, rank: 1, played: 1, won: 1, lost: 0, pointsFor: 13, pointsAgainst: 3, pointsDiff: 10 })),
      advancement: new Map([['a', 'qualified'], ['b', 'contending']]), outstanding: 0, drawnOutstanding: 0, slots: { guaranteed: 1, contested: 1 } };
    const html = renderToStaticMarkup(createElement(StandingsBlock, { table, stageName: '預賽', nextStageName: '複賽', teamNames: new Map([['a', '甲'], ['b', '乙']]), advancedTeamIds: ['a'] }));
    for (const label of ['出賽', '勝', '敗', '得分', '失分', '分差', '晉級狀態', '已晉級', '待選晉級']) expect(html).toContain(label);
    expect(html.match(/>並列</g)).toHaveLength(2); expect(html).toContain('+10'); expect(html).toContain('不同組的分差無法互相比較');
  });
});


describe('cross table and Swiss start timing markup', () => {
  it.each([
    ['early', '提早開賽'], ['late', '延遲開賽'], ['overdue', '已過預定時間'],
  ] as const)('shows isolated %s labels and actual clocks in both views', (timing, label) => {
    const table = crossTable(2);
    const cell = table.cells.get('0')!.get('1')!;
    Object.assign(cell, { status: 'live', time: '10:00', court: '場地 2', timing, actualClock: '10:06' });
    const cross = renderToStaticMarkup(createElement(CrossTableView, { table }));
    expect(cross).toContain(`aria-label="隊伍 1 對 隊伍 2，進行中 ${label} 13 : 7 場次 1 · 10:00 · 場地 2 實際 10:06"`);
    const rounds: SwissRound[] = [{ roundNo: 1, pending: false, pairings: [{
      id: 'swiss', label: '瑞士第 1 輪', matchNo: 1, teamA: '甲', teamB: '乙',
      result: '未開始', walkover: false, status: 'live' as const,
      time: '10:00', court: '場地 2', timing, overdueWindow: null, actualClock: '10:06',
    }] }];
    const swiss = renderToStaticMarkup(createElement(SwissRounds, { rounds }));
    for (const html of [cross, swiss]) {
      expect(html).toContain(label);
      expect(html).toContain('實際 10:06');
      expect(html).toContain('10:00');
      expect(html).toMatch(/<span data-start-timing="true"><span/);
      expect(html).toMatch(/<span data-start-timing="true"[^>]*>[^<]*<svg[^>]*width="12"[^>]*height="12"[^>]*class="[^"]*lucide-play/);
      const displayedStatus = html.indexOf('>進行中');
      const displayedTiming = html.indexOf(`>${label}`);
      expect(displayedStatus).toBeGreaterThan(-1);
      expect(displayedTiming).toBeGreaterThan(-1);
      expect(displayedStatus).toBeLessThan(displayedTiming);
    }
    cell.timing = null; cell.actualClock = null;
    rounds[0].pairings[0].timing = null;
    rounds[0].pairings[0].actualClock = null;
    for (const html of [renderToStaticMarkup(createElement(CrossTableView, { table })), renderToStaticMarkup(createElement(SwissRounds, { rounds }))]) {
      expect(html).not.toContain('data-start-timing="true"');
      expect(html).not.toContain('實際');
    }
    cell.time = '約 10:00'; cell.actualClock = '10:06';
    rounds[0].pairings[0].time = '約 10:00'; rounds[0].pairings[0].actualClock = '10:06';
    for (const html of [renderToStaticMarkup(createElement(CrossTableView, { table })), renderToStaticMarkup(createElement(SwissRounds, { rounds }))]) {
      expect(html).toContain('約 10:00');
      expect(html).toContain('實際 10:06');
      expect(html).not.toContain(label);
    }
  });

  it('keeps timing computation and render clocks out of the assigned display components', () => {
    for (const path of ['../../components/BracketTree.tsx', '../../app/(app)/t/[id]/bracket/GroupDoubleElimView.tsx', '../../app/(app)/t/[id]/bracket/CrossTableView.tsx', '../../app/(app)/t/[id]/bracket/SwissRounds.tsx']) {
      const source = readFileSync(new URL(path, import.meta.url), 'utf8');
      expect(source).not.toMatch(/import\s+(?!type\b)[^;]*from\s*['"][^'"]*start-timing['"]/);
      expect(source).not.toMatch(/new Date\s*\(|Date\.now\s*\(/);
    }
  });
});

describe('round robin diagram layout', () => {
  it.each([3, 5, 6])('keeps every %s-team match label clear of the others', (count) => {
    const { labels } = rrLayout(count);
    const spots = [...labels.values()];
    for (const [i, p] of spots.entries()) for (const q of spots.slice(i + 1)) {
      expect(Math.abs(p[0] - q[0]) >= 48 || Math.abs(p[1] - q[1]) >= 32).toBe(true);
    }
  });

  it('puts five-team labels at the exact middle of each line', () => {
    const { labels, vertices } = rrLayout(5);
    for (const [key, [x, y]] of labels) {
      const [a, b] = key.split(':').map(Number);
      expect(x).toBeCloseTo((vertices[a][0] + vertices[b][0]) / 2);
      expect(y).toBeCloseTo((vertices[a][1] + vertices[b][1]) / 2);
    }
  });

  it('keeps the approved four-team square', () => {
    expect(rrLayout(4).size).toBe(300);
    expect(rrLayout(4).labels.get('0:3')).toEqual([128, 128]);
  });
});
