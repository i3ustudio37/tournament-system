// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { buildStageSections } from '@/app/(app)/t/[id]/bracket/model';
import { BracketInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { StageChart } from '@/app/(app)/t/[id]/schedule-step/bracket/StageChart';
import { buildOrganizerStageChart } from '@/app/(app)/t/[id]/schedule-step/bracket/organizer-stage-chart';
import { PublicBracket } from '@/app/p/[slug]/PublicBracket';
import { organizerFixture } from '@/lib/board/ops-fixture';
import { buildOpsView } from '@/lib/board/ops-model';
import { fixtureBoard } from '@/lib/public/contract-fixture';

const flag = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/lib/engine/round-robin-cycles', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/engine/round-robin-cycles')>(),
  get ROUND_ROBIN_CYCLES_ENABLED() { return flag.enabled; },
}));
vi.mock('next/link', () => ({ default: 'a' }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Hash complete markup from the 765636c2 baseline. These four renders contain
// no personalized data. Only React's test-process-local IDs are normalized.
function markupDigest(html: string) {
  return createHash('sha256').update(html.replaceAll(/_r_[0-9a-z]+_/gi, '_r_id_')).digest('hex');
}

it('matches the baseline single-cycle organizer diagram, table, print and public desktop markup', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-08-01T02:00:00Z'));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(920);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(720);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    const board = fixtureBoard();
    board.stages = board.stages.filter(stage => stage.id === 'stage-rr');
    board.matches = board.matches.filter(match => match.stageId === 'stage-rr');
    const { snapshot, ops } = organizerFixture(board);
    const baseChart = buildOpsView(snapshot, ops).charts?.[0];
    const { chart, multiCycle } = buildOrganizerStageChart(snapshot, ops, 'stage-rr');
    expect(chart).toEqual(baseChart);
    expect(multiCycle).toBeUndefined();
    async function digests() {
      const chartDigest = async (mode: 'diagram' | 'table') => {
        await act(async () => root.render(createElement(StageChart, { key: mode, chart, multiCycle, nextRound: null, initialUi: { mode } })));
        expect(host.querySelector(mode === 'table' ? '[role=table]' : 'svg[aria-label$="對戰圖"]')).toBeTruthy();
        return markupDigest(host.innerHTML);
      };
      const { stages, matches, teams } = snapshot;
      const sections = buildStageSections({ stages, matches, teamNames: new Map(teams.map(team => [team.id, team.name])),
        teamOrder: teams.map(team => team.id) }, new Date(), { includeRoundRobinCycles: true });
      const print = renderToStaticMarkup(createElement(BracketInspectionPrint, {
        sections, matches, teams, tournamentName: '示範盃', divisionName: '示範組', venue: null, eventDates: ['2026-08-01'],
      }));
      const publicDesktop = renderToStaticMarkup(createElement(PublicBracket, {
        basePath: '/p/sample', stages, matches, teams, entries: board.entries,
      }));
      return {
        diagram: await chartDigest('diagram'),
        table: await chartDigest('table'),
        print: markupDigest(print),
        publicDesktop: markupDigest(publicDesktop),
      };
    }

    const disabled = await digests();
    // The print digest covers the A4 cross table. The public digest includes the 5071 matchup chevrons.
    expect(disabled).toMatchInlineSnapshot(`
      {
        "diagram": "0e09419150f82d51f17845291b0a7c896ee27fcaf1620fcf5fc532069f9b6955",
        "print": "c94c2c13d80693fbd4fef76c447c42509537de84f859a0a89e21478b67d099cb",
        "publicDesktop": "3083e248387c5778584f64cc107afdf26a0a179efcc38d28f4034fcae0aa6ae2",
        "table": "a42904204e3247a1d2605c64f5768eaae325faafddbef37c6b265565fcf52f05",
      }
    `);
    flag.enabled = true;
    expect(await digests()).toEqual(disabled);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
