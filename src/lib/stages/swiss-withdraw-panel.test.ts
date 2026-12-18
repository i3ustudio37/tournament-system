// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), draw: vi.fn(), withdraw: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({ drawSwissRound: mocks.draw, withdrawSwissRound: mocks.withdraw }));
vi.mock('@/app/(app)/t/[id]/stages/StageAdjustDialog', () => ({ WarningList: () => null }));
import { SwissRoundPanel } from '@/app/(app)/t/[id]/stages/SwissRoundPanel';

let root: Root;
let host: HTMLDivElement;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const props = { tournamentId: 'event', divisionId: 'division', stageId: 'stage', stageName: '瑞士制', nextRound: 3, totalRounds: 3, blockedReason: '比賽進行中' };
beforeEach(() => {
  vi.resetAllMocks(); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove();
});

const button = (label: string) => [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
const click = async (label: string) => { const element = button(label); expect(element).toBeDefined(); await act(async () => element!.click()); };

it('keeps withdrawal optional in the organizer panel and shows its disabled reason when present', async () => {
  await act(async () => root.render(createElement(SwissRoundPanel, props)));
  expect(button('撤回第 2 輪')).toBeUndefined();
  await act(async () => root.render(createElement(SwissRoundPanel, { ...props, withdrawalRevision: 7,
    withdrawal: { round: 2, reason: '無法讀取退賽或抽籤資料，請重新整理', pairingChanged: false } })));
  expect(button('撤回第 2 輪')?.disabled).toBe(true);
  expect(host.textContent).toContain('無法讀取退賽或抽籤資料，請重新整理');
});

it('keeps the organizer confirmation open on refusal and refreshes after success', async () => {
  mocks.withdraw.mockResolvedValueOnce({ error: '賽程已更新，請重新整理後再撤回。', savedAt: null })
    .mockResolvedValueOnce({ error: null, savedAt: 9 });
  const ready = (revision: number) => createElement(SwissRoundPanel, { ...props, withdrawalRevision: revision,
    withdrawal: { round: 2, reason: null, pairingChanged: false } });
  await act(async () => root.render(ready(7)));
  await click('撤回第 2 輪');
  expect(mocks.withdraw).not.toHaveBeenCalled();
  expect(document.querySelector('[role=dialog]')?.textContent).toContain('第 2 輪對戰會清空，場地與時間回到抽籤前');
  await act(async () => root.render(ready(8)));
  await click('撤回');
  expect(Object.fromEntries(mocks.withdraw.mock.calls[0][1])).toMatchObject({ stageId: 'stage', round: '2', schedule_revision: '7' });
  expect(document.querySelector('[role=dialog]')?.textContent).toContain('賽程已更新，請重新整理後再撤回。');
  expect(mocks.refresh).not.toHaveBeenCalled();
  await click('取消'); await click('撤回第 2 輪'); await click('撤回');
  expect(mocks.withdraw.mock.calls[1][1].get('schedule_revision')).toBe('8');
  expect(document.querySelector('[role=dialog]')).toBeNull();
  expect(mocks.refresh).toHaveBeenCalledOnce();
});
