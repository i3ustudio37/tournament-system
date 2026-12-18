// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import StandingsPage from '@/app/(app)/t/[id]/d/[divisionId]/standings/page';
import { resolveDivisionRoute } from '@/app/(app)/t/[id]/division-routing';
import { AdvancePanel } from '@/app/(app)/t/[id]/standings/AdvancePanel';
import { organizerFixture } from '@/lib/board/ops-fixture';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { listTeamWithdrawals } from '@/lib/teams/withdrawal';
import { listStageEntriesForDivision } from './repository';

vi.mock('server-only', () => ({}));
vi.mock('@/app/(app)/t/[id]/division-routing', () => ({ resolveDivisionRoute: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/actions', () => ({
  advanceToNextStage: vi.fn(), withdrawAdvancement: vi.fn(), redrawAdvancement: vi.fn(), previewSeatReuse: vi.fn(async () => ({
    error: null, kind: 'none', reason: null, swaps: [], seatPlanKey: null,
  })),
}));
vi.mock('@/app/(app)/t/[id]/standings/AdvancementOverrideDialog', () => ({
  AdvancementOverrideDialog: () => null, RevertOverrideDialog: () => null,
}));
vi.mock('@/lib/teams/withdrawal', () => ({ listTeamWithdrawals: vi.fn(async () => []) }));
vi.mock('@/lib/divisions/award-settings', () => ({ listDivisionAwardSettings: async () => [] }));
vi.mock('./manual-rankings', () => ({ listManualRankings: async () => [] }));
vi.mock('./tie-resolutions', () => ({ listTieResolutions: async () => [] }));
vi.mock('./advancement-overrides', () => ({
  listAdvancementOverrides: async () => [], listAdvancementOverrideAudits: async () => [],
}));
vi.mock('./repository', async (load) => ({
  ...await load<typeof import('./repository')>(),
  listStageEntriesForDivision: vi.fn(),
  readCurrentAdvancementSnapshot: async () => null,
  readScheduleRevision: async () => 1,
}));

const noticeTitle = '晉級名單內有已退賽的隊伍';
const unknownTitle = '無法讀取退賽名單';
const unknownBody = '送出前請到主控板的「資訊」確認有無退賽隊伍。';

describe('withdrawal notice when sending from the advancement panel', () => {
  const props: ComponentProps<typeof AdvancePanel> = {
    tournamentId: 'tournament', divisionId: 'division', stageId: 'source',
    stageName: '預賽', nextStageName: '決賽', advanceCount: 2,
    qualified: [
      { teamId: 'a', label: '甲隊（第 1 名）', adjust: { teamId: 'a', teamLabel: '甲隊', choices: { suggestedTeamId: null, options: [] } } },
      { teamId: 'b', label: '乙隊（第 2 名）', adjust: { teamId: 'b', teamLabel: '乙隊', choices: { suggestedTeamId: null, options: [] } } },
    ],
    openPlaces: 0, contenders: [], blockedReason: null,
  };
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  async function render(overrides: Partial<typeof props> = {}) {
    await act(async () => root.render(createElement(AdvancePanel, { ...props, ...overrides })));
  }

  const button = (label: string) => [...document.querySelectorAll('button')].find((node) => node.textContent === label)!;
  const open = async () => act(async () => button('送出晉級名單').click());
  const dialog = () => document.querySelector('[role="dialog"]');
  const warning = () => host.querySelector('[role="alert"]');

  it('renders absent and empty withdrawal data identically and uses the original confirmation', async () => {
    await render();
    const baseline = host.innerHTML;
    await render({ withdrawnTeamIds: new Set() });
    expect(host.innerHTML).toBe(baseline);
    await open();
    expect(dialog()).not.toBeNull();
    expect(dialog()?.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('warns with the full label and requires acknowledgment before confirming', async () => {
    await render({ withdrawnTeamIds: new Set(['a']) });
    expect(warning()?.textContent).toBe(`${noticeTitle}甲隊（第 1 名）送出後，系統會判這些隊伍的對手勝。之後無法再調整或撤回晉級名單。要改由其他隊伍晉級，請先調整名次再送出。`);
    await open();
    const check = dialog()?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(check).toBeInstanceOf(HTMLInputElement);
    expect(check?.closest('label')?.textContent).toContain('我已確認，仍要送出');
    expect(dialog()?.textContent).toContain('2 隊會寫入決賽籤位。名單內有已退賽的隊伍：甲隊（第 1 名）。送出後，系統會判這些隊伍的對手勝。');
    expect(button('送出').disabled).toBe(true);
    await act(async () => check!.click());
    expect(button('送出').disabled).toBe(false);
  });

  it('omits the warning after advancement', async () => {
    await render({ withdrawnTeamIds: new Set(['a']), alreadyAdvanced: true });
    expect(warning()).toBeNull();
    expect(host.textContent).not.toContain(noticeTitle);
    await open();
    expect(dialog()?.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('lists a withdrawn qualifier only once when also auto-awarded', async () => {
    await render({ withdrawnTeamIds: new Set(['a']), autoAwarded: [props.qualified[0]] });
    expect(warning()?.textContent?.match(/甲隊/g)).toHaveLength(1);
  });

  it('adds only selected withdrawn contenders and deduplicates by team ID', async () => {
    await render({
      withdrawnTeamIds: new Set(['a', 'c']), openPlaces: 2,
      contenders: [{ teamId: 'a', label: '甲隊待選' }, { teamId: 'c', label: '丙隊待選' }],
    });
    expect(warning()?.textContent).not.toContain('丙隊待選');
    for (const input of host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      await act(async () => input.click());
    }
    expect(warning()?.textContent).toContain('甲隊（第 1 名）、丙隊待選');
    expect(warning()?.textContent).not.toContain('甲隊待選');
  });

  it('shows an informational read failure without adding a checkbox', async () => {
    await render({ withdrawalsUnknown: true });
    expect(host.querySelector('[role="status"]')?.textContent).toBe(unknownTitle + unknownBody);
    expect(warning()).toBeNull();
    await open();
    expect(dialog()?.querySelector('input[type="checkbox"]')).toBeNull();
    expect(button('送出').disabled).toBe(false);
  });
});

describe('withdrawal reads on the round-robin standings page', () => {
  async function renderPage() {
    const board = fixtureBoard();
    const { snapshot, ops } = organizerFixture(board);
    const division = { id: 'div-1', name: '公開組', divisionOrder: 1, stageCount: 2 };
    snapshot.stages = snapshot.stages.filter((stage) => stage.divisionId === division.id);
    snapshot.matches = snapshot.matches.map((match) => match.stageId === 'stage-rr' && match.status === 'pending'
      ? { ...match, status: 'done', scoreA: 13, scoreB: 2 } : match);
    vi.mocked(resolveDivisionRoute).mockResolvedValue({
      tournament: snapshot.tournament, division, divisions: [division], snapshot,
    });
    vi.mocked(listStageEntriesForDivision).mockResolvedValue(ops.entries);
    const params = Promise.resolve({ id: snapshot.tournament.id, divisionId: division.id });
    const doc = document.createElement('div');
    doc.innerHTML = renderToStaticMarkup(await StandingsPage({ params }));
    return doc;
  }

  it('shows the withdrawn qualifier from a division with no Swiss stage', async () => {
    vi.mocked(listTeamWithdrawals).mockResolvedValueOnce([{ teamId: 'team-1', withdrawnAt: fixtureBoard().readAt }]);
    const doc = await renderPage();
    const notice = doc.querySelector('[role="alert"]');
    expect(notice).not.toBeNull();
    expect(notice?.textContent).toContain(noticeTitle + '甲隊');
  });

  it('omits the notice when the withdrawal read returns no teams', async () => {
    vi.mocked(listTeamWithdrawals).mockResolvedValueOnce([]);
    const doc = await renderPage();
    expect(doc.textContent).not.toContain(noticeTitle);
    expect(doc.textContent).not.toContain(unknownTitle);
  });

  it('renders the read failure reminder without the warning', async () => {
    vi.mocked(listTeamWithdrawals).mockRejectedValueOnce(new Error('offline'));
    const doc = await renderPage();
    expect(doc.textContent).not.toContain(noticeTitle);
    expect([...doc.querySelectorAll('[role="status"]')].map((entry) => entry.textContent)).toContain(unknownTitle + unknownBody);
  });
});
