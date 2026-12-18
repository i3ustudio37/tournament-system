// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCharts } from '@participant/model/bracket';
import { buildLookup, matchRow } from '@participant/model/view';
import type { ScheduleLine } from '@participant/model/schedule-filter';
import { MatchPanel, RankPanel } from './bracket/RoundRobinPanels';
import { RoundRobinDiagram } from './bracket/RoundRobinDiagram';
import { RoundRobinTable } from './bracket/RoundRobinTable';
import { WideMatchRow } from './schedule/WideMatchRow';
import { MatchLine } from './now/MatchLine';
import { RankTableHead, RankTableRow } from './standings/RankParts';
import { buildStandings } from '@participant/model/view';
import { all, harness, q, roundRobin } from './bracket/test-utils';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/p/draw-test' }));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(h.cleanup);
function fixture() {
  const snapshot = roundRobin([4]);
  const match = snapshot.matches.find((m) => m.stageId === 'stage-rr')!;
  Object.assign(match, { status: 'done', scoreA: 6, scoreB: 6 });
  snapshot.results.standings[0].rows = snapshot.results.standings[0].rows.map((row) => ({ ...row, drawn: 1, points: 4 }));
  const chart = buildCharts(snapshot).find((chart) => chart.kind === 'round_robin')!;
  if (chart.kind !== 'round_robin') throw Error('fixture');
  return { row: matchRow(buildLookup(snapshot), match, snapshot.timeZone), group: chart.groups[0], table: buildStandings(snapshot)[0] };
}
describe('draw displays', () => {
  it('MatchPanel keeps both teams neutral and marks both scores and the middle 和', async () => {
    const { row, group } = fixture();
    await h.mount(<MatchPanel match={row} group={group} chip={null} followed={new Set()} onClose={() => {}} />);
    expect(q('[data-loser]')).toBeNull();
    expect(q('[data-winner]')).toBeNull();
    expect(all('[data-draw="true"] span[data-draw]')).toHaveLength(2);
    expect(q('[data-match-detail]')?.textContent).toContain('和');
  });
  it('WideMatchRow and MatchLine show 和 without winner or loser', async () => {
    const { row } = fixture();
    const line: ScheduleLine = { ...row, lineContext: row.context };
    await h.mount(<><WideMatchRow row={line} first followed={new Set()} onTeam={() => {}} /><MatchLine row={row} context="循環賽" showScore showResult /></>);
    expect(q('[data-state="winner"], [data-state="loser"]')).toBeNull();
    expect(all('[data-draw-score]')).toHaveLength(2);
    expect(all('[data-draw-score]').map((el) => el.textContent)).toEqual(['6和6', '6和6']);
  });
  it('round-robin table and diagram show no winning side on the drawn edge', async () => {
    const { group } = fixture();
    await h.mount(<><RoundRobinTable group={group} followed={new Set()} full={false} onMatch={() => {}} onTeam={() => {}} /><RoundRobinDiagram group={group} followed={new Set()} onMatch={() => {}} onTeam={() => {}} /></>);
    expect(all('[data-draw-score]')).toHaveLength(2);
    const edge = q('[data-edge="0-1"]')!;
    expect(edge.querySelector('[data-win-segment]')).toBeNull();
    expect(edge.querySelector('[data-draw-mark]')?.textContent).toBe('和');
    expect([...edge.querySelectorAll('[data-score-badge]')].map((el) => el.getAttribute('fill'))).toEqual(['var(--n-300)', 'var(--n-300)']);
  });
  it('ranking columns put points after played and draws after wins, including accessible text', async () => {
    const { group, table } = fixture();
    const standing = table.rows[0];
    await h.mount(<><RankTableHead expanded={false} draws /><RankTableRow row={{ key: 'test', teamId: standing.teamId, team: standing.team, rank: standing.rank, label: '第 1 名', adjustment: null, standing }} numeric followed={new Set()} expanded={false} rowHeight={44} /><RankPanel group={group} table={table} chip={null} followed={new Set()} standingsHref="?view=standings" onClose={() => {}} /></>);
    expect(q('[data-expanded]')).toBeNull();
    expect(all('div')[1]?.textContent).toContain('名次隊伍賽積分勝和敗');
    expect(q('[role="group"]')?.getAttribute('aria-label')).toContain('積分 4');
    expect(q('[role="group"]')?.getAttribute('aria-label')).toContain('和 1');
    expect(q('[data-head]')?.textContent).toBe('隊伍賽積分勝和敗分差得分商率');
  });
});
