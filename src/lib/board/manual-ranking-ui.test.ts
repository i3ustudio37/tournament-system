// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
const m = vi.hoisted(() => ({ set: vi.fn(), clear: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: m.refresh }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/app/(board)/board/[id]/manual-ranking-actions', () => ({ setGroupManualRanking: m.set, clearGroupManualRanking: m.clear }));
vi.mock('@/app/(board)/board/[id]/confirmation-actions', () => ({ confirmGroup: vi.fn(), unconfirmGroup: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/actions', () => ({ advanceToNextStage: vi.fn(), withdrawAdvancement: vi.fn(), redrawAdvancement: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/override-actions', () => ({ recordAdvancementOverride: vi.fn(), revertAdvancementOverride: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/tie-actions', () => ({ recordTieResolution: vi.fn(), deleteTieResolution: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({ drawSwissRound: vi.fn(), withdrawSwissRound: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/preview-actions', () => ({ previewAdvancement: vi.fn() }));
import { OpsTab } from '@/app/(board)/board/[id]/OpsTab';
import { rrConfirmationFixture, swissConfirmationFixture, gdeConfirmationFixture, confirmedRecords } from '@/lib/stages/group-confirmation-fixture';
import { organizerFixture } from './ops-fixture';
import { buildStageList, buildStandingsView, type OpsView } from './ops-model';
import type { PublicBoardSnapshot } from '@/lib/public/contract/to-v1';
import { rankingBasis } from '@/lib/engine/manual-ranking';
import { confirmationGroups } from '@/lib/stages/group-confirmation';
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.resetAllMocks(); m.set.mockResolvedValue({ error: null, savedAt: 1, revision: 2 }); m.clear.mockResolvedValue({ error: null, savedAt: 1, revision: 2 });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
function tab(b: PublicBoardSnapshot, offline = false, revision = 1) {
  const { snapshot, ops } = organizerFixture(b); ops.groupConfirmations = b.groupConfirmations;
  const data: OpsView = { list: buildStageList(snapshot, ops), standings: Object.fromEntries(b.stages.map(s => [s.id, buildStandingsView(snapshot, ops, s.id)])) };
  return createElement(OpsTab, { ops: data, initialStage: b.stages[0].id, initialView: 'rank', onMatch: vi.fn(), tournamentId: b.tournament.id, revision, offline });
}
async function render(b: PublicBoardSnapshot, offline = false) {
  await act(async () => root.render(tab(b, offline)));
}
function button(label: string) { return [...host.querySelectorAll('button')].find(b => b.textContent === label)!; }
async function click(label: string) { const b = button(label); expect(b).toBeDefined(); await act(async () => b.click()); }
function names() { return [...host.querySelectorAll('tbody tr')].map(row => row.children[1].textContent); }
function manuallyRanked(b: PublicBoardSnapshot) {
  const groups = confirmationGroups(b.stages[0], b);
  b.manualRankings = groups.map(g => ({ stageId: b.stages[0].id, groupNo: g.groupNo, teamIds: g.ranking.map(r => r.teamId).reverse(), basis: rankingBasis(g.ranking) }));
  return b;
}
it('enters, moves down/up, cancels, then saves the chosen full order and refreshes', async () => {
  const b = rrConfirmationFixture(); await render(b); const original = names();
  await click('調整名次'); expect(button('上移').disabled).toBe(true);
  await click('下移'); expect(names()).toEqual([...original].reverse());
  const up = [...host.querySelectorAll('button')].filter(b => b.textContent === '上移')[1];
  await act(async () => up.click()); expect(names()).toEqual(original);
  await click('取消'); expect(names()).toEqual(original); expect(m.set).not.toHaveBeenCalled();
  await click('調整名次'); await click('下移'); await click('儲存');
  const form = m.set.mock.calls[0][1] as FormData;
  expect(form.getAll('teamId')).toEqual(b.teams.map(t => t.id).reverse());
  expect(form.get('stageId')).toBe(b.stages[0].id); expect(form.get('tournamentId')).toBe(b.tournament.id);
  expect(form.get('groupNo')).toBe('0'); expect(form.get('schedule_revision')).toBe('1');
  expect(button('儲存')).toBeUndefined(); expect(m.refresh).toHaveBeenCalled();
});
it('shows an applied manual order, G2 invalidation, and restores automatic ranking', async () => {
  const b = rrConfirmationFixture(); b.groupConfirmations = confirmedRecords(b); manuallyRanked(b);
  await render(b); expect(host.textContent).toContain('已手動調整'); expect(host.textContent).toContain('名次變動，請重新確認');
  expect(names()).toEqual(b.teams.map(t => t.name).reverse());
  await click('還原自動名次'); const form = m.clear.mock.calls[0][1] as FormData;
  expect(form.get('groupNo')).toBe('0'); expect(m.set).not.toHaveBeenCalled(); expect(m.refresh).toHaveBeenCalled();
});
it('keeps editing open and shows action errors', async () => {
  m.set.mockResolvedValue({ error: '儲存失敗，請稍後再試一次。', savedAt: null });
  await render(rrConfirmationFixture()); await click('調整名次'); await click('儲存');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('儲存失敗'); expect(button('取消')).toBeDefined();
});
it('offers the completed group independently of the other groups', async () => {
  const b = rrConfirmationFixture(2); b.matches[1].status = 'pending'; await render(b);
  expect([...host.querySelectorAll('button')].filter(b => b.textContent === '調整名次')).toHaveLength(1);
});
it.each(['unfinished', 'gde', 'swiss-unfinished', 'submitted'] as const)('does not offer editing for %s', async kind => {
  const b = kind === 'gde' ? gdeConfirmationFixture(6, 5, 'tie') : kind === 'swiss-unfinished' ? swissConfirmationFixture() : rrConfirmationFixture();
  if (kind === 'unfinished') b.matches[0].status = 'pending';
  if (kind === 'swiss-unfinished') b.matches = b.matches.filter(m => m.roundNo === 1);
  if (kind === 'submitted') b.entries.push({ ...b.entries[0], stageId: b.stages[1].id });
  await render(b); expect(button('調整名次')).toBeUndefined(); expect(button('還原自動名次')).toBeUndefined();
});
it('enables Swiss at its final round, and disables edits offline', async () => {
  await render(swissConfirmationFixture()); expect(button('調整名次').disabled).toBe(false);
  await render(swissConfirmationFixture(), true); expect(button('調整名次').disabled).toBe(true);
});

it.each([false, true])('keeps manual ranking controls busy until the replacement standings render (clear=%s)', async (clear) => {
  const { delayedBoardRefresh } = await import('./mutation-interaction-harness');
  const automatic = rrConfirmationFixture();
  const manual = manuallyRanked(rrConfirmationFixture());
  const route = delayedBoardRefresh((fresh) => tab(fresh !== clear ? manual : automatic, false, fresh ? 2 : 1));
  m.refresh.mockImplementation(route.refresh);
  await act(async () => root.render(createElement(route.BoardUnderTest)));
  if (!clear) { await click('調整名次'); await click('下移'); }
  const label = clear ? '還原自動名次' : '儲存';
  await click(label);
  const submit = button(label);
  expect(submit.disabled).toBe(true);
  expect(submit.getAttribute('aria-busy')).toBe('true');
  expect(submit.querySelector('.lucide-loader-circle')).not.toBeNull();
  if (!clear) expect(button('取消').disabled).toBe(true);
  await act(async () => submit.click());
  expect(clear ? m.clear : m.set).toHaveBeenCalledOnce();
  await act(async () => route.finish());
  expect(button(label)).toBeUndefined();
  const expected = automatic.teams.map((team) => team.name);
  expect(names()).toEqual(clear ? expected : expected.reverse());
});
