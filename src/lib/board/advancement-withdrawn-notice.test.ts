// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Advancement, opsActions } from '@/app/(board)/board/[id]/OpsActions';
import { advancementFixture } from '@/app/style-check/board/adv-fixture';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { organizerFixture } from './ops-fixture';
import { advancementStep, buildOpsView } from './ops-model';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/(board)/board/[id]/confirmation-actions', () => ({ confirmGroup: vi.fn(), unconfirmGroup: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/actions', () => ({ advanceToNextStage: vi.fn(), withdrawAdvancement: vi.fn(), redrawAdvancement: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/override-actions', () => ({ recordAdvancementOverride: vi.fn(), revertAdvancementOverride: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/tie-actions', () => ({ recordTieResolution: vi.fn(), deleteTieResolution: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({ drawSwissRound: vi.fn(), withdrawSwissRound: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/preview-actions', () => ({ previewAdvancement: vi.fn() }));

const sourceId = 'stage-rr';
function completedStage(advanceCount = 3) {
  const { snapshot, ops } = organizerFixture(structuredClone(fixtureBoard()));
  const source = snapshot.stages[0];
  source.config = { ...source.config, advanceCount };
  snapshot.matches = snapshot.matches.map((match) => match.stageId === sourceId && match.status === 'pending'
    ? { ...match, status: 'done', scoreA: 13, scoreB: 2 } : match);
  return { source, snapshot, ops };
}

describe('withdrawn teams in the board advancement model', () => {
  it('defaults to a known empty list and preserves the rest of the advancement state', () => {
    const { snapshot, ops } = completedStage();
    const baseline = advancementStep(snapshot, ops, sourceId);
    expect(baseline.step).toBe('submit');
    expect(baseline).toMatchObject({ withdrawnTeamIds: [], withdrawalsUnknown: false });
    const unchangedFields = (state: ReturnType<typeof advancementStep>) => Object.fromEntries(
      Object.entries(state).filter(([key]) => key !== 'withdrawnTeamIds' && key !== 'withdrawalsUnknown'),
    );
    expect(unchangedFields(advancementStep(snapshot, ops, sourceId, new Set(['team-1'])))).toEqual(unchangedFields(baseline));
  });

  it('retains qualified teams and excludes teams outside the plan', () => {
    const { snapshot, ops } = completedStage();
    expect(advancementStep(snapshot, ops, sourceId, new Set(['team-1', 'team-4'])).withdrawnTeamIds).toEqual(['team-1']);
  });

  it('retains the first and third qualifiers in list order', () => {
    const { snapshot, ops } = completedStage();
    expect(advancementStep(snapshot, ops, sourceId, new Set(['team-3', 'team-1'])).withdrawnTeamIds).toEqual(['team-1', 'team-3']);
  });

  it('includes a withdrawn contender after the qualified teams', () => {
    const { source, snapshot, ops } = completedStage();
    source.config = { ...source.config, groupCount: 2, crossGroupRule: 'manual' };
    ops.entries = ops.entries.map((entry, index) => ({ ...entry, groupNo: index < 2 ? 1 : 2 }));
    snapshot.matches = snapshot.matches.flatMap((match) => {
      if (match.stageId !== sourceId) return [match];
      if (match.teamAId === 'team-1' && match.teamBId === 'team-2') return [{ ...match, groupNo: 1 }];
      if (match.teamAId === 'team-3' && match.teamBId === 'team-4') return [{ ...match, groupNo: 2 }];
      return [];
    });
    const state = advancementStep(snapshot, ops, sourceId, new Set(['team-2', 'team-3']));
    expect(state.plan.contenders.map(({ teamId }) => teamId)).toContain('team-2');
    expect(state.withdrawnTeamIds).toEqual(['team-3', 'team-2']);
  });

  it('distinguishes a failed read from an empty list', () => {
    const { snapshot, ops } = completedStage();
    expect(advancementStep(snapshot, ops, sourceId, null)).toMatchObject({ withdrawnTeamIds: [], withdrawalsUnknown: true });
  });

  it('passes withdrawals through buildOpsView', () => {
    const { snapshot, ops } = completedStage();
    const view = buildOpsView(snapshot, ops, undefined, undefined, {
      withdrawnTeamIds: new Set(['team-1', 'team-4']), withdrawalData: null, operationLog: { available: false, rows: [], truncated: false },
    });
    expect(view.advancement?.[sourceId].withdrawnTeamIds).toEqual(['team-1']);
  });
});

describe('withdrawal notice when sending from the board', () => {
  let host: HTMLDivElement;
  let root: Root;
  const advance = vi.fn(async () => ({ error: null, savedAt: 1, advanced: 2 }));
  const actions = {
    ...opsActions,
    advanceToNextStage: advance,
    previewAdvancement: vi.fn(async () => ({ error: null, random: false, fills: [] })),
  };
  const checkLabel = '我已確認，仍要送出';

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    HTMLElement.prototype.scrollTo = vi.fn();
    localStorage.setItem('board:advance-list', 'expanded');
    advance.mockClear();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.removeItem('board:advance-list');
    vi.unstubAllGlobals();
  });

  async function mount({ ids = [], unknown = false, contender = false, done = false }: {
    ids?: string[]; unknown?: boolean; contender?: boolean; done?: boolean;
  } = {}) {
    const { ops } = advancementFixture(done ? '220' : '219')!;
    const selected = ops.list.stages.find(({ stageId }) => stageId === 'senior-rr')!;
    const state = ops.advancement![selected.stageId];
    state.names = { ...state.names, a: '甲', b: '乙', c: '丙' };
    state.withdrawnTeamIds = ids;
    state.withdrawalsUnknown = unknown;
    if (contender) {
      state.plan.contenders = [{ teamId: 'c', rank: 3, group: 1 }];
      state.plan.openPlaces = 1;
    }
    await act(async () => root.render(createElement(Advancement, { ops, selected, tournamentId: 'tournament', revision: 42, onRank: vi.fn(), actions })));
  }

  const notice = () => host.querySelector('[data-withdrawn-notice]');
  const check = () => host.querySelector<HTMLInputElement>(`input[aria-label="${checkLabel}"]`);
  const send = () => [...host.querySelectorAll('button')].find((button) => button.textContent === '送出晉級')!;
  const pick = () => [...host.querySelectorAll('label')].find((label) => label.textContent === '丙（已退賽）')?.querySelector('input');

  it('keeps sending available without a withdrawal notice or confirmation', async () => {
    await mount();
    expect(notice()).toBeNull();
    expect(check()).toBeNull();
    expect(send().disabled).toBe(false);
  });

  it('marks the withdrawn qualifier and gates sending on acknowledgment', async () => {
    await mount({ ids: ['b'] });
    expect(notice()?.getAttribute('role')).toBe('alert');
    expect(notice()?.textContent).toBe('晉級名單內有已退賽的隊伍乙送出後，系統會判這些隊伍的對手勝。之後無法再調整或撤回晉級名單。要改由其他隊伍晉級，請先調整名次再送出。');
    const row = [...host.querySelectorAll('li')].find((entry) => entry.querySelector('span')?.textContent === '乙');
    expect(row?.querySelector('small')?.textContent).toBe('加賽勝・已退賽');
    expect(send().disabled).toBe(true);
    await act(async () => check()!.click());
    expect(send().disabled).toBe(false);
    await act(async () => send().click());
    expect(advance).toHaveBeenCalledOnce();
  });

  it('lists two withdrawn qualifiers in list order', async () => {
    await mount({ ids: ['b', 'a'] });
    expect(notice()?.querySelector('div')?.textContent).toBe('甲、乙');
  });

  it('keeps both notice and acknowledgment visible when the list is collapsed', async () => {
    localStorage.setItem('board:advance-list', 'collapsed');
    await mount({ ids: ['a'] });
    expect(host.querySelector('[aria-expanded="false"][aria-label="展開晉級名單"]')).not.toBeNull();
    expect(notice()).not.toBeNull();
    expect(notice()?.closest('[hidden]')).toBeNull();
    expect(check()).not.toBeNull();
    expect(check()?.closest('[hidden]')).toBeNull();
  });

  it('marks a withdrawn contender and warns only after the contender is picked', async () => {
    await mount({ ids: ['c'], contender: true });
    expect(notice()).toBeNull();
    expect(pick()).toBeDefined();
    await act(async () => pick()!.click());
    expect(notice()?.querySelector('div')?.textContent).toBe('丙');
  });

  it('clears the acknowledgment when the selected withdrawn teams change', async () => {
    await mount({ ids: ['a', 'c'], contender: true });
    await act(async () => check()!.click());
    expect(check()?.checked).toBe(true);
    await act(async () => pick()!.click());
    expect(check()?.checked).toBe(false);
    expect(send().disabled).toBe(true);
    expect(notice()?.querySelector('div')?.textContent).toBe('甲、丙');
    await act(async () => pick()!.click());
    expect(check()?.checked).toBe(false);
  });

  it('shows a read failure without gating sending', async () => {
    await mount({ unknown: true });
    expect(host.textContent).toContain('無法讀取退賽名單。送出前請到「資訊」確認有無退賽隊伍。');
    expect(check()).toBeNull();
    expect(send().disabled).toBe(false);
  });

  it('omits both the notice and acknowledgment after sending', async () => {
    await mount({ ids: ['a'], done: true });
    expect(notice()).toBeNull();
    expect(check()).toBeNull();
  });
});
