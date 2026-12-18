// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCharts } from '@participant/model/bracket';
import { buildRankDivisions } from '@participant/model/rankView';
import { elimination } from '@participant/__fixtures__/snapshots';
import { mobileTreeChart, treePodium, treeScrollIndex } from './mobile-tree';
import { all, board, byLabel, CODE, follow, harness, q, uuid, withUuidTeams } from './test-utils';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search), usePathname: () => `/p/${CODE}` }));
vi.mock('next/link', async () => { const { createElement } = await import('react'); return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) }; });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(h.cleanup);

function single(done = false) {
  const s = withUuidTeams(elimination('single_elim', [
    { count: 16, label: '第 1 輪' }, { count: 8, label: '16 強' }, { count: 4, label: '8 強' }, { count: 2, label: '4 強' }, { count: 1, label: '決賽' },
    { region: 'placement', count: 1, label: '名次賽' },
  ]));
  s.matches.find((m) => m.id === 'ko-32')!.matchKey = 'pl:p3-4';
  s.matches.find((m) => m.id === 'ko-1')!.bye = true;
  s.results.finalPlacements = [{ stageId: 'stage-ko', scope: 4, complete: done, outstanding: done ? 0 : 2,
    places: done ? [1, 2, 3, 4].map((place) => ({ place, teamId: uuid(place), groupNo: null })) : null }];
  return s;
}
const chartOf = (s: ReturnType<typeof single>) => {
  const chart = buildCharts(s).find((item) => item.key === 'stage-ko')!;
  if (chart.kind !== 'elimination') throw Error('elimination required');
  return chart;
};
async function show(s = single()) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(358);
  window.history.replaceState(null, '', `/p/${CODE}?view=bracket&stage=stage-ko`);
  await h.mount(board(s));
}

describe('mobile elimination tree presentation', () => {
  it('names a 32-slot draw including byes without changing contract headings', () => {
    const source = chartOf(single());
    const original = JSON.stringify(source);
    const result = mobileTreeChart(source, 'ko-32');
    expect(result.chart.sections[0].rounds.map((round) => round.title)).toEqual(['32 強', '16 強', '8 強', '4 強', '冠軍賽']);
    expect(result.bronze?.row.id).toBe('ko-32');
    expect(result.chart.sections).toHaveLength(1);
    expect(JSON.stringify(source)).toBe(original);
    expect(source.sections[0].rounds[0].title).toBe('第 1 輪');
    source.sections[0].rounds[0].matches = source.sections[0].rounds[0].matches.slice(0, 9);
    expect(mobileTreeChart(source).chart.sections[0].rounds[0].title).toBe('32 強');
  });

  it('keeps the names of other placement rounds while moving only the bronze match', () => {
    const source = chartOf(single());
    source.sections[1].rounds[0].matches.push({ ...source.sections[1].rounds[0].matches[0], row: { ...source.sections[1].rounds[0].matches[0].row, id: 'other-place' } });
    source.sections[1].rounds[0].title = '5–8 名';
    const result = mobileTreeChart(source, 'ko-32');
    expect(result.chart.sections[1].rounds[0].title).toBe('5–8 名');
    expect(result.chart.sections[1].rounds[0].matches.map((card) => card.row.id)).toEqual(['other-place']);
  });

  it('labels winners and losers rounds and appends the actual grand final to both trees', () => {
    const source = chartOf(elimination('double_elim', [{ count: 2, label: '第 1 輪' }, { count: 1, label: '第 2 輪' },
      { region: 'losers', count: 1, label: '敗部 · 第 1 輪' }, { region: 'grand_final', count: 1, label: '冠軍賽' }]));
    const result = mobileTreeChart(source);
    expect(result.chart.sections.map((section) => section.rounds.map((round) => round.title)))
      .toEqual([['勝部 第 1 輪', '勝部 第 2 輪', '總決賽'], ['敗部 第 1 輪', '總決賽']]);
  });

  it('uses the existing rank model’s determined places and follow styling', async () => {
    const s = single(true);
    follow(s, uuid(1));
    await show(s);
    expect(all('[data-podium-place]').map((row) => row.textContent)).toEqual(['冠軍甲隊', '亞軍乙隊', '季軍丙隊', '第 4 名丁隊']);
    expect(q('[data-podium-place="1"]')?.hasAttribute('data-followed')).toBe(true);
    const ranks = buildRankDivisions(s).flatMap((division) => division.stages).find((stage) => stage.id === 'stage-ko')!.groups;
    const source = chartOf(s);
    expect(treePodium(source, source.sections[0], ranks, mobileTreeChart(source, 'ko-32').bronze).map((row) => row.teamId))
      .toEqual(ranks[0].rows.map((row) => row.teamId));
  });

  it('connects the final to the sole champion card center and renders the other places as unframed text', async () => {
    const s = single(true);
    follow(s, uuid(1), uuid(2));
    await show(s);
    const podium = q('[data-tree-podium]')!, champion = q('[data-champion-card]', podium)!;
    expect(all('[data-champion-card]')).toHaveLength(1);
    expect(champion.getAttribute('data-podium-place')).toBe('1');
    expect(champion.textContent).toBe('冠軍甲隊');
    expect(champion.hasAttribute('data-followed')).toBe(true);
    const crown = champion.querySelector('svg[stroke="var(--champion-gold)"]');
    expect(crown?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(crown?.getAttribute('width')).toBe('18');
    expect(crown?.getAttribute('height')).toBe('18');
    expect(crown?.getAttribute('stroke')).toBe('var(--champion-gold)');
    expect(crown?.querySelector('path')?.getAttribute('fill')).toBe('currentColor');
    const team = champion.querySelector('strong')!;
    expect(team.parentElement).toBe(champion);
    expect(crown?.parentElement).toBe(champion);
    expect(team.previousElementSibling).not.toBe(crown);
    expect(team.querySelector('svg')).toBeNull();
    expect(team.style.color).toBe('');
    const others = all('[data-podium-place]:not([data-champion-card])', podium);
    expect(all('[data-podium-place]:not([data-champion-card]) svg', podium)).toHaveLength(0);
    for (const row of others) expect(row.querySelector('strong')?.parentElement).toBe(row);
    expect(others.map((row) => row.textContent)).toEqual(['亞軍乙隊', '季軍丙隊', '第 4 名丁隊']);
    expect(others.every((row) => row.className.includes('podiumText'))).toBe(true);
    expect(others[0].hasAttribute('data-followed')).toBe(true);
    const final = q('[data-bracket-match="ko-31"]')!;
    expect(podium.style.top).toBe(final.style.top);
    const center = Number.parseFloat(podium.style.top) + 36;
    expect(q('[data-podium-line]')?.getAttribute('d')).toBe(`M 796 ${center} H 806 V ${center} H 816`);
    const css = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/bracket/bracket.module.css'), 'utf8');
    expect(css).toMatch(/\.championCard\[data-followed\]\s*\{ background: var\(--my-team-bg\)/);
    expect(css).toMatch(/\.podiumText\[data-followed\] > strong\s*\{ color: var\(--info\)/);
    expect(css.match(/\.podiumText\s*\{([^}]+)\}/)?.[1]).not.toMatch(/border|background/);
    expect(css.match(/\.championCard\s*\{([^}]+)\}/)?.[1]).toContain('position: relative');
    const crownStyle = css.match(/\.championCard > svg\s*\{([^}]+)\}/)?.[1];
    expect(crownStyle).toContain('position: absolute');
    expect(crownStyle).toContain('bottom: calc(100% + var(--border-w) + var(--space-1))');
    expect(crownStyle).toContain('left: 50%');
    expect(crownStyle).toContain('transform: translateX(-50%)');
    const teamStyle = css.match(/\.championCard > strong\s*\{([^}]+)\}/)?.[1];
    expect(teamStyle).toContain('color: var(--text)');
    expect(teamStyle).toContain('text-overflow: ellipsis');
    expect(teamStyle).not.toContain('champion-gold');
  });

  it.each([true, false])('fits a single-round crown below the sticky heading without moving second place (done=%s)', async (done) => {
    const s = withUuidTeams(elimination('single_elim', [{ count: 1, label: '決賽' }]));
    s.results.finalPlacements = single(done).results.finalPlacements;
    await show(s);
    const card = q('[data-champion-card]')!;
    const top = Number.parseFloat(q('[data-tree-podium]')!.style.top);
    expect(top).toBe(35);
    expect(!!card.querySelector('svg')).toBe(done);
    expect(q('strong', card)?.parentElement).toBe(card);
    if (done) {
      const inset = Number.parseFloat(card.style.marginTop);
      const height = Number.parseFloat(card.style.height);
      expect(top + inset - 18 - 4).toBe(26);
      expect(inset + height).toBe(72);
      expect(q('[data-podium-line]')?.getAttribute('d')).toContain('V ' + (top + inset + height / 2) + ' H');
    } else {
      expect(card.style.marginTop).toBe('');
      expect(card.style.height).toBe('');
    }
  });

  it('keeps the crown visible below the sticky heading when opening on the followed final', async () => {
    const s = single(true);
    s.matches.find((m) => m.id === 'ko-31')!.teamAId = uuid(1);
    follow(s, uuid(1));
    await show(s);
    const top = Number.parseFloat(q('[data-tree-podium]')!.style.top);
    expect(top - q('[data-bracket-tree]')!.scrollTop).toBe(26 + 18 + 4);
  });

  it('shows pending places until the final and bronze results are actually decided', async () => {
    await show();
    expect(all('[data-podium-place] strong').map((row) => row.textContent)).toEqual(['待定', '待定', '待定', '待定']);
    expect(q('[data-champion-card]')?.textContent).toBe('冠軍待定');
    expect(q('[data-champion-card] svg')).toBeNull();
    expect(all('[data-podium-place]:not([data-champion-card])').map((row) => row.textContent)).toEqual(['亞軍待定', '季軍待定', '第 4 名待定']);
    const source = chartOf(single());
    const last = source.sections[0].rounds.at(-1)!.matches[0].row;
    Object.assign(last, { badge: 'done', a: { ...last.a, teamId: uuid(1), name: '甲隊', winner: true }, b: { ...last.b, teamId: uuid(2), name: '乙隊', winner: false } });
    expect(treePodium(source, source.sections[0], []).map((row) => row.name)).toEqual(['甲隊', '乙隊']);
  });

  it('takes double-elimination third place from the decided losers final', () => {
    const source = chartOf(elimination('double_elim', [{ count: 1, label: '決賽' }, { region: 'losers', count: 1, label: '敗部決賽' }, { region: 'grand_final', count: 1, label: '總決賽' }]));
    const loser = source.sections[1].rounds[0].matches[0].row;
    Object.assign(loser, { badge: 'done', a: { ...loser.a, teamId: uuid(1), name: '勝隊', winner: true }, b: { ...loser.b, teamId: uuid(2), name: '季軍隊', winner: false } });
    expect(treePodium(source, source.sections[0], [])[2]).toMatchObject({ label: '季軍', name: '季軍隊', teamId: uuid(2) });
    expect(treePodium(source, source.sections[0], [])[0].name).toBe('待定');
  });

  it('places bronze directly below the final with a label and no bronze connector', async () => {
    await show();
    const final = q('[data-bracket-match="ko-31"]')!, bronze = q('[data-bracket-match="ko-32"]')!;
    expect(bronze.style.left).toBe(final.style.left);
    expect(Number.parseFloat(bronze.style.top)).toBeGreaterThan(Number.parseFloat(final.style.top) + 72);
    expect(q('[data-bronze-title]')?.textContent).toBe('季軍賽');
    const bronzeCenter = Number.parseFloat(bronze.style.top) + 36;
    expect(all('svg path').some((path) => path.getAttribute('d')?.endsWith(`V ${bronzeCenter} H ${Number.parseFloat(bronze.style.left)}`))).toBe(false);
    expect(q('[data-podium-line]')).not.toBeNull();
    expect(q('[data-bracket-tree]')?.querySelectorAll('[data-bracket-match]')).toHaveLength(32);
  });

  it('ends the scroll canvas at the podium right edge and the last dot scrolls to the clamped end', async () => {
    await show();
    const podium = q('[data-tree-podium]')!, canvas = q('[class*="treeCanvas"]')!, tree = q('[data-bracket-tree]')!;
    const right = Number.parseFloat(podium.style.left) + Number.parseFloat(podium.style.width);
    expect(Number.parseFloat(canvas.style.width)).toBe(right + 16);
    const scroll = vi.fn();
    Object.defineProperty(tree, 'scrollTo', { value: scroll, configurable: true });
    expect(byLabel('名次', byLabel('輪次')!)?.tagName).toBe('SPAN');
    expect(scroll).not.toHaveBeenCalled();
    await act(async () => { tree.scrollLeft = right + 16 - 358; tree.dispatchEvent(new Event('scroll')); });
    expect(byLabel('名次', byLabel('輪次')!)?.getAttribute('aria-current')).toBe('step');
    expect(treeScrollIndex(right - 358, 160, 6, right - 358)).toBe(5);
  });

  it('makes only the mobile heading row sticky with an opaque background', async () => {
    await show();
    expect(q('[data-tree-heading-row]')).not.toBeNull();
    const css = readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/bracket/bracket.module.css'), 'utf8');
    expect(css).toMatch(/\.treeHeadingRow\s*\{[^}]*position: sticky; top: 0;[^}]*background: var\(--bg\)/);
  });
});
