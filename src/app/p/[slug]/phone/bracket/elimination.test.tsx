// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicTournamentV1 } from '@contract/v1';
import { buildCharts, defaultBracketSelection } from '@participant/model/bracket';
import { scheduleGroups } from '@participant/model/schedule-filter';
import { defaultRound } from './rounds';
import { buildLookup } from '@participant/model/view';
import { clone, elimination, swissFixture } from '@participant/__fixtures__/snapshots';
import { all, board, bracket, byLabel, CODE, follow, harness, press, pressText, q, sheet, uuid, withUuidTeams } from './test-utils';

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

/** 只留下淘汰賽階段（取代樣本的「預賽」），預設階段就是它。 */
function onlyKo(snapshot: PublicTournamentV1): PublicTournamentV1 {
  const s = withUuidTeams(snapshot);

  s.stages = s.stages.filter((stage) => stage.id !== 'stage-rr');
  s.matches = s.matches.filter((match) => match.stageId !== 'stage-rr');
  s.results.standings = s.results.standings.filter((table) => table.stageId !== 'stage-rr');

  return s;
}
const eight = (withBracket = true) => onlyKo(elimination('single_elim', [
  { count: 4, label: '8 強' },
  { count: 2, label: '4 強' },
  { count: 1, label: '決賽' },
], withBracket));
const card = (id: string) => q(`[data-bracket-match="${id}"]`)!;
/** 版面尺寸（React 補單位），比較時只看數字。 */
const geometry = (id: string) => {
  const { width, height, left, top } = card(id).style;

  return { width: Number.parseFloat(width), height: Number.parseFloat(height), left: Number.parseFloat(left), top: Number.parseFloat(top) };
};
const tree = () => q('[data-bracket-tree]')!;
const viewport = (width: number) => vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
const dispatch = (el: Element, event: Event) => act(async () => { el.dispatchEvent(event); });
const lineNames = (el: Element) => all('[class*="lineName"]', el).map((n) => n.textContent);

describe('flow 11: the elimination tree', () => {
  it('draws one small card per match, without round or region chips, and the round names above', async () => {
    await show(eight());
    expect(all('[data-bracket-match]')).toHaveLength(7);
    expect(all('[class*="roundHead"]').map((el) => el.textContent)).toEqual(['8 強', '4 強', '冠軍賽', '名次']);
    expect(byLabel('輪次', bracket())).not.toBeNull();
    expect(byLabel('區域', bracket())).toBeNull();
    expect(byLabel('分組', bracket())).toBeNull();
    expect(q('[class*="smallMeta"]', card('ko-1'))!.textContent).toBe(`#${101} · 中央球場 · 09:00`);
    expect(card('ko-1').textContent).not.toMatch(/場次/);
  });

  it('sizes the cards 140×72 with 20 between columns and 26 for the heads, and rows 18 apart', async () => {
    await show(eight());
    expect(geometry('ko-1').width).toBe(140);
    expect(geometry('ko-1').height).toBe(72);
    expect(geometry('ko-1').left).toBe(16);
    expect(geometry('ko-5').left).toBe(176);
    expect(geometry('ko-7').left).toBe(336);
    // 表頭 26；四場平均分在 4×(72＋18) 的高度裡，每場置中。
    expect(geometry('ko-1').top).toBe(35);
    expect(geometry('ko-2').top).toBe(125);
    expect(Number.parseFloat(q('[class*="treeCanvas"]')!.style.height)).toBe(26 + 4 * 90);
  });

  it('joins the rounds with elbow lines in the strong border colour', async () => {
    await show(eight());
    const paths = all('svg[class*="treeLines"] path');
    expect(paths).toHaveLength(7);
    expect(paths[0].getAttribute('d')).toBe('M 156 71 H 166 V 116 H 176');
    expect(paths[0].getAttribute('stroke')).toBe('var(--border-strong)');
    expect(paths[0].getAttribute('stroke-width')).toBe('1.5');
    expect(paths[0].getAttribute('fill')).toBe('none');
  });

  it('falls back to rounds without lines for an older server', async () => {
    await show(eight(false));
    expect(all('svg[class*="treeLines"] path')).toHaveLength(0);
    expect(q('svg[class*="treeLines"]')).toBeNull();
    expect(all('[class*="roundHead"]').map((el) => el.textContent)).toContain('4 強');
  });

  it('shows the court and time on the card and the full details in a panel', async () => {
    await show(eight());
    await press(card('ko-1'));
    const dialog = sheet()!;
    expect(dialog.getAttribute('aria-label')).toBe('中央球場 · 09:00');
    expect(dialog.textContent).toContain('場次 101 · 決賽 · 8 強');
    await pressText('完成', dialog);
    expect(sheet()).toBeNull();
  });

  it('uses the same named court for the bracket, schedule row and team record', async () => {
    const snapshot = eight();
    snapshot.matches = snapshot.matches.filter((match) => match.id === 'ko-1');
    Object.assign(snapshot.matches[0], { teamAId: uuid(1), teamBId: uuid(2) });
    await show(snapshot);
    expect(q('[class*="smallMeta"]', card('ko-1'))?.textContent).toContain('中央球場');
    await press(card('ko-1'));
    expect(sheet()?.getAttribute('aria-label')).toBe('中央球場 · 09:00');
    await h.unmount();

    await show(snapshot, { view: 'schedule' });
    expect(document.body.textContent).toContain('中央球場');
    await press(byLabel('查看 甲隊 隊伍資料'));
    expect(q('[data-team-record="upcoming"]', sheet()!)?.textContent).toContain('中央球場');
  });

  it('says where the winner goes next, and nothing for the final', async () => {
    await show(eight());
    await press(card('ko-3'));
    expect(q('[data-bracket-advance]', sheet()!)!.textContent).toMatch(/^勝隊 → 4 強 /);
    await pressText('完成', sheet()!);
    await press(card('ko-7'));
    expect(q('[data-bracket-advance]', sheet()!)).toBeNull();
  });

  it('draws a finished match with winner and loser styles, and hides the live score on the small card', async () => {
    const s = eight();
    const game = s.matches.find((m) => m.id === 'ko-1')!;

    Object.assign(game, { teamAId: uuid(1), teamBId: uuid(2), scoreA: 13, scoreB: 4, status: 'playing' });
    follow(s, uuid(1));
    await show(s);
    let small = card('ko-1');
    expect(all('[class*="lineScore"]', small)).toHaveLength(0);
    expect(small.hasAttribute('data-followed')).toBe(true);
    expect(small.hasAttribute('data-playing')).toBe(true);
    game.status = 'done';
    await h.rerender(board({ ...s, matches: [...s.matches] }));
    small = card('ko-1');
    const [scoreA, scoreB] = all('[class*="lineScore"]', small);
    expect([scoreA.textContent, scoreA.dataset.state]).toEqual(['13', 'winner']);
    expect([scoreB.textContent, scoreB.dataset.state]).toEqual(['4', 'loser']);
    const [nameA, nameB] = all('[class*="lineName"]', small);
    expect([nameA.textContent, nameA.dataset.state]).toEqual(['甲隊', 'winner']);
    expect([nameB.textContent, nameB.dataset.state]).toEqual(['乙隊', 'loser']);
    await press(small);
    const detail = q('[data-bracket-detail]', sheet()!)!;
    expect(sheet()!.textContent).toContain('追蹤');
    expect(detail.textContent).toContain('1. 甲隊');
    expect(detail.textContent).toContain('13');
    expect(q('[data-bracket-advance]', sheet()!)!.textContent).toBe('勝隊 → 4 強 中央球場 09:00');
  });

  it('shows a team that is not decided yet by where it comes from', async () => {
    await show(eight());
    expect(lineNames(card('ko-1'))).toEqual(['待定', '待定']);
    expect(all('[class*="lineName"]', card('ko-1')).every((el) => el.dataset.state === 'tbd')).toBe(true);
  });

  it('uses the bye label and only the advancing team on the small card', async () => {
    const snapshot = eight();
    Object.assign(snapshot.matches.find((m) => m.id === 'ko-1')!, {
      bye: true, matchNo: null, courtNo: null, scheduledAt: null, teamBId: uuid(2),
    });
    await show(snapshot);
    expect(q('[class*="smallMeta"]', card('ko-1'))!.textContent).toBe('輪空');
    expect(lineNames(card('ko-1'))).toEqual(['乙隊', '-']);
    expect(card('ko-1').getAttribute('aria-label')).toBe('決賽 · 8 強 · 輪空：乙隊');
  });
});

describe('flow 11: scrolling and round dots', () => {
  it.each([[1023, 140], [1024, 180]])('uses the card width for a %ipx screen', async (width, expected) => {
    viewport(width - 16);
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === `(min-width: ${1024}px)` && width >= 1024,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
    await show(eight());
    expect(geometry('ko-1')).toMatchObject({ width: expected, height: 72 });
    expect(geometry('ko-5').left - geometry('ko-1').left).toBe(expected + 20);
  });

  it.each([[5, 1232, false], [6, 1412, true]])('keeps wide cards fixed when %i rounds and the podium use %ipx of canvas', async (rounds, canvasWidth, scrolls) => {
    viewport(1232);
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const snapshot = onlyKo(elimination('single_elim', Array.from({ length: rounds }, (_, index) => ({
      count: 2 ** (rounds - index - 1), label: `第 ${index + 1} 輪`,
    }))));
    await show(snapshot);
    expect(geometry('ko-1').width).toBe(180);
    expect(Number.parseFloat(q('[class*="treeCanvas"]')!.style.width)).toBe(canvasWidth);
    expect(tree().hasAttribute('data-snap')).toBe(scrolls);
  });

  it('scrolls to the followed match when it is entered, and shows which round it is on', async () => {
    const s = eight();

    s.matches.find((m) => m.id === 'ko-7')!.teamAId = uuid(1);
    follow(s, uuid(1));
    await show(s);
    expect(tree().scrollLeft).toBe(288);
    expect(tree().scrollTop).toBe(144);
    expect(byLabel('冠軍賽', byLabel('輪次')!)?.getAttribute('aria-current')).toBe('step');
    expect(all('[data-page-dot]', byLabel('輪次')!)).toHaveLength(4);
  });

  it('starts at the first round without a followed team, snapping by round', async () => {
    await show(eight());
    expect(tree().scrollLeft).toBe(0);
    expect(tree().hasAttribute('data-snap')).toBe(true);
    expect(all('[class*="snapPoint"]').map((el) => Number.parseFloat(el.style.left))).toEqual([0, 160, 320, 480]);
    expect(byLabel('8 強', byLabel('輪次')!)?.getAttribute('aria-current')).toBe('step');
  });

  it('moves the round dot as the tree is scrolled', async () => {
    await show(eight());
    tree().scrollLeft = 170;
    await dispatch(tree(), new Event('scroll'));
    expect(byLabel('4 強', byLabel('輪次')!)?.getAttribute('aria-current')).toBe('step');
    expect(all('[data-page-dot]', byLabel('輪次')!).map((el) => el.getAttribute('aria-current'))).toEqual([null, 'step', null, null]);
  });

  it('keeps full cards and snapping when the added podium column no longer fits', async () => {
    viewport(390);
    await show(eight());
    expect(geometry('ko-1').width).toBe(140);
    expect(tree().hasAttribute('data-snap')).toBe(true);
    expect(all('[class*="snapPoint"]')).toHaveLength(3);
    expect(byLabel('輪次')).not.toBeNull();
  });

  it('keeps the full card width and scrolls sideways when the rounds would be too narrow', async () => {
    viewport(300);
    await show(eight());
    expect(geometry('ko-1').width).toBe(140);
    expect(tree().hasAttribute('data-snap')).toBe(true);
    expect(byLabel('輪次')).not.toBeNull();
  });

  it('shows passive round and podium dots for the narrow single-round tree', async () => {
    await show(onlyKo(elimination('single_elim', [{ count: 1, label: '決賽' }])));
    expect(all('[data-page-dot]')).toHaveLength(2);
    expect(all('[data-chart-page-dots] button')).toHaveLength(0);
  });
});

describe('flow 11: groups and regions of a double elimination', () => {
  const groups = () => onlyKo(elimination('group_double_elim', [
    { group: 1, count: 1, label: '勝部第 1 輪' },
    { group: 1, region: 'losers', count: 1, label: '敗部第 1 輪' },
    { group: 2, count: 1, label: '勝部第 1 輪' },
    { group: 2, region: 'losers', count: 1, label: '敗部第 1 輪' },
  ]));
  const groupChips = () => all('button', byLabel('組', bracket())!);
  const openGroups = async () => { await press(byLabel('選擇賽程圖', bracket())); };
  const regionChips = () => all('button', byLabel('區域', bracket())!);

  it.each([false, true])('uses shared match letters or standings for grouped elimination controls (standings=%s)', async (standings) => {
    const s = groups();
    s.matches = s.matches.map(m => ({ ...m, label: `${m.groupNo === 1 ? 'A' : 'B'} 組 ${m.label}` }));
    if (standings) s.results.standings = [1, 2].map(groupNo => ({ ...clone().results.standings[0], stageId: 'stage-ko', groupNo, groupLabel: groupNo === 1 ? 'E' : 'F' }));
    await show(s);
    const heading = () => q('[data-elimination] h2')?.textContent;
    expect(heading()).toBe(standings ? 'E 組' : 'A 組');
    await openGroups();
    expect(groupChips().map(el => el.textContent)).toEqual(scheduleGroups(s, 'stage-ko').map(g => g.label));
    expect(groupChips().map(el => el.textContent)).toEqual(standings ? ['E 組', 'F 組'] : ['A 組', 'B 組']);
    await press(groupChips()[1]);
    expect(heading()).toBe(standings ? 'F 組' : 'B 組');
  });

  it('shows numbered fallback chips and switches with one tap, keeping the region', async () => {
    await show(groups());
    await openGroups();
    expect(groupChips().map((el) => [el.textContent, el.getAttribute('aria-pressed')])).toEqual([['第 1 組', 'true'], ['第 2 組', 'false']]);
    await press(byLabel('關閉篩選', bracket()));
    expect(regionChips().map((el) => el.textContent)).toEqual(['勝部', '敗部']);
    expect(card('ko-1')).not.toBeNull();
    await press(regionChips()[1]);
    expect(card('ko-2')).not.toBeNull();
    expect(q('[data-bracket-match="ko-1"]')).toBeNull();
    await openGroups();
    await press(groupChips()[1]);
    expect(byLabel('選擇賽程圖', bracket())!.textContent).toContain('第 2 組');
    expect(card('ko-4')).not.toBeNull();
    expect(q('[data-bracket-match="ko-2"]')).toBeNull();
  });

  it('marks only the group with a followed team', async () => {
    const s = groups();

    s.matches.find((m) => m.id === 'ko-3')!.teamAId = uuid(1);
    follow(s, uuid(1));
    await show(s);
    await openGroups();
    expect(all('[data-testid^="capsule-dot-group-"]')).toHaveLength(1);
    expect(q('[data-testid="capsule-dot-group-2"]')).not.toBeNull();
    // 追蹤的場次所在的組一開始就選中。
    expect(groupChips()[1].getAttribute('aria-pressed')).toBe('true');
  });

  it('switches one tree at a time using the regions, with a single group', async () => {
    await show(onlyKo(elimination('group_double_elim', [
      { group: 1, count: 1, label: '勝部第 1 輪' },
      { group: 1, region: 'losers', count: 1, label: '敗部第 1 輪' },
      { group: 2, count: 1, label: '勝部第 1 輪' },
    ])));
    expect(q('[data-bracket-match="ko-1"]')).not.toBeNull();
    expect(q('[data-bracket-match="ko-2"]')).toBeNull();
    await press(regionChips()[1]);
    expect(q('[data-bracket-match="ko-2"]')).not.toBeNull();
    expect(byLabel('選擇分組')).toBeNull();
  });

  it('leaves the stage to the top selector when there are several elimination stages', async () => {
    const s = onlyKo(elimination('group_double_elim', [{ group: 1, count: 1, label: '決賽' }]));
    const original = s.stages.find((stage) => stage.id === 'stage-ko')!;

    s.stages.push({ ...original, id: 'extra', name: '加賽', stageOrder: 3 });
    s.matches.push({ ...s.matches.find((m) => m.id === 'ko-1')!, id: 'extra-match', stageId: 'extra' });
    await show(s);
    expect(byLabel('選擇分組')).toBeNull();
    await press(byLabel('選擇賽程圖', bracket()));
    await pressText('加賽', byLabel('階段', bracket())!);
    expect(q('[data-bracket-match="extra-match"]')).not.toBeNull();
    expect(q('[data-bracket-match="ko-1"]')).toBeNull();
    expect(window.location.search).toContain('stage=extra');
  });

  it('agrees with the model about the first group shown', () => {
    const s = groups();
    const charts = buildCharts(s, buildLookup(s)).filter((c) => c.kind === 'elimination');

    expect(defaultBracketSelection(charts, new Set()).sectionKey).toBe(charts[0].sections[0].key);
  });
});

describe('flow 12: Swiss rounds', () => {
  const chips = () => all('[data-page-dot]', byLabel('輪次', bracket())!);
  const selected = () => chips().find((el) => el.getAttribute('aria-current') === 'step')?.getAttribute('aria-label');
  const shown = () => all('[data-swiss-match], [data-match-card]', q('[data-swiss-round][data-active]')!).map((el) => el.dataset.swissMatch ?? el.dataset.matchCard);

  it('lists passive round dots with the last one open when everything is played', async () => {
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-sw1`);
    await show(clone(swissFixture));
    expect(chips().map((el) => el.getAttribute('aria-label'))).toEqual(['第 1 輪', '第 2 輪', '第 3 輪']);
    expect(selected()).toBe('第 3 輪');
    expect(shown()).toEqual(['m-stage-sw1-swiss:r3:m1', 'm-stage-sw1-swiss:r3:m2', 'm-stage-sw1-swiss:r3:m3']);
  });

  it('opens the first round that still has an unplayed match', async () => {
    const s = clone(swissFixture);
    const open = s.matches.find((m) => m.id === 'm-stage-sw1-swiss:r2:m1')!;

    Object.assign(open, { status: 'pending', scoreA: null, scoreB: null });
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-sw1`);
    await show(s);
    expect(selected()).toBe('第 2 輪');
  });

  it('switches rounds by scrolling while dots stay passive', async () => {
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-sw1`);
    await show(clone(swissFixture));
    await act(async () => { const pages = q('[data-swiss-pages]')!; pages.scrollLeft = 0; pages.dispatchEvent(new Event('scroll')); });
    expect(selected()).toBe('第 1 輪');
    expect(shown()).toEqual(['m-stage-sw1-swiss:r1:m1', 'm-stage-sw1-swiss:r1:m2', 'm-stage-sw1-swiss:r1:m3']);
  });

  it('draws compact score rows inside record cards and keeps the existing bye card', async () => {
    const s = clone(swissFixture);

    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-sw1`);
    await show(withUuidTeams(s, 5));
    await act(async () => { const pages = q('[data-swiss-pages]')!; pages.scrollLeft = 0; pages.dispatchEvent(new Event('scroll')); });
    const first = q('[data-swiss-match="m-stage-sw1-swiss:r1:m1"]')!;
    expect(first.textContent).toContain('場地 2');
    expect(first.textContent).toContain('甲隊');
    expect(first.textContent).toContain('13 : 5');
    expect(first.textContent).not.toContain('第 1 輪 第 1 場');
    expect(all('span[class*="_badge_"]', first).map((el) => el.textContent)).toEqual([]);
    expect(q('[data-winner]', first)!.textContent).toBe('甲隊');
    const bye = q('[data-match-card="m-stage-sw1-swiss:r1:m3"]')!;
    expect(all('span[class*="_badge_"]', bye).map((el) => el.textContent)).toEqual(['輪空']);
  });

  it('marks a followed match', async () => {
    const s = withUuidTeams(clone(swissFixture), 5);

    follow(s, uuid(1));
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-sw1`);
    await show(s);
    await act(async () => { const pages = q('[data-swiss-pages]')!; pages.scrollLeft = 0; pages.dispatchEvent(new Event('scroll')); });
    const first = q('[data-swiss-match="m-stage-sw1-swiss:r1:m1"]')!;
    expect(first.hasAttribute('data-followed')).toBe(true);
    expect(first.getAttribute('aria-label')).toContain('追蹤');
    expect(q('[data-swiss-match="m-stage-sw1-swiss:r1:m2"]')!.hasAttribute('data-followed')).toBe(false);
  });

  it('keeps the lone round title and a single dot as in the final App', async () => {
    const s = clone(swissFixture);

    s.matches = s.matches.filter((m) => m.stageId === 'stage-sw1' && m.roundNo === 1);
    s.stages = s.stages.filter((stage) => stage.id === 'stage-sw1');
    await show(s);
    expect(chips()).toHaveLength(1);
    expect(selected()).toBe('第 1 輪');
    expect(q('h2', bracket())!.textContent).toBe('第 1 輪');
    expect(shown()).toHaveLength(3);
  });

  it('defaultRound agrees with the App’s rule', () => {
    const s = clone(swissFixture);
    const chart = buildCharts(s).find((c) => c.kind === 'swiss')!;

    if (chart.kind !== 'swiss') throw new Error('swiss expected');
    expect(defaultRound(chart.rounds)).toBe(2);
    expect(defaultRound([])).toBe(0);
  });
});
