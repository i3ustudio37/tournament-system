// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Board } from '@/app/(board)/board/[id]/Board';
import { opsActions } from '@/app/(board)/board/[id]/OpsActions';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import { finalConfirmationFixture } from '@/lib/stages/final-confirmation-fixture';
import { confirmedRecords, rrConfirmationFixture } from '@/lib/stages/group-confirmation-fixture';
import { buildInfoView } from './info-model';
import { buildBoardData } from './model';
import { organizerFixture } from './ops-fixture';
import { buildOpsView, type SwissRoundWithdrawal } from './ops-model';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock('@/app/(board)/board/[id]/CourtFire', () => ({ CourtFire: () => null }));

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState(null, '', '/board/event');
  sessionStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ revision: 1 })));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function fixture(lastRound = 3) {
  const { snapshot, ops } = organizerFixture(fixtureSwissBoard());
  snapshot.matches = snapshot.matches.filter(({ roundNo }) => roundNo <= lastRound);
  const data = buildBoardData(snapshot, [], Date.parse('2026-08-01T01:00:00Z'));
  const view = buildOpsView(snapshot, ops);
  return { data, ops: view, info: buildInfoView(snapshot, ops, data.matches), features: { announce: false, courtDisable: false },
    previewOnly: true, tournamentId: data.tournamentId };
}

function button(text: string, container: ParentNode = host) {
  return [...container.querySelectorAll('button')].find((el) => el.textContent === text);
}

it('shows one live Callout per affected stage and opens the specific draw view', async () => {
  const props = fixture();
  const [selected, first] = props.ops.list.stages;
  first.pending = selected.pending = true;
  first.submitted = selected.submitted = false;
  const withdrawal = { round: 3, reason: null, pairingChanged: true };
  props.ops.swissWithdrawals = { [first.stageId]: withdrawal, [selected.stageId]: withdrawal };
  await act(async () => root.render(createElement(Board, props)));
  const text = `「${selected.divisionName} ${selected.stageName}」前輪比分已更正，第 3 輪對戰與新成績不符。請撤回第 3 輪後重新抽籤。`;
  const notices = [...host.querySelectorAll('[role="status"]')].filter((node) => node.textContent?.includes('前輪比分已更正'));
  expect(notices).toHaveLength(2);
  expect(notices[1].textContent).toBe(`${text}前往賽務`);
  expect(notices[1].querySelectorAll('button')).toHaveLength(1);
  expect(button('賽務')?.querySelector('[aria-label="待處理"]')).toBeTruthy();

  await act(async () => button('前往賽務', notices[1])!.click());
  expect(window.location.search).toBe(`?tab=ops&stage=${selected.stageId}&view=draw`);
  const activeStage = host.querySelector('[aria-label="階段"] [aria-current="true"]');
  expect(activeStage?.textContent).toContain(selected.stageName);
  expect(activeStage?.querySelector('[aria-label="待處理"]')).toBeTruthy();
  expect(host.querySelector('#ops-draw')?.getAttribute('aria-selected')).toBe('true');
});

it.each([
  { round: 3, reason: null, pairingChanged: false },
  { round: 3, reason: '本輪已有場次開始', pairingChanged: true },
  { round: 3, reason: '無法讀取退賽或抽籤資料', pairingChanged: false },
] satisfies SwissRoundWithdrawal[])('removes the live Callout with withdrawal state $reason/$pairingChanged', async (withdrawal) => {
  const props = fixture();
  const [stage] = props.ops.list.stages;
  const view = (entry: SwissRoundWithdrawal) => ({
    ...props.ops, swissWithdrawals: { [stage.stageId]: entry },
  });
  await act(async () => root.render(createElement(Board, { ...props, ops: view({ round: 3, reason: null, pairingChanged: true }) })));
  expect(button('前往賽務')).toBeTruthy();
  await act(async () => root.render(createElement(Board, { ...props, ops: view(withdrawal) })));
  expect(button('前往賽務')).toBeUndefined();
  expect(host.textContent).not.toContain('前輪比分已更正');
});

it('shows a dated next fixture even for a roster team without a match on the selected day', async () => {
  const props = fixture();
  const first = props.data.matches[0];
  const tomorrow = { ...first, id: 'tomorrow', teamB: '隔日才出賽的隊伍', teamBId: 'only-tomorrow',
    scheduledAt: '2026-08-02T00:30:00Z', boardStatus: 'wt' as const, timeLabel: '08:30', court: 3 };
  props.data.days = ['2026-08-01', '2026-08-02'];
  props.data.matches = [first, tomorrow];
  props.info.teams[0].teams.push({ id: tomorrow.teamBId, name: tomorrow.teamB, withdrawn: false });
  await act(async () => root.render(createElement(Board, { ...props, initialUi: { searchOpen: true, search: first.teamA } })));
  const search = host.querySelector('#board-search')!;
  expect(search.textContent).toContain('下一場 8/2 08:30・場地 3');

  await act(async () => {
    const field = search.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, tomorrow.teamB);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(search.textContent).toContain(tomorrow.teamB);
  expect(search.textContent).toContain('下一場 8/2 08:30・場地 3');
});

it('opens a bye team’s info, then shows its next-date fixture after a draw', async () => {
  const props = fixture(1);
  const group = props.info.teams[0];
  const bye = group.teams.find(({ id }) => id === 'team-5')!;
  const unplayed = { id: 'unplayed', name: '尚未出賽隊', withdrawn: false };
  group.teams.push(unplayed);
  await act(async () => root.render(createElement(Board, { ...props, withdrawalAvailable: true,
    initialUi: { searchOpen: true, search: bye.name } })));
  const search = host.querySelector('#board-search')!;
  const input = search.querySelector('input')!;
  expect(search.textContent).toContain('本輪輪空，第 2 輪待配對');
  await act(async () => { search.querySelector<HTMLButtonElement>(`[aria-label="查看${bye.name}資訊"]`)!.click(); });
  expect(window.location.search).toBe(`?tab=info&view=team&team=${bye.id}`);

  const first = props.data.matches[0];
  const next = { ...first, id: 'r2-tomorrow', teamAId: bye.id, teamA: bye.name, boardStatus: 'no' as const,
    status: 'pending' as const, scheduledAt: '2026-08-02T00:30:00Z', timeLabel: '08:30', court: 3 };
  const awaiting = { ...next, id: 'awaiting-team', teamAId: unplayed.id, teamA: unplayed.name, teamBId: null };
  const data = { ...props.data, revision: props.data.revision + 1, matches: [...props.data.matches, next, awaiting] };
  await act(async () => root.render(createElement(Board, { ...props, data, withdrawalAvailable: true })));
  await act(async () => { input.focus(); });
  expect(search.textContent).toContain('下一場 8/2 08:30・場地 3');
  expect(search.textContent).not.toContain('本輪輪空');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, unplayed.name);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(search.textContent).toContain(unplayed.name);
  expect(search.textContent).toContain('目前沒有已排定的下一場');
  expect(search.textContent).not.toContain('本輪輪空');
});

it('keeps the draw notice across the finish dialog, tab navigation and a failed draw', async () => {
  const ready = fixture(1);
  const [stage, other] = [...ready.ops.list.stages].reverse();
  const drawSwissRound = vi.fn().mockResolvedValue({ error: '無法抽排', savedAt: null });
  const render = (nextRound: number | null, otherRound: number | null = other.nextRound) => act(async () => {
    const stages = ready.ops.list.stages.map((row) => ({ ...row, submitted: false,
      nextRound: row.stageId === stage.stageId ? nextRound : otherRound }));
    root.render(createElement(Board, { ...ready, opsActions: { ...opsActions, drawSwissRound },
      ops: { ...ready.ops, list: { ...ready.ops.list, stages } } }));
  });
  const notice = (name: string) => [...host.querySelectorAll('[role="status"]')]
    .find((node) => node.textContent?.includes(`${name}第 2 輪可以抽排`));
  await render(null);
  expect(notice(stage.stageName)).toBeUndefined();
  await render(2);
  const dialog = host.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('第 1 輪打完');
  await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="關閉"]')!.click());
  expect(notice(stage.stageName)).toBeTruthy();
  expect(notice(other.stageName)).toBeTruthy();
  await act(async () => button('前往賽務', notice(other.stageName))!.click());
  expect(window.location.search).toBe(`?tab=ops&stage=${other.stageId}&view=draw`);
  expect(drawSwissRound).not.toHaveBeenCalled();
  await act(async () => button('現場')!.click());
  expect(new URLSearchParams(window.location.search).get('tab')).toBe('live');
  await render(2);
  await act(async () => button('前往賽務', notice(stage.stageName))!.click());
  expect(window.location.search).toBe(`?tab=ops&stage=${stage.stageId}&view=draw`);
  expect(drawSwissRound).not.toHaveBeenCalled();
  await render(2);
  const drawButton = button('抽第 2 輪')!;
  expect(drawButton.disabled).toBe(false);
  await act(async () => drawButton.click());
  const drawDialog = document.querySelector('[role="dialog"]')!;
  await act(async () => button('確定', drawDialog)!.click());
  expect(drawSwissRound).toHaveBeenCalledOnce();
  expect(drawDialog.textContent).toContain('無法抽排');
  await act(async () => button('取消', drawDialog)!.click());
  await act(async () => button('現場')!.click());
  await render(2);
  expect(notice(stage.stageName)).toBeTruthy();
  expect(notice(other.stageName)).toBeTruthy();

  await render(null);
  expect(notice(stage.stageName)).toBeUndefined();
  expect(button('前往賽務')).toBeTruthy();
  await render(2);
  expect(notice(stage.stageName)).toBeTruthy();
});

it('hides draw and rank notices on load failure, and follows fresh confirmation results', async () => {
  const ready = fixture(1);
  const final = finalConfirmationFixture('single_elim');
  const { snapshot, ops } = organizerFixture(final);
  const rankStage = final.stages[0].id;
  const render = (loadFailed = false) => act(async () => {
    ops.groupConfirmations = final.groupConfirmations;
    const ranked = buildOpsView(snapshot, ops);
    const stages = [...ready.ops.list.stages, ...ranked.list.stages];
    root.render(createElement(Board, { ...ready, data: loadFailed ? null : ready.data,
      ops: { ...ready.ops, list: { ...ready.ops.list, stages }, standings: { ...ready.ops.standings, ...ranked.standings } } }));
  });
  await render();
  expect(host.textContent).toContain('第 2 輪可以抽排');
  expect(host.textContent).toContain('已打完，頒獎前請到「賽務 › 排名」確認名次');
  await render(true);
  expect(host.textContent).not.toContain('第 2 輪可以抽排');
  expect(button('前往排名')).toBeUndefined();
  await render();
  expect(host.textContent).toContain('第 2 輪可以抽排');
  await act(async () => button('前往排名')!.click());
  expect(window.location.search).toBe(`?tab=ops&stage=${rankStage}&view=rank`);
  expect(host.querySelector('#ops-rank[aria-selected="true"] [aria-label="待處理"]')).toBeTruthy();
  expect(host.querySelector('#ops-adv [aria-label="待處理"]')).toBeNull();
  await act(async () => button('現場')!.click());
  await render();
  expect(button('前往排名')).toBeTruthy();

  final.groupConfirmations = confirmedRecords(final);
  await render();
  expect(button('前往排名')).toBeUndefined();
  final.groupConfirmations = [];
  await render();
  expect(button('前往排名')).toBeTruthy();
});

it('links a completed stage with unresolved ties to ranking while confirmation stays disabled', async () => {
  const board = rrConfirmationFixture();
  const [stage] = board.stages;
  board.stages = [{ ...stage, config: { ...stage.config, allowDraws: true } }];
  board.matches[0].scoreA = 5;
  board.matches[0].scoreB = 5;
  const { snapshot, ops } = organizerFixture(board);
  const data = buildBoardData(snapshot, [], Date.parse('2026-08-01T01:00:00Z'));
  const opsView = buildOpsView(snapshot, ops);
  await act(async () => root.render(createElement(Board, { data, ops: opsView, previewOnly: true,
    tournamentId: data.tournamentId, features: { announce: false, courtDisable: false } })));
  await act(async () => button('前往排名')!.click());
  expect(window.location.search).toBe(`?tab=ops&stage=${stage.id}&view=rank`);
  expect(button('名次並列')).toBeTruthy();
  expect(button('確認名次')?.disabled).toBe(true);
});

it('shows the undrawn round only while the withdrawal record is available', async () => {
  const props = fixture(1);
  const render = (withdrawalAvailable: boolean) => act(async () => root.render(createElement(Board, {
    ...props, withdrawalAvailable, initialUi: { searchOpen: true, search: props.data.matches[0].teamA },
  })));
  await render(true);
  const search = host.querySelector('#board-search')!;
  expect(search.textContent).toContain('第 2 輪待配對');
  await render(false);
  expect(search.textContent).toContain('目前沒有已排定的下一場');
  expect(search.textContent).not.toContain('待配對');
});
