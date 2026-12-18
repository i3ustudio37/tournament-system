// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import { toPublicTournamentV1 } from '@/lib/public/contract/to-v1';
import { buildStandings } from '@participant/model/view';
import type { RoundRobinGroup } from '@participant/model/bracket';
import { MobileRankCard } from './MobileRankCard';
import { buildMobileRanks } from './mobile-rank';
import { RankPanel } from '../bracket/RoundRobinPanels';
import { harness, press, q, roundRobin } from '../bracket/test-utils';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/p/rank' }));
vi.mock('next/link', async () => { const { createElement } = await import('react'); return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) }; });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(h.cleanup);
const none = new Set<string>();
const noop = () => {};
class SmallListObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(el: Element) { this.cb([{ target: el, contentRect: { height: el.hasAttribute('data-rank-list') ? 160 : 1 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
  unobserve() {}
  disconnect() {}
}
const cases = ['循環賽排名卡片', '展開表', '寬版', '賽程圖排名視窗', '瑞士制排名卡片', '小組雙敗名次列表'];
describe.each(cases)('G1 %s', screen => {
  it.each(['reference', 'confirmed', undefined] as const)('confirmation=%s uses the agreed wording and position', async confirmation => {
    const snapshot = roundRobin([8]);
    snapshot.results.overallPlacements = [];
    const raw = snapshot.results.standings[0];
    raw.outstanding = 0; raw.provisional = false;
    if (confirmation !== undefined) raw.confirmation = confirmation;
    if (screen === '瑞士制排名卡片') snapshot.stages[0].format = 'swiss';
    if (screen === '小組雙敗名次列表') {
      snapshot.stages[0].format = 'group_double_elim';
      snapshot.results.standings = [];
      snapshot.matches.forEach(m => { if (m.stageId === 'stage-rr') m.groupNo = 1; });
      snapshot.results.finalPlacements = [{ stageId: 'stage-rr', scope: 2, complete: true, outstanding: 0,
        places: [{ place: 1, teamId: snapshot.teams[0].id, groupNo: 1 }],
        ...(confirmation === undefined ? {} : { groupConfirmations: [{ groupNo: 1, confirmation }] }),
      }];
    }
    const text = confirmation === 'reference' ? '待大會確認' : confirmation === 'confirmed' ? '大會已確認' : undefined;
    if (screen === '賽程圖排名視窗') {
      const group = { teams: [] } as unknown as RoundRobinGroup;
      await h.mount(<RankPanel group={group} chip="A" table={buildStandings(snapshot)[0]} followed={none} standingsHref="/p/rank" onClose={noop} />);
      expect(q('dialog h2')?.textContent).toBe('A 組排名');
      expect(q('[data-rank-confirmation]')?.textContent).toBe(text);
      if (text) expect(q('[data-rank-confirmation]')?.parentElement?.firstElementChild).toBe(q('[data-rank-confirmation]'));
    } else {
      vi.stubGlobal('ResizeObserver', SmallListObserver);
      const division = buildMobileRanks(snapshot)[0];
      const group = division.stages[0].groups[0];
      await h.mount(<MobileRankCard division={division} selection={{ stageId: 'stage-rr', groupId: group.id }} onSelect={noop} followed={none} controlsOpen={false} onOpen={noop} wide={screen === '寬版'} />);
      if (screen === '展開表') await press([...document.querySelectorAll('button')].find(el => el.textContent?.startsWith('展開全部'))!);
      const root = screen === '展開表' ? q('[data-rank-fullscreen]')! : q('[data-rank-card]')!;
      if (screen === '小組雙敗名次列表') {
        expect(q('[data-group-confirmation] span', root)?.textContent).toBe(text);
        if (text) expect(q('[data-group-confirmation] h3', root)?.textContent).toBe('第 1 組');
      } else {
        const status = q('[data-rank-status]', root);
        expect(status?.textContent).toBe(text ? `已完成 · ${text}` : '已完成');
        if (screen === '寬版' || screen === '展開表') {
          expect(status?.previousElementSibling?.tagName).toBe('H2');
        } else {
          expect(status?.parentElement?.hasAttribute('data-rank-status-row')).toBe(true);
          expect(q('[data-rank-header]', root)?.nextElementSibling).toBe(status?.parentElement);
        }
      }
      if (!text) expect(root.textContent).not.toMatch(/待大會確認|大會已確認/);
    }
    if (!text) expect(document.body.textContent).not.toMatch(/待大會確認|大會已確認/);
  });
});
it('Swiss between rounds has no confirmation; the same table after the final round says reference', async () => {
  const board = fixtureSwissBoard();
  board.stages = board.stages.slice(0, 1);
  const completeMatches = board.matches.filter(m => m.stageId === board.stages[0].id);
  board.matches = completeMatches.filter(m => m.roundNo < 3);
  async function render() {
    const snapshot = toPublicTournamentV1(board);
    const raw = snapshot.results.standings[0];
    const division = buildMobileRanks(snapshot)[0];
    const node = <MobileRankCard division={division} selection={{ stageId: raw.stageId, groupId: 'all' }} onSelect={noop} followed={none} controlsOpen={false} onOpen={noop} />;
    return { raw, node };
  }
  const between = await render();
  expect(between.raw.outstanding).toBe(0);
  expect(between.raw).not.toHaveProperty('confirmation');
  await h.mount(between.node);
  expect(q('[data-rank-status]')?.textContent).toBe('暫定');
  expect(document.body.textContent).not.toMatch(/待大會確認|大會已確認/);
  board.matches = completeMatches;
  const final = await render();
  expect(final.raw.confirmation).toBe('reference');
  await h.rerender(final.node);
  expect(q('[data-rank-status]')?.textContent).toBe('已完成 · 待大會確認');
});

describe.each(['手機', '寬版', '展開全螢幕'])('G5 %s', screen => {
  it.each(['reference', 'confirmed', undefined] as const)('final/overall confirmation=%s stays inside the status span', async confirmation => {
    const snapshot = roundRobin([8]);
    snapshot.stages[0].format = 'single_elim';
    snapshot.results.standings = [];
    snapshot.results.finalPlacements = [{ stageId: 'stage-rr', scope: 8, complete: true, outstanding: 0,
      places: snapshot.teams.map((t, i) => ({ place: i + 1, teamId: t.id, groupNo: null })),
      ...(confirmation === undefined ? {} : { confirmation }),
    }];
    snapshot.results.overallPlacements = [{ divisionId: snapshot.schedule.divisions[0].id, rule: 'bands-v1', complete: true, hasPendingTieResolution: false,
      places: snapshot.teams.map((t, i) => ({ place: i + 1, teamId: t.id, bandEnd: null })), disqualified: [], awardPlaces: null,
      ...(confirmation === undefined ? {} : { confirmation }),
    }];
    vi.stubGlobal('ResizeObserver', SmallListObserver);
    const division = buildMobileRanks(snapshot)[0];
    const group = division.stages[0].groups[0];
    const text = confirmation === 'reference' ? '待大會確認' : confirmation === 'confirmed' ? '大會已確認' : undefined;
    for (const overall of [false, true]) {
      vi.stubGlobal('ResizeObserver', SmallListObserver);
      await h.mount(<MobileRankCard division={division} selection={{ stageId: overall ? 'overall' : 'stage-rr', groupId: group.id }} onSelect={noop} followed={none} controlsOpen={false} onOpen={noop} wide={screen === '寬版'} />);
      if (screen === '展開全螢幕') await press([...document.querySelectorAll('button')].find(el => el.textContent?.startsWith('展開全部'))!);
      const root = screen === '展開全螢幕' ? q('[data-rank-fullscreen]')! : q('[data-rank-card]')!;
      const status = q('[data-rank-status]', root);
      expect(status?.textContent).toBe(overall ? text : [group.status, text].filter(Boolean).join(' · '));
      if (text || !overall) {
        if (screen === '寬版' || screen === '展開全螢幕') {
          expect(status?.previousElementSibling?.tagName).toBe('H2');
        } else {
          expect(status?.parentElement?.hasAttribute('data-rank-status-row')).toBe(true);
          expect(q('[data-rank-header]', root)?.nextElementSibling).toBe(status?.parentElement);
        }
      } else if (screen === '手機') {
        expect(q('[data-rank-status-row]', root)).not.toBeNull();
      }
      expect(q('[data-group-confirmation]', root)).toBeNull();
      if (!text) expect(root.textContent).not.toMatch(/待大會確認|大會已確認/);
      await h.cleanup();
    }
  });
});
