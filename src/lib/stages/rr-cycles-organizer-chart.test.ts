// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StageChart } from '@/app/(app)/t/[id]/schedule-step/bracket/StageChart';
import { buildOrganizerStageChart } from '@/app/(app)/t/[id]/schedule-step/bracket/organizer-stage-chart';
import { RoundRobinDiagram } from '@/app/(app)/t/[id]/schedule-step/bracket/RoundRobinChart';
import { ScheduleInspection } from '@/app/(app)/t/[id]/schedule-step/ScheduleInspection';
import { BracketInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { buildStageSections } from '@/app/(app)/t/[id]/bracket/model';
import { PublicBracket } from '@/app/p/[slug]/PublicBracket';
import { buildOpsView } from '@/lib/board/ops-model';
import { cycleOfRound } from '@/lib/engine/round-robin-cycles';
import { roundRobinCycleFixture } from '@/app/style-check/organizer-v2/round-robin-cycles/fixture';
import { roundRobinPrintFixture } from '@/app/style-check/print/round-robin/fixture';
import { parseScheduleView } from './schedule-view-model';

const flag = vi.hoisted(() => ({ enabled: true }));
vi.mock('@/lib/engine/round-robin-cycles', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/engine/round-robin-cycles')>(),
  get ROUND_ROBIN_CYCLES_ENABLED() { return flag.enabled; },
}));
vi.mock('next/link', () => ({ default: 'a' }));
vi.mock('next/navigation', async importOriginal => ({ ...(await importOriginal<typeof import('next/navigation')>()), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/(app)/t/[id]/schedule-draft-actions', () => ({
  saveDraftMove: vi.fn(), saveDraftSwap: vi.fn(), saveDraftLocks: vi.fn(),
  saveDraftRenumber: vi.fn(),
  applyScheduleDraft: vi.fn(), discardScheduleDraft: vi.fn(), removeDraftMatches: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/schedule-edit-actions', () => ({
  moveMatch: vi.fn(), swapMatches: vi.fn(), setMatchLocks: vi.fn(), renumberByTime: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/schedule/actions', () => ({
  adjustMatch: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  flag.enabled = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(920);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(700);
  localStorage.clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Fixture = ReturnType<typeof roundRobinCycleFixture>;
const now = new Date('2026-08-01T02:00:00.000Z');
const cycleControls = () => host.querySelector('[aria-label="循環"]');
const modeButton = (mode: '圖' | '表') => [...host.querySelectorAll<HTMLButtonElement>('[aria-label="賽程圖顯示方式"] button')]
  .find(button => button.textContent === mode);
const click = async (element: HTMLElement | undefined | null) => {
  expect(element).toBeTruthy();
  await act(async () => element!.click());
};

function renderInspection(fixture: Fixture) {
  const { snapshot, stage, ops: input } = fixture;
  const { chart, multiCycle } = buildOrganizerStageChart(snapshot, input, stage.id);
  const { schedule, stages, matches, tournament } = snapshot;
  const query = parseScheduleView({ view: 'bracket', d: '1' }, schedule.divisions, schedule.days, stages);
  return act(async () => root.render(createElement(ScheduleInspection, {
    tournamentId: tournament.id, name: schedule.divisions[0].name, count: matches.length,
    query: { ...query, view: 'bracket' }, days: schedule.days, empty: '尚未產生',
    chart: createElement(StageChart, { chart, multiCycle, nextRound: null }),
    print: printView(fixture),
  })));
}

function printView({ snapshot }: Fixture) {
  const { teams, stages, matches } = snapshot;
  const sections = buildStageSections({ stages, matches, teamNames: new Map(teams.map(team => [team.id, team.name])),
    teamOrder: teams.map(team => team.id) }, now, { includeRoundRobinCycles: true });
  return createElement(BracketInspectionPrint, {
    sections, matches, teams, tournamentName: snapshot.tournament.name,
    divisionName: snapshot.schedule.divisions[0].name, venue: null,
    eventDates: ['2026-08-01'],
  });
}

function expectedPair({ snapshot, rounds }: Fixture, row: string, column: string) {
  return snapshot.matches.filter(match =>
    (match.teamAId === row && match.teamBId === column) || (match.teamAId === column && match.teamBId === row),
  ).sort((left, right) => cycleOfRound(left.roundNo, rounds) - cycleOfRound(right.roundNo, rounds));
}

function expectedScore(match: Fixture['snapshot']['matches'][number], row: string) {
  if (match.status === 'playing') return '進行中';
  if (match.status === 'pending') return '—';
  return match.teamAId === row ? `${match.scoreA}:${match.scoreB}` : `${match.scoreB}:${match.scoreA}`;
}

const phases = [['first-live', 1], ['first-done', 2], ['second-live', 2], ['all-done', 'last']] as const;

describe.each([[3, 2], [4, 3], [5, 4]])('%i teams × %i cycles in the organizer inspection', (teamCount, cycleCount) => {
  it.each(phases)('uses the correct scores, panel and diagram for %s', async (phase, defaultCycle) => {
    const fixture = roundRobinCycleFixture(teamCount, cycleCount, phase);
    await renderInspection(fixture);
    const teams = fixture.snapshot.teams;
    const controls = cycleControls()!;
    expect(controls.querySelector('button[aria-pressed=true]')?.textContent)
      .toBe(`第 ${defaultCycle === 'last' ? cycleCount : defaultCycle} 循環`);
    expect(controls.previousElementSibling?.querySelector('[aria-label="賽程圖顯示方式"]')).toBeTruthy();
    for (const [index, button] of [...controls.querySelectorAll('button')].entries()) {
      await click(button);
      const expectedIds = fixture.snapshot.matches.filter(match => cycleOfRound(match.roundNo, fixture.rounds) === index + 1)
        .map(match => match.id).sort();
      expect([...host.querySelectorAll('svg [data-chart-match]')].map(edge => edge.getAttribute('data-chart-match')).sort())
        .toEqual(expectedIds);
    }

    await click(modeButton('表'));
    expect(cycleControls()).toBeNull();
    const table = host.querySelector('[data-organizer-schedule-chart] [role=table]')!;
    const rows = [...table.querySelectorAll('[role=row]')].slice(1);
    const pairButtons: HTMLButtonElement[] = [];
    for (const [i, row] of rows.entries()) {
      for (const [j, cell] of [...row.querySelectorAll('[role=cell]')].entries()) {
        if (i === j) {
          expect(cell.querySelector('button')).toBeNull();
          continue;
        }
        const pair = expectedPair(fixture, teams[i].id, teams[j].id);
        expect(pair).toHaveLength(cycleCount);
        const button = cell.querySelector('button')!;
        pairButtons.push(button);
        const lines = [...button.children].slice(1);
        const expected = pair.map(match => expectedScore(match, teams[i].id));
        expect(lines.map(line => line.textContent)).toEqual(expected);
        for (const [index, match] of pair.entries()) {
          const line = lines[index];
          if (match.status === 'playing') expect(line.hasAttribute('data-cycle-live')).toBe(true);
          if (match.status === 'done') {
            expect(line.querySelector('b')?.textContent).toBe('13');
            expect(line.querySelector('[data-cycle-win]') !== null).toBe(match.teamAId === teams[i].id);
          }
        }
      }
    }
    await click(pairButtons[0]);
    const detail = document.querySelector('[role=dialog]')!;
    const pair = expectedPair(fixture, teams[0].id, teams[1].id);
    expect([...detail.querySelectorAll('li h4')].map(heading => heading.textContent)).toEqual(
      pair.map((match, index) => expect.stringMatching(`第 ${index + 1} 循環 · 場次 ${match.matchNo} · `)),
    );
    expect(detail.querySelectorAll('li')).toHaveLength(cycleCount);
  });

  it.each(phases)("prints the ordered fixture numbers and only completed scores for %s", (phase) => {
    const fixture = roundRobinCycleFixture(teamCount, cycleCount, phase);
    host.innerHTML = renderToStaticMarkup(printView(fixture));
    const { teams } = fixture.snapshot;
    const rows = [...host.querySelectorAll('[data-print-cross-table] tbody tr')];
    expect(rows).toHaveLength(teams.length);
    for (const [i, row] of rows.entries()) {
      for (const [j, column] of teams.entries()) {
        const cell = row.querySelectorAll('td')[j];
        if (i === j) {
          expect(cell.children).toHaveLength(0);
          continue;
        }
        const pair = expectedPair(fixture, teams[i].id, column.id);
        expect([...cell.children].map(line => line.firstElementChild?.textContent))
          .toEqual(pair.map(match => `#${match.matchNo}`));
        expect([...cell.children].map(line => line.children[1]?.textContent))
          .toEqual(pair.map(match => match.status === 'done' ? expectedScore(match, teams[i].id).replace(':', ' : ') : undefined));
        expect([...cell.children].map(line => line.querySelector("[data-winner]")?.textContent))
          .toEqual(pair.map(match => match.status === 'done' ? '13' : undefined));
      }
    }
  });
});

it('keeps the panel title order for completed and live scores when home and away reverse', async () => {
  const fixture = roundRobinCycleFixture(3, 4, 'all-done');
  const [row, column] = fixture.snapshot.teams;
  const pair = expectedPair(fixture, row.id, column.id);
  expect(pair[0].teamAId).toBe(row.id);
  expect(pair[1].teamBId).toBe(row.id);
  Object.assign(pair[2], { status: 'playing', scoreA: 5, scoreB: null });
  Object.assign(pair[3], { status: 'pending', scoreA: null, scoreB: null });

  await renderInspection(fixture);
  await click(modeButton('表'));
  await click(host.querySelector<HTMLButtonElement>('[role=table] [role=cell] button'));
  const dialog = document.querySelector('[role=dialog]')!;
  expect(dialog.querySelector('h2')?.textContent).toBe(`${row.name} 對 ${column.name}`);
  const matches = dialog.querySelectorAll('li');
  const scores = (index: number) => [...matches[index].querySelectorAll('[class*="teamLine"]')].map(line =>
    [...line.children].map(part => part.textContent),
  );
  expect(scores(0)).toEqual([[row.name, '13'], [column.name, '3']]);
  expect(scores(1)).toEqual([[row.name, '4'], [column.name, '13']]);
  expect(scores(2)).toEqual([[row.name, '5'], [column.name, '—']]);
  expect(matches[0].querySelector('[data-state=win]')?.textContent).toBe(`${row.name}13`);
  expect(matches[1].querySelector('[data-state=win]')?.textContent).toBe(`${column.name}13`);
  expect(matches[2].querySelector('[data-playing]')?.textContent).toContain('進行中');
  expect(scores(3)).toEqual([]);
  expect(matches[3].textContent).toMatch(/\d{2}:\d{2}/);
});

it('starts at the first cycle before play and keeps the diagram unavailable for a six-team group', async () => {
  await renderInspection(roundRobinCycleFixture(5, 4, 'idle'));
  expect(cycleControls()?.querySelector('button[aria-pressed=true]')?.textContent).toBe('第 1 循環');
  await renderInspection(roundRobinCycleFixture(6, 4, 'idle'));
  expect(cycleControls()).toBeNull();
  expect(modeButton('圖')).toBeUndefined();
  expect(host.querySelector('svg[aria-label$="對戰圖"]')).toBeNull();
  expect(host.querySelectorAll('[role=table] button')).toHaveLength(30);
});

it('uses the stage-wide round offset for uneven groups and keeps empty fixture slots', () => {
  const { snapshot, stage, ops, rounds } = roundRobinCycleFixture(9, 3, 'second-live', 2);
  snapshot.matches = snapshot.matches.filter(match => cycleOfRound(match.roundNo, rounds) !== 3 || match.groupNo !== 2);
  const { multiCycle } = buildOrganizerStageChart(snapshot, ops, stage.id);
  expect(multiCycle?.defaultCycle).toBe(2);
  expect(multiCycle?.groupsByCycle.map(groups => groups.map(group => group.cells.flat().filter(Boolean).length)))
    .toEqual([[20, 12], [20, 12], [20, 0]]);
});

it('ignores a stored cycle count with the flag off and keeps the existing board chart data', async () => {
  const fixture = roundRobinCycleFixture(4, 3, 'second-live');
  flag.enabled = false;
  const { chart, multiCycle, ops } = buildOrganizerStageChart(fixture.snapshot, fixture.ops, fixture.stage.id);
  expect(multiCycle).toBeUndefined();
  expect(chart?.kind).toBe('round_robin');
  expect(ops.charts).toEqual(buildOpsView(fixture.snapshot, fixture.ops).charts);
  await renderInspection(fixture);
  expect(cycleControls()).toBeNull();
  await click(modeButton('表'));
  expect(host.querySelector('[role=table] [data-chart-match]')).toBeTruthy();
  expect(host.querySelector('[data-print-cross-table] [data-cycle-live]')).toBeNull();
});

it('keeps public desktop on its existing projection for a multi-cycle draw', () => {
  const { snapshot, stage, ops } = roundRobinCycleFixture(3, 2, 'second-live');
  const publicView = () => {
    flag.enabled = false;
    try {
      return renderToStaticMarkup(createElement(PublicBracket, {
        basePath: '/p/specimen', stages: snapshot.stages, matches: snapshot.matches, teams: snapshot.teams, entries: [],
      }));
    } finally {
      flag.enabled = true;
    }
  };
  const html = publicView();
  const sharedChart = buildOpsView(snapshot, ops).charts;
  const adapted = buildOrganizerStageChart(snapshot, ops, stage.id);
  expect(adapted.multiCycle?.groupsByCycle).toHaveLength(2);
  expect(adapted.ops.charts).toEqual(sharedChart);
  expect(publicView()).toEqual(html);
  expect(html).toContain('A 組交叉表');
  expect(html).not.toContain('第 2 循環');
  expect(html).toContain('場次 6');
  // The organizer's diagram renderer is also shared with the board. Its group shape is unchanged.
  const chart = sharedChart?.[0];
  if (chart?.kind !== 'round_robin') throw new Error('expected round-robin chart');
  const svg = renderToStaticMarkup(createElement(RoundRobinDiagram, { group: chart.groups[0], width: 320, maxHeight: 400, keepBoardLayout: true }));
  expect(svg).toContain('specimen-match-6');
});

it.each([
  ['single', [64, 64, 64, 64, 64, 40, 40, 48, 48]],
  ['draws', [60, 60, 60, 60, 60, 36, 36, 36, 48, 48]],
  ['double', [96, 96, 96, 40, 40, 48, 48]],
] as const)('uses the canvas column widths for the %s print sample', (sample, widths) => {
  host.innerHTML = renderToStaticMarkup(createElement(BracketInspectionPrint, roundRobinPrintFixture(sample)));
  const tables = [...host.querySelectorAll('[data-print-cross-table]')];
  const expected = ['', ...widths.map(width => `${width}px`)];
  expect(tables.map(table => [...table.querySelectorAll('col')].map(col => col.style.width)))
    .toEqual(Array(sample === 'double' ? 1 : 2).fill(expected));
  if (sample !== 'double') expect(tables[0].querySelector('tbody th span span')?.textContent).toBe('北海岸跨校社區全民體…');
});

it('shrinks only the matchup columns when the group exceeds the A4 width', () => {
  const fixture = roundRobinCycleFixture(7, 1, 'all-done');
  host.innerHTML = renderToStaticMarkup(printView(fixture));
  const columns = [...host.querySelectorAll<HTMLTableColElement>('[data-print-cross-table] col')];
  const widths = [47, 47, 47, 47, 47, 47, 47, 40, 40, 48, 48];
  expect(columns.map(col => col.style.width)).toEqual(['', ...widths.map(width => `${width}px`)]);
});

it('prints the Starfield double cycle on one page, in cycle order with both completed scores', () => {
  const fixture = roundRobinPrintFixture('double');
  host.innerHTML = renderToStaticMarkup(createElement(BracketInspectionPrint, fixture));
  expect(host.querySelectorAll('[data-print-page]')).toHaveLength(1);
  expect(host.querySelector('[data-print-cross-table] thead')?.textContent).not.toContain('和');
  expect(host.textContent).not.toContain('輪次對戰');
  const section = fixture.sections[0];
  if (section.kind !== 'round_robin') throw new Error('Expected a round-robin section');
  const teams = section.tables[0].entrants;
  const a = teams[0];
  const pairs = teams.slice(1).map(b => fixture.matches.filter(match =>
    [match.teamAId, match.teamBId].includes(a.id) && [match.teamAId, match.teamBId].includes(b.id),
  ).sort((a, b) => a.roundNo - b.roundNo));
  const pairIndex = pairs.findIndex(pair => pair.length === 2 && pair.every(match => match.status === 'done'));
  expect(pairIndex).toBeGreaterThanOrEqual(0);
  const pair = pairs[pairIndex];
  const cell = host.querySelector('[data-print-cross-table] tbody tr')!.querySelectorAll('td')[pairIndex + 1];
  const lines = [...cell.children];
  expect(lines.map(line => line.firstElementChild?.textContent)).toEqual(pair.map(match => `#${match.matchNo}`));
  expect(pair[0].matchNo).not.toEqual(pair[1].matchNo);
  const scores = pair.map(match => match.teamAId === a.id ? `${match.scoreA} : ${match.scoreB}` : `${match.scoreB} : ${match.scoreA}`);
  expect(lines.map(line => line.children[1]?.textContent)).toEqual(scores);
  expect(scores[0]).not.toEqual(scores[1]);
});

it('prints each draw-enabled group statistic in its own cell', () => {
  const fixture = roundRobinPrintFixture('draws');
  host.innerHTML = renderToStaticMarkup(createElement(BracketInspectionPrint, fixture));
  const tables = host.querySelectorAll('[data-print-cross-table]');
  expect(tables).toHaveLength(2);
  expect([...tables[0].querySelectorAll('thead th')].slice(-5).map(cell => cell.textContent))
    .toEqual(['勝', '和', '敗', '積分', '名次']);
  const section = fixture.sections[0];
  if (section.kind !== 'round_robin') throw new Error('Expected a round-robin section');
  const firstGroup = section.tables[0];
  expect([...tables[0].querySelectorAll('tbody tr')].map(row =>
    [...row.querySelectorAll('td')].slice(-5, -1).map(cell => Number(cell.textContent)),
  )).toEqual(firstGroup.entrants.map(team => {
    const played = fixture.matches.filter(match =>
      match.groupNo === firstGroup.groupNo && match.status === 'done' && [match.teamAId, match.teamBId].includes(team.id),
    );
    const draws = played.filter(match => match.scoreA === match.scoreB).length;
    const wins = played.filter(match => match.teamAId === team.id
      ? match.scoreA! > match.scoreB! : match.scoreB! > match.scoreA!).length;
    return [wins, draws, played.length - wins - draws, wins * 3 + draws];
  }));
  expect(tables[0].querySelector('[data-winner]')).not.toBeNull();
  expect(host.querySelectorAll('[data-print-cross-legend]')).toHaveLength(1);
});

it('keeps every fixture exactly once in each half of an oversized matrix', () => {
  const fixture = roundRobinPrintFixture('quadruple');
  host.innerHTML = renderToStaticMarkup(createElement(BracketInspectionPrint, fixture));
  const pages = [...host.querySelectorAll('[data-print-page]')];
  expect(pages).toHaveLength(2);
  expect(pages.map(page => page.querySelector('thead')?.textContent)).toEqual(Array(2).fill('隊伍12345勝敗積分名次'));
  expect(pages.map(page => page.querySelectorAll('[data-print-cross-legend]').length)).toEqual([1, 1]);
  const rows = [...host.querySelectorAll('[data-print-cross-table] tbody tr')];
  expect(rows).toHaveLength(5);
  const numbers = fixture.matches.map(match => `#${match.matchNo}`).sort();
  for (const upper of [true, false]) {
    const printed = rows.flatMap((row, i) => [...row.querySelectorAll('td')].slice(0, rows.length)
      .flatMap((cell, j) => (upper ? j > i : j < i)
        ? [...cell.children].map(line => line.firstElementChild?.textContent) : []));
    expect(printed.sort()).toEqual(numbers);
  }
});
