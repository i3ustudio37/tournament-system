// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clone, swissFixture } from '@participant/__fixtures__/snapshots';
import { buildStandings } from '@participant/model/view';
import { glyphs } from '@/ds/icons/glyphs';
import { w8PendingFixture } from '@/lib/board/w8-pending.test-fixture';
import { MODE_KEY, SWISS_MODE_KEY } from './mode-store';
import { all, board, bracket, byLabel, CODE, follow, harness, press, pressText, q, sheet, uuid, withUuidTeams } from './test-utils';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => `/p/${CODE}`,
}));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(h.cleanup);

function fixture() {
  const s = withUuidTeams(clone(swissFixture), 5);
  const base = s.matches.find((m) => m.id === 'm-stage-sw1-swiss:r3:m1')!;
  Object.assign(base, { status: 'playing', scoreA: 6, scoreB: 4 });
  s.matches.push({ ...base, id: 'reserved-4', matchKey: 'swiss:r4:m1', roundNo: 4, label: '第 4 輪 第 1 場',
    reserved: true, status: 'pending', teamAId: null, teamBId: null, scoreA: null, scoreB: null });
  return s;
}
async function show(s = fixture()) {
  window.history.replaceState(null, '', `/p/${CODE}?view=bracket&day=2&stage=stage-sw1`);
  await h.mount(board(s));
}
const active = () => q('[data-swiss-round][data-active]')!;
const dots = () => byLabel('輪次', bracket())!;
const selectRound = (n: number) => act(async () => { const pages = q('[data-swiss-pages]')!; const snap = all('[class*="snap_"]', pages)[n - 1]; pages.scrollLeft = Number.parseFloat(snap?.style.left ?? String((n - 1) * 12)); pages.dispatchEvent(new Event('scroll')); });

describe('mobile Swiss final App layout', () => {
  it('announces the stage and round together with the match number and court without repeating them visually', async () => {
    await show();
    const card = q('[data-swiss-match="m-stage-sw1-swiss:r3:m1"]')!;
    expect(card.getAttribute('aria-label')).toMatch(/^場次 \d+ · 瑞士制第一階段 · 第 3 輪 · 場地 \d+.*：/);
    expect(card.textContent).not.toMatch(/瑞士制第一階段|第 3 輪/);
  });

  it('opens the scheduled W8 first round without a bye until the qualifier fills the seat', async () => {
    const { before, after, swiss } = w8PendingFixture();
    window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=${swiss.id}`);
    await h.mount(board(before));
    expect(active().getAttribute('aria-label')).toBe('第 1 輪');
    expect(all('[data-swiss-match]', active())).toHaveLength(2);
    expect(q('[data-swiss-bye]')).toBeNull();
    await selectRound(2);
    expect(active().getAttribute('aria-label')).toBe('第 2 輪');
    expect(q('[data-swiss-undrawn]', active())?.textContent).toBe('尚未抽籤');
    await h.rerender(board(after));
    expect(active().getAttribute('aria-label')).toBe('第 2 輪');
    await selectRound(1);
    const bye = q('[data-swiss-bye]', active());
    expect(bye?.textContent).toContain('輪空');
    expect(bye?.textContent).toContain('13 : 7');
    expect(bye?.textContent).not.toContain('待定');
    expect(all('[data-swiss-match]:not([data-swiss-bye])', active())).toHaveLength(2);
  });

  it.each([false, true])('keeps full-width phone team lines and the original single wide row (wide=%s)', async (wide) => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: wide && query === '(min-width: 40rem)', addEventListener() {}, removeEventListener() {} }));
    const s = fixture();
    s.schedule.courts.push({ id: 'court-7', courtNo: 7, name: '溪光場' });
    const match = s.matches.find((m) => m.id === 'm-stage-sw1-swiss:r3:m1')!;
    Object.assign(match, { matchNo: 241, courtNo: 7, status: 'done', scoreA: 13, scoreB: 5 });
    s.matches.push({ ...match, id: 'mixed-reserved', matchKey: 'swiss:r3:m9', reserved: true, teamAId: null, teamBId: null, scoreA: null, scoreB: null });
    s.matches.push({ ...match, id: 'live-hint', matchKey: 'swiss:r3:m10', status: 'playing', scoreA: null, scoreB: null, teamAId: null, slotALabel: '「預賽」第 1 名' });
    follow(s, match.teamAId!);
    await show(s);
    const row = q(`[data-swiss-match="${match.id}"]`)!;
    const a = s.teams.find((team) => team.id === match.teamAId)!.name, b = s.teams.find((team) => team.id === match.teamBId)!.name;
    expect(q('[data-swiss-chart]')!.hasAttribute('data-wide')).toBe(wide);
    expect(row.getAttribute('aria-label')).toBe(`場次 241 · 瑞士制第一階段 · 第 3 輪 · 溪光場：${a} 對 ${b}，13 : 5，跨組，追蹤`);
    const reserved = q('[data-swiss-match="mixed-reserved"]')!;
    expect(reserved.textContent).toContain('時段預留，尚未配對');
    expect(reserved.textContent).not.toContain('vs');
    if (wide) {
      expect(all(':scope > div', row)).toHaveLength(0);
      expect(all(':scope > span', row).map((el) => el.textContent)).toEqual(['溪光場', a, 'vs', b, '跨組', '13 : 5']);
    } else {
      const [meta, teams] = all(':scope > div', row);
      expect(all(':scope > div', row)).toHaveLength(2);
      expect(meta.textContent).toBe('場次 241 · 溪光場跨組13 : 5');
      expect(all('span', meta).map((el) => el.textContent)).toEqual(['場次 241 · ', '溪光場', '跨組', '13 : 5']);
      expect(all(':scope > span', teams).map((el) => el.textContent)).toEqual([a, 'vs', b]);
      expect(teams.querySelector('[data-winner]')?.textContent).toBe(a);
      expect(teams.querySelector('[data-loser]')?.textContent).toBe(b);
      expect(reserved.children[1].textContent).toBe('時段預留，尚未配對');
      const live = q('[data-swiss-match="live-hint"]')!;
      expect(live.children[0].querySelector('[data-kind="playing"]')?.textContent).toBe('進行中');
      expect(live.children[1].children[0].textContent).toBe('「預賽」第 1 名');
    }
  });

  it('uses equal phone team columns, truncates only the court in metadata and keeps wide styling scoped', () => {
    const css = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/bracket/swiss.module.css'), 'utf8');
    expect(css).toContain('.chart .stackedMatch { flex-direction: column;');
    expect(css).toContain('grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr)');
    expect(css).toContain('.matchNo { flex: none; white-space: pre; }');
    expect(css).toContain('.stackedMatch .court { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }');
    expect(css).toContain('.matchTeams > .team:first-child { text-align: right; }');
    expect(css).toContain('.matchTeams > .team:last-child { text-align: left; }');
    expect(css).toContain('.matchMeta > [data-kind] { flex: none; padding: 0 calc(var(--space-1) + var(--space-1) / 2); font-size: var(--fs-3xs);');
  });

  it('puts the stage-only capsule beside 圖／表 and keeps URL selection when reopening', async () => {
    await show();
    const controls = q('[data-bracket-controls]')!;
    expect(byLabel('選擇賽程圖', controls)?.textContent).toBe('瑞士制第一階段');
    expect(byLabel('顯示方式', controls)).not.toBeNull();
    expect(controls.textContent).not.toContain('・');
    await press(byLabel('選擇賽程圖', controls));
    expect(byLabel('階段')).not.toBeNull();
    expect(byLabel('組')).toBeNull();
    expect(all('[aria-hidden="true"]', byLabel('階段')!).map((el) => el.textContent)).toEqual(['›']);
    await pressText('瑞士制第二階段', byLabel('階段')!);
    expect(q('[role="dialog"]')).not.toBeNull();
    await press(q('[data-capsule-panel] button[aria-label="完成"]'));
    expect(q('[role="dialog"]')).toBeNull();
    expect(window.location.search).toContain('stage=stage-sw2');
    expect(window.location.search).toContain('day=2');
    await h.unmount();
    await h.mount(board(fixture()));
    expect(byLabel('選擇賽程圖')?.textContent).toBe('瑞士制第二階段');
  });

  it('starts on the ongoing round and renders prior records, exact participant counts, cross-group and follow/live styling', async () => {
    const s = fixture();
    follow(s, uuid(1));
    await show(s);
    expect(active().getAttribute('aria-label')).toBe('第 3 輪');
    expect(byLabel('第 3 輪', dots())?.getAttribute('aria-current')).toBe('step');
    const cards = all('[data-swiss-record]', active());
    expect(cards.map((el) => el.getAttribute('aria-label'))).toEqual(['2 勝 0 敗 · 2 隊', '0 勝 2 敗 · 1 隊']);
    const cross = q('[data-swiss-match="m-stage-sw1-swiss:r3:m1"]', active())!;
    expect(cross.hasAttribute('data-cross-group')).toBe(true);
    expect(cross.textContent).toContain('跨組');
    expect(cross.textContent).toContain('進行中');
    expect(cross.hasAttribute('data-followed')).toBe(true);
    expect(cross.closest('[data-swiss-record]')?.getAttribute('data-swiss-record')).toBe('2:0');
  });

  it('positions the current round, navigates by dots and updates the dot after a horizontal swipe', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(358);
    await show();
    const pages = q('[data-swiss-pages]')!;
    expect(Number.parseFloat(active().style.width)).toBe(322);
    expect(pages.scrollLeft).toBe(644);
    await selectRound(1);
    expect(active().getAttribute('aria-label')).toBe('第 1 輪');
    expect(pages.scrollLeft).toBe(0);
    await act(async () => {
      pages.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      pages.scrollLeft = 334;
      pages.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(active().getAttribute('aria-label')).toBe('第 2 輪');
    expect(byLabel('第 2 輪', dots())?.getAttribute('aria-current')).toBe('step');
  });

  it('shows 尚未抽籤 for an all-reserved round instead of blank pairings', async () => {
    await show();
    await selectRound(4);
    expect(active().textContent).toContain('第 4 輪');
    expect(q('[data-swiss-undrawn]', active())?.textContent).toBe('尚未抽籤');
    expect(all('[data-swiss-match], [data-swiss-record]', active())).toHaveLength(0);
  });

  it('keeps scheduled undrawn matches and their individual times without record groups', async () => {
    const s = fixture();
    const slot = s.matches.find((match) => match.id === 'reserved-4')!;
    Object.assign(slot, { reserved: false, scheduledAt: '2026-08-02T03:20:00Z', exactTime: true });
    s.matches.push({ ...slot, id: 'scheduled-2', matchKey: 'swiss:r4:m2', scheduledAt: '2026-08-02T03:40:00Z' });
    await show(s);
    expect(q('[data-swiss-progress]', active())?.textContent).toBe('進行中 1/2');
    await selectRound(1);
    expect(q('[data-swiss-progress]', active())?.textContent).toBe('已打完 2/2');
    await selectRound(4);
    expect(q('[data-swiss-progress]', active())?.textContent).toBe('尚未抽籤');
    expect(all('[data-swiss-match]', active()).map((row) => row.textContent)).toEqual([
      expect.stringContaining('11:20'), expect.stringContaining('11:40'),
    ]);
    expect(q('[data-swiss-record]', active())).toBeNull();
  });

  it('uses the ranking model’s columns, row order and signed values without a round picker in table mode', async () => {
    const s = fixture();
    const raw = s.results.standings.find((table) => table.stageId === 'stage-sw1')!;
    raw.rows.reverse(); // UI must retain the authoritative sequence rather than sort by rank or record.
    raw.rows[0].pointsDiff = -5;
    follow(s, raw.rows[0].teamId);
    await show(s);
    await pressText('表', byLabel('顯示方式')!);
    const expected = buildStandings(s).find((table) => table.key === 'stage-sw1:all')!;
    const table = byLabel('瑞士制排名')!;
    expect(all('[role="columnheader"]', table).map((cell) => cell.textContent)).toEqual(['名次', '隊伍', '勝', 'BHN', '分差', '得分']);
    expect(all('[data-swiss-standing]', table).map((row) => all('[role="cell"]', row).map((cell) => cell.textContent?.replace('追蹤', ''))))
      .toEqual(expected.rows.map((row) => [String(row.rank), row.team, String(row.won), row.values[0], row.pointsDiff, String(row.pointsFor)]));
    expect(q('[data-swiss-standing]', table)?.hasAttribute('data-followed')).toBe(true);
    expect(byLabel('輪次')).toBeNull();
  });

  it.each([
    ['reference', '待大會確認'],
    ['confirmed', '大會已確認'],
  ] as const)('shows %s confirmation on the Swiss chart table', async (confirmation, label) => {
    const s = fixture();
    const raw = s.results.standings.find((table) => table.stageId === 'stage-sw1')!;
    Object.assign(raw, { outstanding: 0, provisional: false, confirmation });
    await show(s);
    await pressText('表', byLabel('顯示方式')!);
    expect(q('[data-swiss-table] [data-rank-status]')?.textContent).toBe(`已完成 · ${label}`);
  });

  it('keeps the same Swiss V2 default headers in public rankings and the chart table', async () => {
    const s = fixture();
    const raw = s.results.standings[0];
    raw.tiebreakers = ['勝場數', '對手勝場（所有對手的勝場加總）', '對手的對手勝場（每個對手的對手勝場加總）', '得失分差（得分減失分）'];
    raw.rows[0].tiebreakValues = [{ criterion: 'ow', label: '對手勝場', value: 1.5 }];
    const expected = ['名次', '隊伍', '勝', 'BHN', 'fBHN', '分差'];
    const order = '勝場 → BHN → fBHN → 分差';
    await show(s);
    await pressText('表', byLabel('顯示方式')!);
    const chartTable = q('[data-swiss-table]')!;
    expect(all('[role="columnheader"]', chartTable).map((cell) => cell.textContent)).toEqual(expected);
    expect(all('[role="columnheader"][aria-label]', chartTable).map((cell) => cell.getAttribute('aria-label')))
      .toEqual(['對手勝場', '對手的對手勝場', '得失分差']);
    expect(q('[data-rank-order]', chartTable)?.textContent).toBe(order);
    expect(all('[role="cell"]', q('[data-swiss-standing]', chartTable)!).slice(3, 5).map((cell) => cell.textContent)).toEqual(['1.5', '—']);
    expect(q('[data-rank-scroll]', chartTable)).toBeNull();
    const help = byLabel('比序說明', chartTable)!;
    expect(help.previousElementSibling).toBe(q('[data-rank-order]', chartTable));
    expect(help.textContent).toBe('');
    expect(q('svg[aria-hidden="true"][width="20"] path', help)?.getAttribute('d')).toBe(glyphs.help.elements[1].attrs.d);
    await press(help);
    const chartExplanation = q('[role="dialog"]')?.textContent;
    expect(chartExplanation).toContain('BHN｜對手勝場');
    await press(byLabel('關閉比序說明')!);
    expect(q('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(help);

    await h.unmount();
    const standingsSnapshot = { ...s, stages: s.stages.filter((stage) => stage.id === raw.stageId) };
    window.history.replaceState(null, '', `/p/${CODE}?view=standings`);
    await h.mount(board(standingsSnapshot, { view: 'standings' }));
    const ranking = q('[data-rank-card]')!;
    expect(all('[class*="head"] > span', ranking).map((cell) => q('[aria-hidden=true]', cell)?.textContent ?? cell.textContent)).toEqual(expected);
    expect(q('[data-rank-order]', ranking)?.textContent).toBe(order);
    expect(q('[data-rank-scroll]', ranking)).toBeNull();
    await press(byLabel('比序說明', ranking)!);
    expect(q('[role="dialog"]')?.textContent).toBe(chartExplanation);
  });

  it.each([false, true])('renders a single followed B-side bye that opens the team panel (V2=%s)', async (scored) => {
    const s = fixture();
    const bye = s.matches.find((match) => match.id === 'm-stage-sw1-swiss:r1:m3')!;
    bye.teamBId = bye.teamAId;
    bye.teamAId = null;
    if (scored) bye.byeScore = { a: 7, b: 13 };
    follow(s, bye.teamBId!);
    await show(s);
    const row = q('[data-swiss-bye][data-match-card="m-stage-sw1-swiss:r1:m3"]')!;
    expect(row.hasAttribute('data-followed')).toBe(true);
    expect(row.textContent).toContain('輪空');
    expect(row.textContent).not.toMatch(/待定|vs/);
    expect(row.textContent?.includes('13 : 7')).toBe(scored);
    expect(all('button', row)).toHaveLength(1);
    await pressText('戊隊', row);
    expect(sheet()?.textContent).toContain('戊隊');
  });

  it.each(['ongoing', 'provisional', 'final', 'empty'] as const)('uses the stage title and ranking state (%s)', async (state) => {
    const s = fixture();
    const raw = s.results.standings[0];
    delete raw.confirmation;
    raw.outstanding = state === 'ongoing' ? 7 : 0;
    raw.provisional = state === 'provisional';
    if (state === 'empty') raw.rows = [];
    await show(s);
    await pressText('表', byLabel('顯示方式')!);
    const table = q('[data-swiss-table]');
    if (state === 'empty') {
      expect(table).toBeNull();
      expect(bracket().textContent).toContain('排名尚未產生。');
    } else {
      const title = q('h2', table!)!;
      const statusRow = q('[data-rank-status-row]', table!)!;
      expect(title.textContent).toBe('瑞士制第一階段');
      expect(title.parentElement?.textContent).toBe(title.textContent);
      expect(title.parentElement?.nextElementSibling).toBe(statusRow);
      const status = { ongoing: '暫定 · 尚有 7 場未完成', provisional: '暫定', final: '已完成' };
      expect(q('[data-rank-status]', statusRow)?.textContent).toBe(status[state]);
    }
  });

  it('remembers Swiss mode across remounts independently from the round-robin preference and preserves the selected round', async () => {
    localStorage.setItem(MODE_KEY, 'diagram');
    await show();
    await selectRound(2);
    await pressText('表', byLabel('顯示方式')!);
    expect(localStorage.getItem(SWISS_MODE_KEY)).toBe('table');
    expect(localStorage.getItem(MODE_KEY)).toBe('diagram');
    await pressText('圖', byLabel('顯示方式')!);
    expect(active().getAttribute('aria-label')).toBe('第 2 輪');
    await pressText('表', byLabel('顯示方式')!);
    await h.unmount();
    await h.mount(board(fixture()));
    expect(byLabel('瑞士制排名')).not.toBeNull();
    expect(byLabel('輪次')).toBeNull();
    expect(byLabel('顯示方式')?.querySelectorAll('button')[1].getAttribute('aria-pressed')).toBe('true');
  });

  it('starts in diagram mode even when round-robin is remembered as table', async () => {
    localStorage.setItem(MODE_KEY, 'table');
    await show();
    expect(byLabel('瑞士制排名')).toBeNull();
    expect(active().getAttribute('aria-label')).toBe('第 3 輪');
    expect(localStorage.getItem(MODE_KEY)).toBe('table');
  });

  it('keeps each column independently scrollable and its heading pinned after viewport resize', async () => {
    let height = 720;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const top = this.hasAttribute('data-swiss-pages') ? 210 : this.hasAttribute('data-phone-dock') ? height : 0;
      return { top, bottom: top + 100, height: 100, width: 322, left: 0, right: 322, x: 0, y: top, toJSON() {} };
    });
    await show();
    const pages = q('[data-swiss-pages]')!;
    expect(parseFloat(pages.style.getPropertyValue('--swiss-panel-height'))).toBe(510);
    const css = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/bracket/swiss.module.css'), 'utf8');
    expect(css).toContain('height: 100%; overflow-y: auto');
    expect(css).toContain('position: sticky; top: 0');
    height = 600;
    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(parseFloat(pages.style.getPropertyValue('--swiss-panel-height'))).toBe(390);
    expect(pages.style.height).toBe('');
    expect(pages.style.marginBottom).toBe('');
  });
});
