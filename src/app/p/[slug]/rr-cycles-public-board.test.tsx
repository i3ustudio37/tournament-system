// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import organizerStyles from '@/app/(app)/t/[id]/schedule-step/bracket/charts.module.css';
import publicStyles from './panels.module.css';
import { StageChart } from '@/app/(board)/board/[id]/charts/StageChart';
import { roundRobinCycleFixture } from '@/app/style-check/organizer-v2/round-robin-cycles/fixture';
import { buildOpsView } from '@/lib/board/ops-model';
import { toBoardPublicSnapshot } from '@/lib/board/public-shape';
import type { PublicMatchV1 } from '@contract/v1';
import { PublicBracket } from './PublicBracket';
import { all, board, FakeResizeObserver, follow, harness, press, pressText, q, uuid } from './phone/bracket/test-utils';

const flag = vi.hoisted(() => ({ enabled: true }));
vi.mock('@/lib/engine/round-robin-cycles', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/engine/round-robin-cycles')>(),
  get ROUND_ROBIN_CYCLES_ENABLED() { return flag.enabled; },
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => '/p/specimen',
  useRouter: () => ({ refresh() {}, push() {} }),
}));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: (props: React.ComponentProps<'a'>) => createElement('a', props) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
beforeEach(() => {
  flag.enabled = true;
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(700);
  Object.defineProperty(SVGElement.prototype, 'getBBox', {
    configurable: true, value: () => ({ x: 0, y: 0, width: 20, height: 20 }),
  });
  HTMLElement.prototype.scrollTo = () => {};
  localStorage.clear();
});
afterEach(async () => {
  await h.cleanup();
  Reflect.deleteProperty(SVGElement.prototype, 'getBBox');
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
});

function fixture(args: Parameters<typeof roundRobinCycleFixture>, omit?: (match: PublicMatchV1) => boolean) {
  const { snapshot, ops, stage } = roundRobinCycleFixture(...args);
  ops.entries = snapshot.teams.map(team => ({
    stageId: stage.id, teamId: team.id, seedInStage: team.seed,
    groupNo: snapshot.matches.find(match => match.teamAId === team.id || match.teamBId === team.id)?.groupNo ?? null,
  }));
  const serialized = toBoardPublicSnapshot(snapshot, ops);
  const wire = omit ? { ...serialized, matches: serialized.matches.filter(match => !omit(match)) } : serialized;
  const missingIds = new Set(serialized.matches.filter(match => omit?.(match)).map(match => match.id));
  const visibleMatches = snapshot.matches.filter(match => !missingIds.has(match.id));
  const chart = buildOpsView(snapshot, ops, undefined, wire).charts?.[0];
  const publicDesktop = <PublicBracket basePath="/p/specimen" stages={snapshot.stages} matches={visibleMatches}
    teams={snapshot.teams} entries={ops.entries} />;
  const boardChart = (onMatch = vi.fn()) =>
    <StageChart chart={chart} nextRound={null} onMatch={onMatch} onDrawNext={() => {}} />;
  const groups = [...Map.groupBy(wire.matches, match => match.groupNo).values()];
  return { wire, publicDesktop, boardChart, groups };
}

const controls = () => all('[aria-label="循環"]');
const selectedCycle = (root: ParentNode) => q('button[aria-pressed="true"]', root)?.textContent;
const switchMode = async (label: string, mode: '表' | '圖') => {
  const control = q(`[aria-label="${label}"]`);
  expect(control).not.toBeNull();
  await pressText(mode, control!);
};
const toggleCycle = async (root: ParentNode, cycle: number) => {
  await pressText(`第 ${cycle} 循環`, root);
  expect(selectedCycle(root)).toBe(`第 ${cycle} 循環`);
};

function assertScores(table: HTMLElement, fixtures: PublicMatchV1[], count: number, wire: ReturnType<typeof fixture>['wire']) {
  const teams = wire.teams.filter(team => fixtures.some(match => match.teamAId === team.id || match.teamBId === team.id));
  const cells = all('[data-cycle-cell]', table);
  expect(cells).toHaveLength(teams.length * (teams.length - 1));
  const pairs = teams.flatMap(a => teams.flatMap(b => a === b ? [] : [[a, b]]));
  pairs.forEach(([a, b], index) => {
    const expected = Array.from({ length: count }, (_, i) => {
      const match = fixtures.find(match => match.cycleNo === i + 1 && [match.teamAId, match.teamBId].includes(a.id)
        && [match.teamAId, match.teamBId].includes(b.id));
      if (!match || match.status === 'pending') return '—';
      if (match.status === 'playing') return '進行中';
      return a.id === match.teamAId ? `${match.scoreA}:${match.scoreB}` : `${match.scoreB}:${match.scoreA}`;
    });
    const cell = cells[index];
    const lines = [...(q('button', cell) ?? cell).children];
    expect(lines.map(line => line.textContent), `${a.name} 對 ${b.name}`).toEqual(expected);
    expect(cell.textContent).not.toMatch(/循環|場次/);
    expect(cell.hasAttribute('data-state')).toBe(false);
  });
}

const phases = [['first-live', 1], ['first-done', 2], ['second-live', 2], ['all-done', null]] as const;
describe.each([[3, 2, 1], [9, 3, 2], [4, 4, 1]])('%i teams × %i cycles', (teams, count, groupCount) => {
  it.each(phases)('keeps every pairing and switches to one cycle in %s', async (phase, expectedCycle) => {
    const { wire, publicDesktop, boardChart, groups } = fixture([teams, count, phase, groupCount]);
    const defaultCycle = expectedCycle ?? count;
    if (groupCount === 2) {
      const short = groups.find(matches => matches.length === 6 * count)!;
      expect(short.find(match => match.roundNo === 6)?.cycleNo).toBe(2);
    }
    localStorage.setItem('public-rr-view:/p/specimen', 'diagram');
    await h.mount(publicDesktop);
    expect(controls()).toHaveLength(groupCount);
    for (const [index, control] of controls().entries()) {
      expect(selectedCycle(control)).toBe(`第 ${defaultCycle} 循環`);
      const figure = () => control.closest('div[hidden], [class*="rrDiagramView"]')?.querySelector('figure');
      for (let cycle = 1; cycle <= count; cycle++) {
        await toggleCycle(control, cycle);
        const expected = groups[index].filter(match => match.cycleNo === cycle);
        const no = [...figure()!.querySelectorAll('svg [role="button"]')].map(el => Number(el.getAttribute('aria-label')?.match(/場次 (\d+)/)?.[1]));
        expect(no.sort((a, b) => a - b)).toEqual(expected.map(match => match.matchNo!).sort((a, b) => a - b));
      }
    }
    await switchMode('循環賽 A 組循環賽檢視', '表');
    expect(controls()).toHaveLength(0);
    all('table[data-cycle-table]').filter((_, i) => i % 2 === 0).forEach((table, index) => {
      expect(table.style.getPropertyValue('--cycle-count')).toBe(String(count));
      assertScores(table, groups[index], count, wire);
    });
    await h.unmount();

    await h.mount(board(wire));
    expect(selectedCycle(controls()[0])).toBe(`第 ${defaultCycle} 循環`);
    for (let cycle = 1; cycle <= count; cycle++) {
      await toggleCycle(controls()[0], cycle);
      all('[data-rr-card]').forEach((card, index) => {
        const expected = groups[index].filter(match => match.cycleNo === cycle);
        expect(all('[data-edge]', card)).toHaveLength(expected.length);
        expect(all('[data-edge][data-state="done"]', card)).toHaveLength(expected.filter(match => match.status === 'done').length);
        expect(all('[data-edge][data-state="playing"]', card)).toHaveLength(expected.filter(match => match.status === 'playing').length);
      });
    }
    await switchMode('顯示方式', '表');
    expect(controls()).toHaveLength(0);
    all('[data-cycle-table]').forEach((table, index) => {
      expect(table.style.getPropertyValue('--rr-row-height')).toBe(`${Math.max(48, 18 * count + 12)}px`);
      expect(table.hasAttribute('data-fit')).toBe(false);
      assertScores(table, groups[index], count, wire);
    });
    await h.unmount();

    await h.mount(boardChart());
    for (const [index, matches] of groups.entries()) {
      if (index > 0) await press(all('[aria-label="分組"] button')[index]);
      if (index === 0) expect(selectedCycle(controls()[0])).toBe(`第 ${defaultCycle} 循環`);
      for (let cycle = 1; cycle <= count; cycle++) {
        await toggleCycle(controls()[0], cycle);
        expect(all('svg [data-chart-match]').map(el => el.dataset.chartMatch).sort())
          .toEqual(matches.filter(match => match.cycleNo === cycle).map(match => match.id).sort());
      }
      await switchMode('賽程圖顯示方式', '表');
      expect(controls()).toHaveLength(0);
      const table = q('[data-cycle-table]')!;
      expect(table.style.getPropertyValue('--cycle-count')).toBe(String(count));
      assertScores(table, matches, count, wire);
      if (index < groups.length - 1) await switchMode('賽程圖顯示方式', '圖');
    }
  });
});

it('uses ordered pairing dialogs and returns the mobile focus to the table cell', async () => {
  const { wire, publicDesktop, boardChart, groups } = fixture([3, 2, 'all-done']);
  const [a, b] = wire.teams;
  const pair = groups[0].filter(match => [match.teamAId, match.teamBId].includes(a.id) && [match.teamAId, match.teamBId].includes(b.id));
  await h.mount(publicDesktop);
  await switchMode('循環賽 A 組循環賽檢視', '表');
  await press(q('[data-cycle-cell] button'));
  const desktopSections = all(`[role="dialog"] .${publicStyles.rrCycleDetails} > li`);
  expect(desktopSections).toHaveLength(2);
  expect(desktopSections[1].previousElementSibling).toBe(desktopSections[0]);
  expect(desktopSections.map(section => q('h4', section)?.textContent)).toEqual(pair.map((match, i) =>
    `第 ${i + 1} 循環 · 場次 ${match.matchNo} · 場地 ${match.courtNo}`));
  await h.unmount();

  const phoneWire = JSON.parse(wire.teams.reduce((json, team, i) => json.replaceAll(team.id, uuid(i + 1)), JSON.stringify(wire))) as typeof wire;
  follow(phoneWire, phoneWire.teams[0].id);
  await h.mount(board(phoneWire));
  await switchMode('顯示方式', '表');
  const trigger = q('[data-cycle-cell] button')!;
  await press(trigger);
  expect(all('dialog[open]')).toHaveLength(1);
  expect(q('dialog[open] h2')?.textContent).toBe(`${a.name} 對 ${b.name}`);
  expect(all('dialog[open] li h3').map(h => h.textContent)).toEqual(pair.map((match, i) =>
    `第 ${i + 1} 循環 · 第 ${match.matchNo} 場 · ${match.courtNo === 1 ? "中央球場" : `場地 ${match.courtNo}`}`));
  for (const [index, card] of all('dialog[open] [data-match-detail]').entries()) {
    const match = pair[index];
    const scores = match.teamAId === a.id ? [match.scoreA, match.scoreB] : [match.scoreB, match.scoreA];
    expect(all('[class*="detailName"]', card).map(name => name.textContent)).toEqual([`1. ${a.name}`, `2. ${b.name}`]);
    expect(all('[class*="detailScore"]', card).map(score => score.textContent)).toEqual(scores.map(String));
    expect(q('[data-followed] [data-kind="follow"]', card)?.textContent).toBe('追蹤');
    expect(q('li > button', card)).toBeNull();
  }
  await pressText('完成', q('dialog[open]')!);
  expect(document.activeElement).toBe(trigger);
  await h.unmount();

  const onMatch = vi.fn();
  await h.mount(boardChart(onMatch));
  await switchMode('賽程圖顯示方式', '表');
  await press(q('[data-cycle-cell] button'));
  const boardSections = all(`[role="dialog"] .${organizerStyles.rrCycleDetails} > li`);
  expect(boardSections).toHaveLength(2);
  boardSections.forEach((section, i) => {
    const match = pair[i];
    const court = wire.schedule.courts.find(court => court.courtNo === match.courtNo)?.name ?? `場地 ${match.courtNo}`;
    const heading = q('h4', section);
    const card = q(`button > .${organizerStyles.rrCycleMatch}`, section)!;
    expect(heading?.textContent).toBe(`第 ${i + 1} 循環 · 場次 ${match.matchNo} · ${court}`);
    expect(heading?.nextElementSibling).toBe(card.parentElement);
    const teams = all(`.${organizerStyles.teamLine}`, card);
    expect(teams.map(team => team.firstElementChild?.textContent)).toEqual([a.name, b.name]);
    const scores = match.teamAId === a.id ? [match.scoreA, match.scoreB] : [match.scoreB, match.scoreA];
    expect(teams.map(team => team.lastElementChild?.textContent)).toEqual(scores.map(String));
    expect(teams.map(team => team.dataset.state)).toEqual(scores.map(score => score === Math.max(...scores.map(Number)) ? 'win' : undefined));
  });
  await press(all('[role="dialog"] li button')[1]);
  expect(onMatch).toHaveBeenCalledExactlyOnceWith(pair[1].id);
  expect(q('[role="dialog"]')).toBeNull();
});

it('keeps single-cycle cells on their original interaction paths', async () => {
  const { wire, publicDesktop, boardChart } = fixture([3, 1, 'all-done']);
  await h.mount(publicDesktop);
  await switchMode('循環賽 A 組循環賽檢視', '表');
  expect(q('table tbody button')).not.toBeNull(); // Existing compact fallback stays interactive.
  expect(q('table tbody td[aria-labelledby] button')).toBeNull();
  expect(q('[data-cycle-table]')).toBeNull();
  await h.unmount();

  await h.mount(board(wire));
  await switchMode('顯示方式', '表');
  await press(q('[role="cell"] button'));
  expect(q('dialog[open] h2')?.textContent).toMatch(/^#\d+/);
  expect(q('dialog[open] li')).toBeNull();
  await h.unmount();

  const onMatch = vi.fn();
  await h.mount(boardChart(onMatch));
  await switchMode('賽程圖顯示方式', '表');
  const button = q('button[data-chart-match]')!;
  await press(button);
  expect(q('[role="dialog"]')).toBeNull();
  expect(onMatch).toHaveBeenCalledExactlyOnceWith(button.dataset.chartMatch);
});

it('keeps six-team groups on tables and turns off mobile fullscreen fitting for multiple cycles', async () => {
  const { wire, publicDesktop, boardChart } = fixture([6, 4, 'idle']);
  await h.mount(publicDesktop);
  expect(controls()).toHaveLength(0);
  expect(q('figure')).toBeNull();
  await h.unmount();
  await h.mount(boardChart());
  expect(controls()).toHaveLength(0);
  expect(q('[data-cycle-table]')).not.toBeNull();
  await h.unmount();
  await h.mount(board(wire));
  expect(controls()).toHaveLength(0);
  await pressText('全螢幕');
  const table = q('[data-bracket-fullscreen] [data-full-scroll] [data-cycle-table]:not([data-fit])');
  expect(Number.parseFloat(table?.style.getPropertyValue('--rr-row-height') ?? '')).toBe(84);
});


it('leaves a missing pairing as a dash in the correct cycle across all three tables', async () => {
  const { wire, publicDesktop, boardChart, groups } = fixture([3, 3, 'all-done'], match => match.cycleNo === 2 && match.matchNo === 6);
  await h.mount(publicDesktop);
  await switchMode('循環賽 A 組循環賽檢視', '表');
  assertScores(q('table[data-cycle-table]')!, groups[0], 3, wire);
  await h.unmount();
  await h.mount(board(wire));
  await switchMode('顯示方式', '表');
  assertScores(q('[data-cycle-table]')!, groups[0], 3, wire);
  await h.unmount();
  await h.mount(boardChart());
  await switchMode('賽程圖顯示方式', '表');
  assertScores(q('[data-cycle-table]')!, groups[0], 3, wire);
});


it.each(['second-live', 'all-done'] as const)('keeps desktop group totals and the table stable in 圖＋表 for %s', async phase => {
  const { wire, publicDesktop } = fixture([3, 2, phase]);
  await h.mount(publicDesktop);
  expect(q('[data-wide-view="pair"]')).not.toBeNull();
  expect(controls()).toHaveLength(1);
  const completed = wire.matches.filter(match => match.status === 'done');
  const totals = () => q('figure figcaption')?.querySelector('div > span')?.textContent;
  const records = () => all('figure figcaption ol li > span:last-child').map(el => el.textContent);
  const expected = wire.teams.map(team => {
    const played = completed.filter(match => [match.teamAId, match.teamBId].includes(team.id));
    const wins = played.filter(match => (match.scoreA! > match.scoreB! ? match.teamAId : match.teamBId) === team.id);
    return `${wins.length} 勝 ${played.length - wins.length} 敗`;
  });
  const table = q('table[data-cycle-table]')!;
  const markup = table.outerHTML;
  for (const cycle of [1, 2]) {
    await toggleCycle(controls()[0], cycle);
    expect(totals()).toBe(`完成 ${completed.length}／6 場`);
    expect(records()).toEqual(expected);
    const matches = all('figure svg [role="button"]').map(edge => Number(edge.getAttribute('aria-label')?.match(/場次 (\d+)/)?.[1]));
    expect(matches.sort()).toEqual(wire.matches.filter(match => match.cycleNo === cycle).map(match => match.matchNo).sort());
    expect(q('table[data-cycle-table]')).toBe(table);
    expect(table.outerHTML).toBe(markup);
  }
});

it('uses the same typography class for desktop score buttons in one or multiple cycles', async () => {
  await h.mount(fixture([3, 1, 'all-done']).publicDesktop);
  const legacyClass = q('table tbody button')!.className;
  await h.unmount();
  await h.mount(fixture([3, 2, 'all-done']).publicDesktop);
  expect(q('table[data-cycle-table] [data-cycle-cell] button')!.classList.contains(legacyClass)).toBe(true);
});

it('shows a live cycle in the mobile pairing panel and opens only one match from a diagram edge', async () => {
  const { wire } = fixture([3, 2, 'second-live']);
  const playing = wire.matches.find(match => match.status === 'playing')!;
  playing.scoreA = 6;
  playing.scoreB = 4;
  const a = wire.teams.find(team => team.id === playing.teamAId)!;
  const b = wire.teams.find(team => team.id === playing.teamBId)!;
  await h.mount(board(wire));
  await press(q('[data-edge][data-state="playing"]'));
  expect(q('dialog[open] h2')?.textContent).toContain(`#${playing.matchNo}`);
  expect(all('dialog[open] [data-match-detail]')).toHaveLength(1);
  await pressText('完成', q('dialog[open]')!);
  await switchMode('顯示方式', '表');
  await press(q(`[data-cycle-cell] button[aria-label="${a.name} 對 ${b.name}"]`));
  const section = all('dialog[open] li')[1];
  expect(q('h3', section)?.textContent).toBe(`第 2 循環 · 第 ${playing.matchNo} 場 · 場地 ${playing.courtNo}`);
  expect(q('[data-kind="playing"]', section)?.textContent).toBe('進行中');
  expect(all('[class*="detailScore"]', section).map(score => score.textContent)).toEqual(['6', '4']);
});


it('uses the organizer match card and red status for the board live pairing', async () => {
  const { wire, boardChart } = fixture([3, 2, 'second-live']);
  const playing = wire.matches.find(match => match.status === 'playing')!;
  const [a, b] = [playing.teamAId, playing.teamBId].map(id => wire.teams.find(team => team.id === id)!);
  await h.mount(boardChart());
  await switchMode('賽程圖顯示方式', '表');
  await press(q(`[data-cycle-cell] button[aria-label="${a.name} 對 ${b.name}"]`));
  const card = q(`[role="dialog"] .${organizerStyles.rrCycleMatch}[data-playing]`)!;
  expect(q(`.${organizerStyles.rrPlaying}`, card)?.textContent).toBe('進行中');
  expect(all(`.${organizerStyles.teamLine}`, card)).toHaveLength(2);
});
