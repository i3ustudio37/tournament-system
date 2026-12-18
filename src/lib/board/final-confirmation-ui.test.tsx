// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/app/(board)/board/[id]/confirmation-actions', () => ({ confirmGroup: vi.fn(), unconfirmGroup: vi.fn(async () => ({ error: null, savedAt: 1, revision: 2 })) }));
vi.mock('@/app/(app)/t/[id]/standings/actions', () => ({ advanceToNextStage: vi.fn(), withdrawAdvancement: vi.fn(), redrawAdvancement: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/override-actions', () => ({ recordAdvancementOverride: vi.fn(), revertAdvancementOverride: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/standings/tie-actions', () => ({ recordTieResolution: vi.fn(), deleteTieResolution: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({ drawSwissRound: vi.fn(), withdrawSwissRound: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/preview-actions', () => ({ previewAdvancement: vi.fn() }));
import { OpsTab } from '@/app/(board)/board/[id]/OpsTab';
import { unconfirmGroup } from '@/app/(board)/board/[id]/confirmation-actions';
import { finalConfirmationFixture } from '@/lib/stages/final-confirmation-fixture';
import { rrConfirmationFixture, swissConfirmationFixture, gdeConfirmationFixture, confirmedRecords } from '@/lib/stages/group-confirmation-fixture';
import { organizerFixture } from './ops-fixture';
import { buildStageList, buildStandingsView, advancementStep, type OpsView } from './ops-model';
import type { PublicBoardSnapshot } from '@/lib/public/contract/to-v1';
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
async function render(b: PublicBoardSnapshot, view: 'rank' | 'adv') {
  const { snapshot, ops } = organizerFixture(b); ops.groupConfirmations = b.groupConfirmations;
  const data: OpsView = { advancement: Object.fromEntries(b.stages.map(s => [s.id, advancementStep(snapshot, ops, s.id)])), list: buildStageList(snapshot, ops), standings: Object.fromEntries(b.stages.map(s => [s.id, buildStandingsView(snapshot, ops, s.id)])) };
  await act(async () => root.render(createElement(OpsTab, { key: `${view}-${JSON.stringify(b.groupConfirmations)}-${b.stages.length}-${b.matches[0].status}`, ops: data, initialStage: b.stages[0].id, initialView: view, onMatch: vi.fn(), tournamentId: b.tournament.id, revision: 1 })));
}
it.each(['single_elim', 'double_elim'] as const)('G5 %s buttons require a complete last stage in both areas; legacy can cancel', async format => {
  for (const view of ['rank', 'adv'] as const) {
    const b = finalConfirmationFixture(format, false);
    await render(b, view); expect(host.textContent).not.toContain('確認名次');
    b.matches = finalConfirmationFixture(format).matches;
    await render(b, view); expect(host.textContent?.match(/確認名次/g)).toHaveLength(1);
    b.groupConfirmations = confirmedRecords(b);
    await render(b, view); expect(host.textContent).toContain('已確認'); expect(host.textContent).toContain('取消確認');
    b.groupConfirmations[0].ranking![0].rank = 99;
    await render(b, view); expect(host.textContent).toContain('名次變動，請重新確認');
    b.groupConfirmations = [{ stageId: b.stages[0].id, groupNo: 0, ranking: null, legacy: true, confirmedAt: '' }];
    await render(b, view); expect(host.textContent).toContain('已確認');
    const cancel = [...host.querySelectorAll('button')].find(b => b.textContent === '取消確認')!;
    await act(async () => cancel.click());
    expect(vi.mocked(unconfirmGroup).mock.calls.at(-1)![1].get('groupNo')).toBe('0');
    b.stages.push({ ...b.stages[0], id: 'later', stageOrder: 2 });
    await render(b, view); expect(host.textContent).not.toMatch(/確認名次|已確認|取消確認/);
  }
});
it.each([rrConfirmationFixture, swissConfirmationFixture, () => gdeConfirmationFixture(4, 2, 'playoff', [1, 2])])('G5 adds no extra controls for G2 formats', async make => {
  const b = make(); b.stages = [b.stages[0]];
  await render(b, 'adv'); expect(host.textContent).not.toContain('確認名次');
  await render(b, 'rank');
  expect(host.textContent?.match(/確認名次/g)?.length).toBe(b.stages[0].format === 'group_double_elim' ? 2 : 1);
});
