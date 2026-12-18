// @vitest-environment jsdom
import { WHOLE_TABLE_RATIO_STEP } from '@/lib/stages/ranking-text';
import { scheduleGroups } from '@participant/model/schedule-filter';
import { completeSheetClose } from '../test-helpers';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FOLLOWS_STORAGE_KEY } from '@/lib/public/follows';
import { PhoneTabBody } from '../PhoneTabBody';
import { all, board, bracket, byLabel, CODE, FakeResizeObserver, follow, full, harness, HREFS, press, pressText, q, roundRobin, sheet, sizes, storedTeamIds, uuid } from './test-utils';

// Four-team diagram coordinates and zero-based vertex pairs.
const taps = [
  { x: 180, y: 55, pair: [0, 1] },
  { x: 330, y: 205, pair: [1, 2] },
  { x: 180, y: 355, pair: [2, 3] },
  { x: 30, y: 205, pair: [0, 3] },
  { x: 120, y: 145, pair: [0, 2] },
  { x: 240, y: 145, pair: [1, 3] },
  { x: 185, y: 210, pair: [0, 2] },
  { x: 185, y: 200, pair: [1, 3] },
];

const pillPoints = [[158, 199], [202, 199], [158, 211], [202, 211], [180, 205]];
const drawPoints = [[175, 200], [185, 200], [175, 210], [185, 210], [180, 205]];
const pointsFor = (points: number[][], pair: number[]) => points.map(([x, y]) => ({ x, y, pair }));

const labelTaps = {
  'live-13': pointsFor(pillPoints, [0, 2]),
  'live-24': pointsFor(pillPoints, [1, 3]),
  'draw-13': [...pointsFor(drawPoints, [0, 2]), { x: 89, y: 104, pair: [0, 2] }],
  'draw-24': [...pointsFor(drawPoints, [1, 3]), { x: 271, y: 104, pair: [1, 3] }],
};


vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => '/p/2026-open-k3m9px',
}));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = harness();
const show = (...args: Parameters<typeof board>) => h.mount(board(...args));

afterEach(h.cleanup);

const modeButton = (label: '圖' | '表') => all('button', byLabel('顯示方式', bracket())!).find((el) => el.textContent === label)!;
const chips = () => all('button', byLabel('組', bracket())!);
const openGroups = async () => { await press(byLabel('選擇賽程圖', bracket())); };
const chipTexts = async () => {
  await openGroups();
  const labels = chips().map((el) => el.textContent?.replace(' 組', ''));
  await press(byLabel('關閉篩選', bracket()));
  return labels;
};
const chooseGroup = async (index: number) => { await openGroups(); await press(chips()[index]); };
const chipSelected = () => byLabel('選擇賽程圖', bracket())?.textContent?.split('・')[1]?.replace(' 組', '');
const cards = () => all('[data-rr-card]').map((el) => el.dataset.rrCard);
const pages = () => q('[data-rr-pages]')!;
const asTable = async () => { await press(modeButton('表')); };
const edge = (pair: string) => q(`[data-edge="${pair}"]`)!;
const vertex = (index: number) => all('[data-vertex]')[index];
const cells = () => all('[role="cell"]');
const dispatch = async (el: Element, event: Event) => { await act(async () => { el.dispatchEvent(event); }); await completeSheetClose(); };
const viewport = (width: number) => vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);

/** 兩個組：A 組沒有追蹤隊，B 組（uuid 5–8）有。 */
const twoGroups = () => roundRobin([4, 4]);

it('uses match labels for the card, table and fullscreen when grouped standings are absent', async () => {
  const snapshot = twoGroups();
  snapshot.results.standings = [];
  snapshot.matches = snapshot.matches.filter((match) => match.stageId === 'stage-rr').map((match) => ({
    ...match, label: `${match.groupNo === 1 ? 'A' : 'B'} 組 ${match.label}`,
  }));
  await show(snapshot);
  const labels = scheduleGroups(snapshot, 'stage-rr').map((group) => group.label);
  expect(await chipTexts()).toEqual(labels.map((label) => label.replace(/ 組$/, '')));
  expect(all('[data-rr-card]').map((card) => card.getAttribute('aria-label'))).toEqual(labels);
  await chooseGroup(1);
  await asTable();
  const card = byLabel(labels[1], bracket())!;
  expect(byLabel(`${labels[1]} 對戰表`, card)).not.toBeNull();
  await pressText('全螢幕', card);
  expect(full()?.getAttribute('aria-label')).toBe(labels[1]);
});

describe('flow 5: group chips and swipeable cards', () => {
  it('labels groups A, B, C… and shows none for a single group', async () => {
    await show(roundRobin([4, 4, 4]));
    expect(await chipTexts()).toEqual(['A', 'B', 'C']);
    expect(chipSelected()).toBe('A');
    await h.unmount();
    await show(roundRobin([4]));
    expect(byLabel('分組', bracket())).toBeNull();
    expect(q('[role="img"]')).toBeNull();
  });

  it('puts the group with a followed team first and marks only its chip', async () => {
    const s = twoGroups();
    follow(s, uuid(5));
    await show(s);
    // 排序後 B 組在最前面，字母仍是原本的。
    expect(await chipTexts()).toEqual(['B', 'A']);
    expect(chipSelected()).toBe('B');
    await openGroups();
    expect(all('[data-testid^="capsule-dot-group-"]')).toHaveLength(1);
    expect(chips()[0].querySelector('[data-testid^="capsule-dot-group-"]')).not.toBeNull();
    expect(chips()[1].querySelector('[data-testid^="capsule-dot-group-"]')).toBeNull();
    await press(byLabel('關閉篩選', bracket()));
  });

  it('draws a card only for the selected group and its neighbours, but keeps a page for every group', async () => {
    await show(roundRobin([4, 4, 4, 4]));
    expect(all('[data-rr-pages] > *')).toHaveLength(4);
    expect(cards()).toEqual(['stage-rr:1', 'stage-rr:2']);
    await chooseGroup(2);
    expect(cards()).toEqual(['stage-rr:2', 'stage-rr:3', 'stage-rr:4']);
  });

  it('pressing a chip scrolls the cards to that group', async () => {
    viewport(340);
    await show(roundRobin([4, 4, 4]));
    await chooseGroup(2);
    expect(chipSelected()).toBe('C');
    expect(pages().scrollLeft).toBe(2 * (340 + 12));
  });

  it('swiping updates the chip, and a scroll on its way to a pressed chip does not', async () => {
    viewport(340);
    await show(roundRobin([4, 4, 4]));
    await chooseGroup(2);
    // 程式捲動途中經過第 2 張：不跟著換選中。
    pages().scrollLeft = 352;
    await dispatch(pages(), new Event('scroll'));
    expect(chipSelected()).toBe('C');
    // 到達目標之後使用者自己滑回第 2 張。
    pages().scrollLeft = 2 * 352;
    await dispatch(pages(), new Event('scroll'));
    expect(chipSelected()).toBe('C');
    pages().scrollLeft = 352;
    await dispatch(pages(), new Event('scroll'));
    expect(chipSelected()).toBe('B');
    // 使用者碰到畫面就不再等程式捲動。
    await chooseGroup(0);
    await dispatch(pages(), new Event('pointerdown', { bubbles: true }));
    pages().scrollLeft = 2 * 352;
    await dispatch(pages(), new Event('scroll'));
    expect(chipSelected()).toBe('C');
  });

  it('shows dots for 2–7 groups and none for 8', async () => {
    await show(roundRobin([4, 4]));
    expect(byLabel('第 1 組，共 2 組')).not.toBeNull();
    expect(all('[role="img"] > span')).toHaveLength(2);
    await chooseGroup(1);
    expect(byLabel('第 2 組，共 2 組')).not.toBeNull();
    await h.unmount();
    await show(roundRobin([3, 3, 3, 3, 3, 3, 3, 3]));
    expect(q('[role="img"]')).toBeNull();
    expect(await chipTexts()).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
  });

  it('follows from a panel keep the group the person is looking at', async () => {
    const s = twoGroups();
    await show(s);
    await chooseGroup(1);
    await press(q('[data-rr-card="stage-rr:2"] [data-vertex]'));
    await press(byLabel('追蹤 甲隊'));
    await pressText('完成', sheet()!);
    expect(await chipTexts()).toEqual(['B', 'A']);
    expect(chipSelected()).toBe('B');
  });
});

describe('flow 6: the card', () => {
  it('has 排名 and 全螢幕 in the top row, 全螢幕 only for the table or a group under six', async () => {
    await show(roundRobin([4]));
    const head = q('[data-rr-card] > div')!;
    expect(all('button', head).map((el) => el.textContent)).toEqual(['排名', '全螢幕']);
    await h.unmount();
    await show(roundRobin([6]));
    expect(all('button', q('[data-rr-card] > div')!).map((el) => el.textContent)).toEqual(['排名', '全螢幕']);
    await press(modeButton('圖'));
    expect(all('button', q('[data-rr-card] > div')!).map((el) => el.textContent)).toEqual(['排名']);
    expect(bracket().textContent).toContain('隊伍較多，請切換到「表」');
  });

  it('fades the bottom of a table that does not fit, and the fade opens the full screen', async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    sizes.height = 100;
    await show(roundRobin([4]));
    await asTable();
    const fade = byLabel('展開完整表格')!;
    expect(fade).not.toBeNull();
    await press(fade);
    expect(full()).not.toBeNull();
    expect(q('table, [role="table"][data-full]', full()!)).not.toBeNull();
    sizes.height = 400;
  });

  it('draws no fade when the whole table fits, or in 圖 mode', async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    sizes.height = 400;
    await show(roundRobin([4]));
    await asTable();
    expect(byLabel('展開完整表格')).toBeNull();
    sizes.height = 100;
    await h.unmount();
    localStorage.clear();
    await show(roundRobin([4]));
    expect(byLabel('展開完整表格')).toBeNull();
    sizes.height = 400;
  });

  it('measures nothing with a timer', async () => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const interval = vi.spyOn(globalThis, 'setInterval');
    const frame = vi.spyOn(globalThis, 'requestAnimationFrame');
    await show(roundRobin([4, 4]));
    await chooseGroup(1);
    expect(timer).not.toHaveBeenCalled();
    expect(interval).not.toHaveBeenCalled();
    expect(frame).not.toHaveBeenCalled();
  });
});

describe('flow 7: the diagram', () => {
  it('draws the App’s canvas, a line per match, the vertices and the legend', async () => {
    await show(roundRobin([4]));
    const svg = q('svg[viewBox="-30 0 420 420"]')!;
    expect(svg.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
    expect(all('[data-edge]')).toHaveLength(6);
    expect(all('[data-vertex]').map((el) => el.getAttribute('aria-label'))).toEqual(['甲隊', '乙隊', '丙隊', '丁隊']);
    expect(all('[data-rr-legend] > span > span').map((el) => el.textContent)).toEqual(['已完賽', '勝方', '進行中', '未開始']);
    expect(q('[data-rr-header-legend] [data-rr-legend]')).not.toBeNull();
    expect(q('[class*="diagram"] [data-rr-legend]')).toBeNull();
    // 透明的點擊線 20 寬。
    expect(q('line[stroke-width="20"]', edge('0-1'))).not.toBeNull();
  });

  it('draws a finished match with both scores at the ends and a green segment on the winning side', async () => {
    await show(roundRobin([4]));
    const done = edge('0-1');
    expect(done.getAttribute('data-state')).toBe('done');
    const line = q('[data-edge-line]', done)!;
    expect(line.getAttribute('stroke')).toBe('var(--text-muted)');
    expect(line.getAttribute('stroke-dasharray')).toBeNull();
    expect(all('[data-score]', done).map((el) => el.textContent)).toEqual(['13', '5']);
    const wins = all('[data-win-segment]', done);
    expect(wins).toHaveLength(1);
    expect(wins[0].getAttribute('stroke')).toBe('var(--success)');
    expect(wins[0].getAttribute('stroke-width')).toBe('3.5');
    const [winner, loser] = all('[data-score]', done);
    expect([winner.getAttribute('fill'), winner.getAttribute('font-weight')]).toEqual(['var(--on-accent)', '800']);
    expect([loser.getAttribute('fill'), loser.getAttribute('font-weight')]).toEqual(['var(--text)', '800']);
    // 26×18 的分數框。
    expect(all('[data-score-badge]', done).map((el) => [el.tagName, el.getAttribute('r')])).toEqual([['circle', '10'], ['circle', '10']]);
    expect(all('rect:not([data-label-hit])', done)).toHaveLength(0);
    expect(all('[data-label-hit]', done).map(el => el.getAttribute('fill'))).toEqual(['transparent', 'transparent']);
  });

  it('places a solid non-interactive focus line underneath each match line', async () => {
    await show(roundRobin([4]));
    const coordinates = ['x1', 'y1', 'x2', 'y2'];
    for (const match of all('[data-edge]')) {
      const line = q('[data-edge-line]', match)!;
      const focusLine = q('[data-edge-focus]', match)!;
      expect(line.previousElementSibling).toBe(focusLine);
      expect(coordinates.map(name => focusLine.getAttribute(name)))
        .toEqual(coordinates.map(name => line.getAttribute(name)));
      expect(Number(focusLine.getAttribute('stroke-width'))).toBe(Number(line.getAttribute('stroke-width')) + 6);
      expect(focusLine.getAttribute('stroke')).toBe('var(--focus-ring)');
      expect(focusLine.getAttribute('stroke-linecap')).toBe('round');
      expect(focusLine.hasAttribute('stroke-dasharray')).toBe(false);
      expect(focusLine.getAttribute('pointer-events')).toBe('none');
      expect(focusLine.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('draws a match in play dashed in red with a 進行中 pill in the middle, and an unplayed one thin and dotted', async () => {
    await show(roundRobin([4]));
    const playing = edge('0-2');
    const line = q('[data-edge-line]', playing)!;
    expect([line.getAttribute('stroke'), line.getAttribute('stroke-width'), line.getAttribute('stroke-dasharray')]).toEqual(['var(--accent)', '3', '7 5']);
    const pill = q('[data-playing-pill]', playing)!;
    expect(pill.textContent).toBe('進行中');
    expect([q('rect', pill)!.getAttribute('width'), q('rect', pill)!.getAttribute('height'), q('rect', pill)!.getAttribute('rx')]).toEqual(['52', '20', '10']);
    expect(all('[data-score]', playing)).toHaveLength(0);
    const pending = edge('0-3');
    const dotted = q('[data-edge-line]', pending)!;
    expect([dotted.getAttribute('stroke'), dotted.getAttribute('stroke-width'), dotted.getAttribute('stroke-dasharray')]).toEqual(['var(--border-strong)', '1.5', '3 4']);
    expect(q('[data-playing-pill]', pending)).toBeNull();
    expect(all('[data-score]', pending)).toHaveLength(0);
  });

  it('fills a followed vertex with the info colour and thickens its lines', async () => {
    const s = roundRobin([4]);
    follow(s, uuid(1));
    await show(s);
    const first = q('[data-vertex-circle]', vertex(0))!;
    expect([first.getAttribute('r'), first.getAttribute('fill'), first.getAttribute('stroke')]).toEqual(['13', 'var(--text-subtle)', 'var(--text-subtle)']);
    expect(vertex(0).hasAttribute('data-followed')).toBe(true);
    const other = q('[data-vertex-circle]', vertex(1))!;
    expect(other.getAttribute('fill')).toBe('var(--text-subtle)');
    expect(q('[data-team-name]', vertex(0))!.getAttribute('fill')).toBe('var(--info)');
    expect(q('[data-team-name]', vertex(0))!.getAttribute('font-weight')).toBe('800');
    expect(q('[data-edge-line]', edge('0-3'))!.getAttribute('stroke-width')).toBe('3');
    expect(q('[data-edge-line]', edge('2-3'))!.getAttribute('stroke-width')).toBe('1.5');
    expect(q('[data-win-segment]', edge('0-1'))!.getAttribute('stroke-width')).toBe('5');
  });

  it('shortens a long team name to four characters and an ellipsis, with a halo', async () => {
    await show(roundRobin([4], ['甲隊', '乙隊', '很長的隊名真的', '丁隊']));
    const name = q('[data-team-name]', vertex(2))!;
    expect(all('tspan', name).map(el => el.textContent)).toEqual(['很長的隊', '名真的']);
    expect(name.getAttribute('stroke')).toBe('var(--surface)');
    expect(name.getAttribute('stroke-width')).toBe('4');
    expect(name.getAttribute('font-size')).toBe('14');
  });

  it('opens the match panel from a line and the team panel from a vertex, with the keyboard too', async () => {
    await show(roundRobin([4]));
    expect(edge('0-1').getAttribute('aria-label')).toBe('甲隊 對 乙隊');
    await press(edge('0-1'));
    expect(sheet()!.getAttribute('aria-label')).toMatch(/場地 2/);
    await pressText('完成', sheet()!);
    expect(sheet()).toBeNull();
    for (const key of ['Enter', ' ']) {
      await dispatch(edge('0-1'), new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      expect(sheet()!.getAttribute('aria-label')).toMatch(/^#1 · /);
      await pressText('完成', sheet()!);
    }
    await press(vertex(0));
    expect(sheet()!.getAttribute('aria-label')).toBe('1. 甲隊');
    expect(byLabel('追蹤 甲隊')).not.toBeNull();
    await pressText('完成', sheet()!);
    await dispatch(vertex(1), new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(sheet()!.getAttribute('aria-label')).toBe('2. 乙隊');
  });

  it('says 隊伍較多 instead of a diagram from six teams', async () => {
    localStorageDiagram();
    await show(roundRobin([6]));
    expect(q('svg[viewBox="-30 0 420 420"]')).toBeNull();
    expect(bracket().textContent).toContain('隊伍較多，請切換到「表」');
  });
});

function localStorageDiagram() {
  localStorage.setItem('participant.round-robin-mode.v1', 'diagram');
}

describe('flow 8: the table', () => {
  const seat = (row: number) => all('[role="rowheader"]')[row];

  it('has a seed circle per team in the header and in the name column, and a cell per pair', async () => {
    await show(roundRobin([4]));
    await asTable();
    expect(all('[role="columnheader"] [class*="seed"]').map((el) => el.textContent)).toEqual(['1', '2', '3', '4']);
    expect(all('[role="rowheader"] [class*="seed"]').map((el) => el.textContent)).toEqual(['1', '2', '3', '4']);
    expect(cells()).toHaveLength(16);
    expect(q('[role="table"]')!.style.getPropertyValue('--rr-columns')).toBe('4');
  });

  it.each([3, 4, 5, 6, 8])('keeps %i-team compact names outside the keyboard-accessible score scroller', async (count) => {
    await show(roundRobin([count]));
    await asTable();
    const table = q('[data-rr-compact]')!;
    expect(table.style.getPropertyValue('--rr-columns')).toBe(String(count));
    const scroll = q('[role="region"]', table)!;
    expect(scroll.tabIndex).toBe(0);
    expect(scroll.getAttribute('aria-label')).toContain('可左右捲動');
    expect(all('[role="rowheader"]', table)).toHaveLength(count);
    expect(all('[role="rowheader"]', scroll)).toHaveLength(0);
    expect(all('[role="columnheader"]', scroll)).toHaveLength(count);
    expect(all('[role="cell"]', scroll)).toHaveLength(count * count);
    expect(q('[class*="compactGrid"]', scroll)?.contains(q('[role="cell"]', scroll)!)).toBe(true);
  });

  it('colours cells: own cell grey, the winner’s green, in play red, the rest plain', async () => {
    await show(roundRobin([4]));
    await asTable();
    const state = (row: number, col: number) => cells()[row * 4 + col].dataset.state;
    expect(state(0, 0)).toBe('self');
    expect(state(0, 1)).toBe('win');
    expect(state(1, 0)).toBe('plain');
    expect(state(0, 2)).toBe('playing');
    expect(state(2, 0)).toBe('playing');
    expect(state(0, 3)).toBe('plain');
  });

  it('writes scores: blank before the start, 進行中 while playing, a:b with the winning side bold green when done', async () => {
    await show(roundRobin([4]));
    await asTable();
    expect(cells()[3].textContent).toBe('');
    expect(cells()[2].textContent).toBe('進行中');
    expect(q('[class*="scoreText"]', cells()[2])!.dataset.state).toBe('playing');
    const done = q('[class*="scoreText"]', cells()[1])!;
    expect(done.textContent).toBe('13:5');
    expect(q('[data-side="a"]', done)!.dataset.result).toBe('win');
    expect(q('[data-side="b"]', done)!.dataset.result).toBeUndefined();
    const lost = q('[class*="scoreText"]', cells()[4])!;
    expect(lost.textContent).toBe('5:13');
    expect(q('[data-side="b"]', lost)!.dataset.result).toBe('loss');
    expect(q('[data-side="a"]', lost)!.dataset.result).toBeUndefined();
  });

  it('renders each full team name once so it can truncate to the column width', async () => {
    await show(roundRobin([4], ['甲隊', '乙隊', '很長的隊名真的', '丁隊']));
    await asTable();
    const name = all('[role="rowheader"]')[2];
    expect(q('[class*="teamName"]', name)!.textContent).toBe('很長的隊名真的');
    expect(name.textContent).not.toContain('…');
    expect(byLabel('隊伍 很長的隊名真的', name)).not.toBeNull();
  });

  it('marks a followed team in the name column and the seeds', async () => {
    const s = roundRobin([4]);
    follow(s, uuid(2));
    await show(s);
    await asTable();
    expect(seat(1).hasAttribute('data-followed')).toBe(true);
    expect(seat(0).hasAttribute('data-followed')).toBe(false);
    expect(all('[class*="seed"][data-marked]')).toHaveLength(2);
  });

  it('opens the match panel from a cell and the team panel from a name', async () => {
    await show(roundRobin([4]));
    await asTable();
    await press(byLabel('甲隊 對 乙隊：13 : 5'));
    expect(sheet()!.getAttribute('aria-label')).toMatch(/場地 2/);
    await pressText('完成', sheet()!);
    await press(byLabel('隊伍 甲隊'));
    expect(sheet()!.getAttribute('aria-label')).toBe('1. 甲隊');
    // 沒有這場比賽的格子不是按鈕。
    const s = roundRobin([4]);
    s.matches = s.matches.filter((m) => m.id !== 'rr-1-0-3');
    await h.rerender(board(s));
    expect(byLabel('甲隊 對 丁隊：')).toBeNull();
  });
});

describe('flow 9: the full screen', () => {
  it('opens a table with a fixed header and name column, titled with the group, and closes with 關閉', async () => {
    await show(twoGroups());
    await asTable();
    const trigger = all('button', q('[data-rr-card]')!).find((el) => el.textContent === '全螢幕')!;
    trigger.focus();
    await press(trigger);
    const dialog = full()!;
    expect(dialog.getAttribute('aria-label')).toBe('A 組');
    expect(q('h2', dialog)!.textContent).toBe('A 組');
    expect(q('[role="table"][data-full]', dialog)).not.toBeNull();
    expect(dialog.querySelector('[class*="grabber"]')).not.toBeNull();
    await pressText('關閉', dialog);
    expect(full()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes with Esc and gives the focus back', async () => {
    await show(roundRobin([4]));
    const trigger = all('button').find((el) => el.textContent === '全螢幕')!;
    trigger.focus();
    await press(trigger);
    expect(q('svg[viewBox="-30 0 420 420"]', full()!)).not.toBeNull();
    expect(q('h2', full()!)!.textContent).toBe('預賽');
    await dispatch(full()!, new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(full()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('opens its panels on top, and Esc closes the panel before the full screen', async () => {
    await show(roundRobin([4]));
    await asTable();
    await press(all('button').find((el) => el.textContent === '全螢幕') ?? null);
    await press(q('[aria-label="隊伍 甲隊"]', full()!));
    expect(full()!.contains(sheet())).toBe(true);
    await dispatch(sheet()!, new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(sheet()).toBeNull();
    expect(full()).not.toBeNull();
    await dispatch(full()!, new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(full()).toBeNull();
  });

  it('puts the panel back outside the full screen once it is closed', async () => {
    await show(roundRobin([4]));
    await asTable();
    await press(byLabel('隊伍 乙隊'));
    expect(sheet()).not.toBeNull();
    expect(full()).toBeNull();
  });
});

describe('coordinate hits on a four-team diagram', () => {
  it.each(['pending', 'partial', ...Object.keys(labelTaps)])('opens the expected match number and teams in %s', async (state) => {
    const snapshot = roundRobin([4]);
    const matches = snapshot.matches.filter(({ stageId }) => stageId === 'stage-rr');
    const newTaps = labelTaps[state as keyof typeof labelTaps];
    const [kind] = state.split('-');
    const diagonal = newTaps?.[0].pair.map((index: number) => snapshot.teams[index].id);
    for (const match of matches) {
      if (diagonal && diagonal.includes(match.teamAId ?? '') && diagonal.includes(match.teamBId ?? '')) {
        Object.assign(match, kind === 'live' ? { status: 'playing', scoreA: null, scoreB: null } : { status: 'done', scoreA: 8, scoreB: 8 });
      } else if (state === 'partial' && [2, 3].includes(match.matchNo ?? 0)) {
        Object.assign(match, { status: 'done', scoreA: 13, scoreB: 5 });
      } else {
        Object.assign(match, { status: 'pending', scoreA: null, scoreB: null });
      }
    }
    await show(snapshot);
    const svg = edge('0-1').querySelector('line')!.closest('svg')!;
    // 模擬 390 寬畫面上的 SVG 等比縮放與偏移。兩個交點取樣均由後畫的 2–4 連線收到事件。
    const scale = 0.8;
    const left = 45;
    const top = 80;
    Object.defineProperty(svg, 'getScreenCTM', {
      value: () => ({ inverse: () => ({ a: 1 / scale, b: 0, c: 0, d: 1 / scale, e: -left / scale, f: -top / scale }) }),
    });
    for (const { x, y, pair: [a, b] } of newTaps ?? taps) {
      // 元件測試沒有 SVG 原生命中。模擬交點事件由另一條線先收到。
      const index = newTaps && Math.abs(x - 180) <= 6 ? a === 0 ? '1-3' : '0-2'
        : !newTaps && x === 185 ? '1-3' : `${a}-${b}`;
      const target = edge(index).querySelector('line')!;
      await dispatch(target, new MouseEvent('click', {
        bubbles: true, detail: 1, clientX: left + x * scale, clientY: top + y * scale,
      }));
      const dialog = sheet()!;
      const match = matches.find(({ teamAId, teamBId }) =>
        teamAId === snapshot.teams[a].id && teamBId === snapshot.teams[b].id)!;
      expect(dialog.getAttribute('aria-label')?.split(' · ')[0]).toBe('#' + match.matchNo);
      expect(all('[data-match-detail] > div [class*="detailName"]', dialog).map(name => name.textContent)).toEqual([
        `${a + 1}. ${snapshot.teams[a].name}`, `${b + 1}. ${snapshot.teams[b].name}`,
      ]);
      await dispatch(dialog, new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    }
  });
});

describe('flow 10: the panels', () => {
  it('shows the match number, court and time above the context, teams and scores', async () => {
    await show(roundRobin([4]));
    await press(edge('0-1'));
    const dialog = sheet()!;
    // 第 1 場：場地 2、台北 09:00。
    expect(dialog.getAttribute('aria-label')).toBe('#1 · 場地 2 · 09:00');
    expect(q('[class*="panelMeta"]', dialog)?.textContent).toBe('預賽');
    const rows = all('[data-match-detail] > div', dialog);
    expect(rows.map((row) => row.textContent)).toEqual(['1. 甲隊13', '2. 乙隊5']);
    expect(rows[0].hasAttribute('data-loser')).toBe(false);
    expect(rows[1].hasAttribute('data-loser')).toBe(true);
    expect(q('[class*="badge"]', dialog)).toBeNull();
  });

  it('match panel in play: no time, a 進行中 badge beside the title, and 開始 in the context line', async () => {
    await show(roundRobin([4]));
    await press(edge('0-2'));
    const dialog = sheet()!;
    expect(dialog.getAttribute('aria-label')).toBe('#2 · 中央球場');
    expect(q('[class*="badge"]', q('h2', dialog)!.parentElement!)!.textContent).toBe('進行中');
    expect(dialog.textContent).toContain('09:00 開始');
    expect(all('[data-match-detail] > div', dialog).map((row) => row.textContent)).toEqual(['1. 甲隊–', '3. 丙隊–']);
  });

  it('match panel before the start says 未開始, with groups naming the group', async () => {
    await show(twoGroups());
    await press(q('[data-rr-card="stage-rr:1"] [data-edge="0-3"]'));
    const dialog = sheet()!;
    expect(dialog.getAttribute('aria-label')).toBe('#3 · 場地 2 · 09:00');
    expect(dialog.textContent).toContain('A 組 · 未開始');
    expect(all('[data-match-detail] > div', dialog).map((row) => row.textContent)).toEqual(['1. 甲隊–', '4. 丁隊–']);
  });

  it('match panel marks a followed team', async () => {
    const s = roundRobin([4]);
    follow(s, uuid(1));
    await show(s);
    await press(edge('0-1'));
    const first = all('[data-match-detail] > div', sheet()!)[0];
    expect(first.hasAttribute('data-followed')).toBe(true);
    expect(first.textContent).toContain('追蹤');
  });

  it('team panel: staff, the follow button, and a seat number inside the group', async () => {
    const s = twoGroups();
    s.teams[4].staff = { leader: '測試領隊', manager: null, coach: null, members: ['隊員甲'] };
    await show(s);
    await chooseGroup(1);
    await press(q('[data-rr-card="stage-rr:2"] [data-vertex]'));
    const dialog = sheet()!;
    expect(dialog.getAttribute('aria-label')).toBe('1. 甲隊');
    expect(dialog.textContent).toContain('測試領隊');
    expect(byLabel('追蹤 甲隊', dialog)).not.toBeNull();
  });

  it('following from the team panel writes the store the other tabs read', async () => {
    const s = roundRobin([4]);
    await show(s);
    await press(vertex(0));
    expect(byLabel('追蹤 甲隊')!.getAttribute('aria-pressed')).toBe('false');
    await press(byLabel('追蹤 甲隊'));
    expect(storedTeamIds()).toEqual([uuid(1)]);
    expect(byLabel('取消追蹤 甲隊')!.textContent).toBe('已追蹤');
    await pressText('完成', sheet()!);
    expect(vertex(0).hasAttribute('data-followed')).toBe(true);
    expect(localStorage.getItem(FOLLOWS_STORAGE_KEY)).toContain(uuid(1));
    // 同一個瀏覽器儲存：資訊分頁的名單也看得到。
    window.history.replaceState(null, '', `/p/${CODE}?view=info&info=roster`);
    await h.rerender(board(s, { view: 'info' }));
    expect(all('[data-roster-row]').map((row) => row.hasAttribute('data-followed'))).toEqual([true, false, false, false]);
    // 回到賽程圖，取消追蹤。
    await h.rerender(board(s, { view: 'bracket' }));
    await press(vertex(0));
    await press(byLabel('取消追蹤 甲隊'));
    expect(storedTeamIds()).toEqual([]);
  });

  it('rank panel: group title, the official standings with 勝／敗／得失分, followed row tinted, and a link to the standings tab', async () => {
    const s = twoGroups();
    follow(s, uuid(2));
    await show(s);
    await press(all('button', q('[data-rr-card="stage-rr:1"]')!).find((el) => el.textContent === '排名') ?? null);
    const dialog = sheet()!;
    expect(dialog.getAttribute('aria-label')).toBe('A 組排名');
    expect(all('[data-rank-row]', dialog)).toHaveLength(4);
    expect(dialog.textContent).toContain('勝敗分差得分商率');
    const rows = all('[data-rank-row]', dialog);
    expect(rows[0].textContent).toBe(`11. 甲隊20+10${s.results.standings[0].rows[0].pointsFor}${s.results.standings[0].rows[0].pointsRatio?.toFixed(2) ?? '—'}`);
    expect(rows[1].hasAttribute('data-followed')).toBe(true);
    expect(rows[0].hasAttribute('data-followed')).toBe(false);
    const link = all('a', dialog).find((el) => el.textContent === '前往排名分頁')!;
    expect(link.getAttribute('href')).toBe(`${HREFS.standings}&d=1&rankStage=1&rankGroup=1`);
  });

  it('opens the division, stage and group named by the rank panel link', async () => {
    const s = twoGroups();
    const division = { ...s.schedule.divisions[0], id: 'div-2', divisionOrder: 2, name: 'U13' };
    const stage = { ...s.stages[0], divisionId: division.id, stageOrder: 2, name: '複賽' };
    s.schedule.divisions.push(division);
    s.stages = [{ ...stage, id: 'u13-qualifying', stageOrder: 1, name: '預賽' }, stage];
    s.teams = s.teams.map((team) => ({ ...team, divisionId: division.id }));
    // The URL target must win even when a followed team is in A.
    follow(s, uuid(1));
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&d=2&stage=stage-rr`);
    await show(s, { divisionId: division.id });
    await chooseGroup(1);
    await press(byLabel('關閉篩選', bracket()));
    await pressText('排名', q('[data-rr-card="stage-rr:2"]')!);
    const link = sheet()!.querySelector('a')!;
    expect(link.getAttribute('href')).toBe(`${HREFS.standings}&d=2&rankStage=2&rankGroup=2`);
    const params = new URL(link.href).searchParams;
    const standings = (rankQuery: { rankStage: unknown; rankGroup: unknown }) =>
      <PhoneTabBody view="standings" snapshot={s} hrefs={HREFS} divisionId={division.id} standingsQuery={rankQuery} />;
    await h.rerender(standings({ rankStage: params.get('rankStage'), rankGroup: params.get('rankGroup') }));
    const selectedCard = () => q('[data-active] [data-rank-card="div-2"]')!;
    expect(selectedCard()).not.toBeNull();
    expect(byLabel('選擇排名', selectedCard())?.textContent).toBe('複賽・B 組');
    await h.rerender(standings({ rankStage: '2', rankGroup: '999' }));
    expect(byLabel('選擇排名', selectedCard())?.textContent).toBe('複賽・A 組');
  });

  it.each([false, true])('ratio rank panel appends formatted ratios and null placeholders (draws: %s)', async (draws) => {
    const s = roundRobin([4]);
    const table = s.results.standings[0];
    table.tiebreakers = ['積分（勝場數）', WHOLE_TABLE_RATIO_STEP, '加賽'];
    table.rows[0].pointsRatio = 1.23456;
    table.rows[1].pointsRatio = null;
    if (draws) table.rows.forEach((row) => { row.points = 3; row.drawn = 0; });
    await show(s);
    await pressText('排名');
    const dialog = sheet()!;
    expect(all('[data-head] > span', dialog).map((cell) => cell.textContent)).toEqual(
      draws ? ['', '隊伍', '賽', '積分', '勝', '和', '敗', '分差', '得分', '商率'] : ['', '隊伍', '勝', '敗', '分差', '得分', '商率'],
    );
    const rows = all('[data-rank-row]', dialog);
    expect(rows[0].lastElementChild!.textContent).toBe('1.23');
    expect(rows[1].lastElementChild!.textContent).toBe('—');
    expect(rows[0].lastElementChild!.previousElementSibling!.previousElementSibling!.textContent).toBe('+10');
  });

  it.each([{ tiebreakers: ['勝場數'] }, { tiebreakers: ['相關隊伍得失分商率（得分÷失分）'] }, { tiebreakers: [] }])('other ranking rules keep the original rank panel: $tiebreakers', async ({ tiebreakers }) => {
    const s = roundRobin([4]);
    s.results.standings[0].tiebreakers = tiebreakers;
    await show(s);
    await pressText('排名');
    const dialog = sheet()!;
    expect(all('[data-head] > span', dialog).map((cell) => cell.textContent)).toEqual(['', '隊伍', '勝', '敗', '分差', '得分', '商率']);
    expect(all('[data-rank-row]', dialog)[0].textContent).toBe(`11. 甲隊20+10${s.results.standings[0].rows[0].pointsFor}${s.results.standings[0].rows[0].pointsRatio?.toFixed(2) ?? '—'}`);
    expect(q('[data-ratio]', dialog)).toBeNull();
    expect(all('[data-rank-scroll]', dialog)).toHaveLength(1);
  });

  it('rank panel for a single group is just 排名', async () => {
    await show(roundRobin([4]));
    await press(all('button').find((el) => el.textContent === '排名') ?? null);
    expect(sheet()!.getAttribute('aria-label')).toBe('排名');
  });

  it('returns the focus to what opened a panel', async () => {
    await show(roundRobin([4]));
    await asTable();
    const name = byLabel('隊伍 乙隊')!;
    name.focus();
    await press(name);
    await pressText('完成', sheet()!);
    expect(document.activeElement).toBe(name);
  });
});

it('uses E/F for the second grouped stage and keeps A/B for the first, matching schedule filters', async () => {
  const s = roundRobin([4, 4]);
  const stage = s.stages.find(stage => stage.id === 'stage-rr')!;
  s.stages = [stage, { ...stage, id: 'second', name: '第二分組', stageOrder: 2 }];
  s.matches = s.matches.filter(m => m.stageId === stage.id);
  s.matches.push(...s.matches.map(m => ({ ...m, id: `second-${m.id}`, stageId: 'second' })));
  s.results.standings.push(...s.results.standings.filter(t => t.stageId === stage.id).map(t => ({ ...t, stageId: 'second', groupLabel: t.groupNo === 1 ? 'E' : 'F' })));
  await show(s);
  expect(await chipTexts()).toEqual(scheduleGroups(s, stage.id).map(g => g.label.replace(' 組', '')));
  await openGroups();
  await pressText('第二分組', byLabel('階段', bracket())!);
  await press(byLabel('關閉篩選', bracket()));
  expect(await chipTexts()).toEqual(['E', 'F']);
  expect(scheduleGroups(s, 'second').map(g => g.label)).toEqual(['E 組', 'F 組']);
});
