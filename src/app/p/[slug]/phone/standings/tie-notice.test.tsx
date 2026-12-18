// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clone } from '@participant/__fixtures__/snapshots';
import { buildStandings } from '@participant/model/view';
import { StandingsBlock } from '@/app/(app)/t/[id]/standings/StandingsBlock';
import { PublicStandings } from '@/app/p/[slug]/PublicStandings';
import publicStandingsStyles from '@/app/p/[slug]/panels.module.css';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { toPublicTournamentV1 } from '@/lib/public/contract/to-v1';
import { buildStageStandings } from '@/lib/stages/results';
import { tiePlayoffNoticeText, showsTiePlayoffNotice } from '@/lib/stages/tie-prompt';
import { readTieResolutionRow } from '@/lib/stages/tie-resolution-records';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import { PhoneLiveProvider } from '../live-context';
import { StandingsBody } from './StandingsBody';
import { RankPanel } from '../bracket/RoundRobinPanels';
import { viewTieNoticeText } from './tie-notice';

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

const LOT = '比序相同，由大會抽籤決定最終名次';
const PLAYOFF = '比序相同，由大會加賽決定最終名次';
const BOTH = '比序相同，由大會加賽或抽籤決定最終名次';

let root: Root | null = null;
let container: HTMLDivElement | null = null;
async function mount(node: ReactNode) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => { root!.render(node); });
}
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  vi.unstubAllGlobals();
});
beforeEach(() => {
  class FakeResizeObserver {
    constructor(private cb: ResizeObserverCallback) {}
    observe(el: Element) { this.cb([{ target: el, contentRect: { height: el.hasAttribute('data-rank-list') ? 400 : 90 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('matchMedia', (query: string) => ({
    media: query,
    matches: query === '(min-width: 40rem)' || query === '(hover: hover) and (pointer: fine)',
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

describe('viewTieNoticeText (T6)', () => {
  const row = (resolution: string | null, tiedPending = false) => ({ resolution, tiedPending });
  it('all 抽籤 and nothing pending: 抽籤 line', () => {
    expect(viewTieNoticeText([row('抽籤'), row('抽籤'), row(null)])).toBe(LOT);
  });
  it('all 加賽 and nothing pending: 加賽 line', () => {
    expect(viewTieNoticeText([row('加賽'), row('加賽'), row(null)])).toBe(PLAYOFF);
  });
  it('both methods: both line', () => {
    expect(viewTieNoticeText([row('加賽'), row('抽籤')])).toBe(BOTH);
  });
  it('a pending tie row: both line', () => {
    expect(viewTieNoticeText([row('抽籤'), row(null, true)])).toBe(BOTH);
  });
  it('no rows: both line', () => {
    expect(viewTieNoticeText([])).toBe(BOTH);
  });
});

describe('phone rank card renders the 抽籤 line (T6)', () => {
  it('a group whose tie was settled by lot: the hint is the 抽籤 line and the page never says 由大會加賽決定', async () => {
    const s = clone();
    s.stages = s.stages.filter((stage) => stage.id === 'stage-rr');
    const table = s.results.standings[0];
    table.tiePlayoffNotice = true;
    table.rows.slice(0, 3).forEach((entry, index) => {
      entry.rank = index + 1;
      entry.tieResolution = 'lot';
      entry.decidedBy = '抽籤';
    });
    await mount(<PhoneLiveProvider><StandingsBody snapshot={s} /></PhoneLiveProvider>);
    const hints = [...document.querySelectorAll('[data-rank-tie-hint]')];
    expect(hints.length).toBeGreaterThan(0);
    expect(hints.map((hint) => hint.textContent)).toEqual(hints.map(() => LOT));
    expect(document.body.textContent).not.toContain('由大會加賽決定最終名次');
  });
});

describe('RoundRobinPanels rank note (T6)', () => {
  // Rendered through the real RankPanel with rows built by the real view model from a snapshot
  // whose decidedBy and tieResolution come from the same contract fields.
  const noteFor = async (method: 'lot' | 'playoff') => {
    const s = clone();
    const table = s.results.standings[0];
    table.tiePlayoffNotice = true;
    table.rows.slice(0, 3).forEach((entry, index) => {
      entry.rank = index + 1;
      entry.tieResolution = method;
      entry.decidedBy = method === 'lot' ? '抽籤' : '加賽';
    });
    const built = buildStandings(s)[0];
    await mount(<RankPanel
      group={{ key: 'g', title: 'A', teams: built.rows.map((entry) => ({ teamId: entry.teamId, name: entry.team })), cells: [] }}
      chip={null} table={built} followed={new Set()} standingsHref="/p/x?view=standings" onClose={() => {}}
    />);
    return document.body.textContent ?? '';
  };
  it('a lot row says 抽籤 once in its note', async () => {
    const text = await noteFor('lot');
    expect(text).toContain('（抽籤）');
    expect(text).not.toContain('抽籤，抽籤');
  });
  it('a playoff row says 加賽 once in its note', async () => {
    const text = await noteFor('playoff');
    expect(text).toContain('（加賽）');
    expect(text).not.toContain('加賽，加賽');
  });
});

// ---- T7e: organizer, public desktop and phone agree for the same data ----

const id = (n: number) => `team-${n}`;
let k = 0;
function game(a: number, sa: number, sb: number, b: number): MatchRecord {
  k += 1;
  return {
    id: `m7e-${k}`, stageId: 'stage-rr', matchKey: `rr:g1:r${k}:m1`, roundNo: k, groupNo: 1,
    teamAId: id(a), teamBId: id(b), scoreA: sa, scoreB: sb,
    matchNo: 400 + k, courtNo: 1, scheduledAt: '2026-08-01T01:00:00.000Z', exactTime: true, conditional: false, status: 'done',
  };
}
const cycle = (a: number, b: number, c: number) => [game(a, 13, 7, b), game(b, 13, 7, c), game(c, 13, 7, a)];
const beats = (winners: number[], losers: number[]) => winners.flatMap((w) => losers.map((l) => game(w, 13, 0, l)));
const lotRecord = () => readTieResolutionRow({
  id: 'tr-7e', stage_id: 'stage-rr', group_no: 1, scope: 'group', team_ids: [id(3), id(1), id(2)], method: 'lot', created_at: '2026-08-01T08:00:00Z',
})!;

function scenario(kind: '4a' | '4c' | '4d') {
  const base = fixtureBoard();
  const rr = base.stages.find((stage) => stage.id === 'stage-rr')!;
  const last = kind === '4c';
  const stage: StageRecord = {
    ...rr,
    config: {
      format: 'round_robin', pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
      groupCount: 1, advanceCount: kind === '4a' ? 2 : kind === '4d' ? 3 : null, tiebreakRule: 'h2h-ratio-v1',
    },
  };
  const matches = kind === '4a'
    ? [...cycle(1, 2, 3), ...beats([1, 2, 3], [4, 5, 6]), game(4, 13, 7, 5), game(5, 13, 7, 6), game(4, 13, 7, 6)]
    : [...cycle(1, 2, 3), ...cycle(4, 5, 6), ...beats([1, 2, 3], [4, 5, 6])];
  const teams = [1, 2, 3, 4, 5, 6].map((n) => ({
    id: id(n), divisionId: 'div-1', name: `${n} 隊`, org: null, seed: null, teamNo: n, ...EMPTY_TEAM_STAFF,
  }));
  const stages = base.stages.filter((entry) => !(last && entry.id === 'stage-ko')).map((entry) => entry.id === 'stage-rr' ? stage : entry);
  return {
    ...base, stages, teams, tieResolutions: [lotRecord()], last,
    entries: teams.map((team, index) => ({ stageId: 'stage-rr', teamId: team.id, groupNo: 1, seedInStage: index + 1 })),
    matches: [...matches, ...base.matches.filter((match) => match.stageId !== 'stage-rr' && !(last && match.stageId === 'stage-ko'))],
  };
}

describe('three surfaces, one line (T7e)', () => {
  it.each([['4a', LOT], ['4c', BOTH], ['4d', BOTH]] as const)('%s: organizer, public desktop and phone all say the same line', (kind, expected) => {
    const b = scenario(kind);
    const stage = b.stages.find((entry) => entry.id === 'stage-rr')!;
    const next = b.stages.some((entry) => entry.stageOrder > stage.stageOrder);
    expect(next).toBe(!b.last);

    // Organizer: the table DivisionStandingsView builds, with the line it passes to StandingsBlock.
    const table = buildStageStandings({
      manualRankings: [], stage, matches: b.matches.filter((match) => match.stageId === 'stage-rr'), teams: b.teams,
      entries: b.entries, tieResolutions: b.tieResolutions,
    }).tables[0];
    // No entries exist for the next stage, so its advancement is unsubmitted and seeding ties count.
    const text = tiePlayoffNoticeText(table, 'h2h-ratio-v1', 'round_robin', !next, true, { seedingTies: next });
    expect(showsTiePlayoffNotice(table, !next, true, { seedingTies: next })).toBe(true);
    const organizer = renderToStaticMarkup(<StandingsBlock
      table={table} stageName="預賽" nextStageName={next ? '決賽' : null} tiebreakRule="h2h-ratio-v1"
      teamNames={new Map(b.teams.map((team) => [team.id, team.name]))}
      tiePlayoffNotice tiePlayoffNoticeText={text ?? undefined}
    />);
    const organizerLines = [...organizer.matchAll(/<p class="standings-tie-playoff[^"]*">([^<]*)<\/p>/g)].map((match) => match[1]);

    // Public desktop page.
    const pub = renderToStaticMarkup(<PublicStandings stages={b.stages} matches={b.matches} entries={b.entries} tieResolutions={b.tieResolutions} teams={b.teams} />);
    const desktop = pub.slice(pub.indexOf(`class="${publicStandingsStyles.desktopStandings}"`), pub.indexOf(`class="${publicStandingsStyles.mobileStandings}"`));
    const desktopLines = [...desktop.matchAll(/<p class="standings-tie-playoff[^"]*">([^<]*)<\/p>/g)].map((match) => match[1]);

    // Phone: contract -> view model -> viewTieNoticeText.
    const snapshot = toPublicTournamentV1(b);
    const phoneTable = buildStandings(snapshot).find((entry) => entry.rows.some((row) => row.teamId === id(1)))!;
    expect(phoneTable.tiePlayoff).toBe(true);
    const phone = viewTieNoticeText(phoneTable.rows);

    expect(organizerLines).toEqual([expected]);
    expect(desktopLines).toEqual([expected]);
    expect(phone).toBe(expected);
  });
});
