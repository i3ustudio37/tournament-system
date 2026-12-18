// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  replaceDivisionResources: vi.fn(),
  renameDivision: vi.fn(),
  updateDivisionRulesDetails: vi.fn(),
  deleteDivision: vi.fn(),
  addDivision: vi.fn(),
  copyDivision: vi.fn(),
  moveDivision: vi.fn(),
  generateDivisionSchedules: vi.fn(),
  analyzeScheduleFit: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh, push: mocks.push }),
}));
vi.mock('@/app/(app)/t/[id]/resource-actions', () => ({
  addDivision: mocks.addDivision,
  copyDivision: mocks.copyDivision,
  deleteDivision: mocks.deleteDivision,
  moveDivision: mocks.moveDivision,
  renameDivision: mocks.renameDivision,
  replaceDivisionResources: mocks.replaceDivisionResources,
  updateDivisionRulesDetails: mocks.updateDivisionRulesDetails,
}));
vi.mock('@/app/(app)/t/[id]/generate-actions', () => ({
  analyzeScheduleFit: mocks.analyzeScheduleFit,
}));
vi.mock('@/app/(app)/t/[id]/schedule-draft-actions', () => ({
  saveDraftMove: vi.fn(), saveDraftSwap: vi.fn(), saveDraftLocks: vi.fn(),
  saveDraftRenumber: vi.fn(),
  applyScheduleDraft: vi.fn(), discardScheduleDraft: vi.fn(), removeDraftMatches: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/schedule-edit-actions', () => ({
  moveMatch: vi.fn(), swapMatches: vi.fn(), setMatchLocks: vi.fn(), renumberByTime: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/schedule/actions', () => ({
  adjustMatch: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/generate-v2-actions', () => ({
  generateOneDivisionV2: mocks.generateDivisionSchedules,
}));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  generateDivisionSchedules: vi.fn(),
}));

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { DivisionBoard } from '@/app/(app)/t/[id]/DivisionBoard';
import { GeneratePanel } from '@/app/(app)/t/[id]/GeneratePanel';
import { specimen } from '@/app/style-check/organizer-v2/schedule-step/fixtures';
import { StagePlanEditor } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { LEGACY_COURT_SHARING } from '@/lib/tournaments/court-sharing';
import { defaultStageConfig } from '@/lib/stages/config';
import type { GenerateReadinessView } from '@/lib/stages/generate-readiness';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function mount(node: ReturnType<typeof createElement>) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root!.render(node);
  });
  return host;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
  descriptor.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

describe('ConfirmDialog sheet variant (494 / D38 / D11 / D30 / D75)', () => {
  it('renders 494 structure with a title-only header and compact close button', () => {
    const el = mount(createElement(ConfirmDialog, {
      variant: 'sheet',
      open: true,
      level: 1,
      title: '全部重新產生',
      impacts: ['126 場會重新排', '3 場已鎖定，不動'],
      confirmLabel: '全部重新產生',
      onConfirm: vi.fn(),
      onClose: vi.fn(),
    }));

    const dialog = el.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.style.width).toBe(`${440}px`);
    expect(dialog.style.boxShadow).toBe('var(--shadow-surface-lg)');
    const title = dialog.querySelector('h3')!;
    expect(title.textContent).toBe('全部重新產生');
    expect(dialog.getAttribute('aria-labelledby')).toBe(title.id);
    expect(dialog.textContent).not.toMatch(/強度 \d ·/);
    expect(dialog.textContent).toContain('影響說明');
    expect(dialog.textContent).toContain('126 場會重新排');
    const closeBtn = el.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')!;
    expect(closeBtn.style.width).toBe(`${28}px`);
    expect(closeBtn.style.height).toBe(`${28}px`);
    const footer = el.querySelector<HTMLElement>('[data-footer-compact="true"]')!;
    expect(footer.style.padding).toBe(`${14}px ${20}px`);
  });

  it('labels the inline sheet by its title without an intensity caption', () => {
    const el = mount(createElement(ConfirmDialog, {
      variant: 'sheet',
      inline: true,
      open: true,
      level: 1,
      title: '全部重新產生',
      confirmLabel: '確認',
      onConfirm: vi.fn(),
      onClose: vi.fn(),
    }));

    const dialog = el.querySelector<HTMLElement>('[role="dialog"]')!;
    const title = dialog.querySelector('h3')!;
    expect(title.textContent).toBe('全部重新產生');
    expect(dialog.getAttribute('aria-labelledby')).toBe(title.id);
    expect(dialog.textContent).not.toMatch(/強度 \d ·/);
  });

  it('requires exact name match for level 4 delete division and never fires onConfirm on cancel', () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    const el = mount(createElement(ConfirmDialog, {
      variant: 'sheet',
      open: true,
      level: 4,
      title: '刪除組別',
      body: '確定要刪除「U13」嗎？',
      expectedName: 'U13',
      impacts: ['12 隊隊伍會刪除', '無法復原'],
      confirmLabel: '刪除組別',
      danger: true,
      onConfirm,
      onClose,
    }));

    const buttons = [...el.querySelectorAll<HTMLButtonElement>('button')];
    const cancelBtn = buttons.find((b) => b.textContent === '取消')!;
    const confirmBtn = buttons.find((b) => b.textContent === '刪除組別')!;
    const input = el.querySelector<HTMLInputElement>('input[type="text"]')!;

    expect(confirmBtn.disabled).toBe(true);
    act(() => { setInputValue(input, 'U13 '); });
    expect(confirmBtn.disabled).toBe(true);

    act(() => { setInputValue(input, 'U13'); });
    expect(confirmBtn.disabled).toBe(false);

    act(() => { cancelBtn.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    act(() => { confirmBtn.click(); });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('requires acknowledgement checkbox for level 2 when adjusted matches > 0', () => {
    const onConfirm = vi.fn();
    const el = mount(createElement(ConfirmDialog, {
      variant: 'sheet',
      open: true,
      level: 2,
      title: '重新產生公開組',
      impacts: ['2 場已調整、沒鎖定，會被蓋掉'],
      checkLabel: '我了解 2 場已調整的會被蓋掉',
      confirmLabel: '重新產生',
      onConfirm,
      onClose: vi.fn(),
    }));

    const confirmBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '重新產生')!;
    const checkbox = el.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(confirmBtn.disabled).toBe(true);

    act(() => { checkbox.click(); });
    expect(confirmBtn.disabled).toBe(false);

    act(() => { confirmBtn.click(); });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

describe('DivisionBoard allocation clearing protection', () => {
  const baseProps = {
    tournamentId: 't1',
    revision: 3,
    courts: [
      { id: 'c1', courtNo: 1, name: null },
      { id: 'c2', courtNo: 2, name: null },
    ],
    days: [{ id: 'd1', dayOrder: 1, date: '2026-12-12', startMinute: 480, endMinute: 1020, breaks: [] }],
    divisions: [{
      id: 'div1',
      divisionOrder: 1,
      name: '全齡組',
      courtNos: [1, 2],
      dayIndexes: [0],
      dayWindows: [],
    }],
    teamCounts: { div1: 12 },
    formatSummaries: { div1: '分組循環 → 單敗淘汰' },
    isPublished: false,
  };

  it('saves directly without confirmation when unstartedMatchCounts is 0', async () => {
    mocks.replaceDivisionResources.mockResolvedValue({ error: null, savedAt: 1, revision: 4, notice: '已儲存組別資源。' });
    const el = mount(createElement(DivisionBoard, {
      ...baseProps,
      unstartedMatchCounts: { div1: 0 },
    }));

    const court2 = el.querySelector<HTMLButtonElement>('button[aria-label="場地 2"]')!;
    await act(async () => { court2.click(); });

    expect(el.textContent).not.toContain('清除並修改');
    expect(mocks.replaceDivisionResources).toHaveBeenCalledTimes(1);
  });

  it('shows pending notice when clearable > 0, preserves draft on cancel, and saves on confirm', async () => {
    mocks.replaceDivisionResources.mockResolvedValue({
      error: null,
      savedAt: 2,
      revision: 4,
      notice: '已儲存；已清除 55 場尚未開始的賽程，請重新產生。',
    });
    const el = mount(createElement(DivisionBoard, {
      ...baseProps,
      unstartedMatchCounts: { div1: 55 },
    }));

    const court2 = el.querySelector<HTMLButtonElement>('button[aria-label="場地 2"]')!;
    act(() => { court2.click(); });

    expect(mocks.replaceDivisionResources).not.toHaveBeenCalled();
    expect(el.textContent).toContain('有修改尚未儲存');
    expect(court2.getAttribute('aria-pressed')).toBe('false');

    const confirmSaveBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '確認並儲存')!;
    act(() => { confirmSaveBtn.click(); });

    expect(el.textContent).toContain('修改全齡組的場地');
    expect(el.textContent).toContain('55 場全齡組的賽程會清除');

    const cancelBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '取消')!;
    act(() => { cancelBtn.click(); });
    expect(mocks.replaceDivisionResources).not.toHaveBeenCalled();
    expect(court2.getAttribute('aria-pressed')).toBe('false');
    expect(el.textContent).toContain('有修改尚未儲存');

    const confirmSaveAgain = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '確認並儲存')!;
    act(() => { confirmSaveAgain.click(); });
    const confirmBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '清除並修改')!;
    await act(async () => { confirmBtn.click(); });
    expect(mocks.replaceDivisionResources).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain('已清除 55 場尚未開始的賽程');
  });
});

describe('GeneratePanel CF2 confirmation gate', () => {
  const readiness: GenerateReadinessView = {
    divisions: [{
      id: 'd1',
      name: '公開組',
      ready: true,
      teamCount: 16,
      stageCount: 2,
      stageSummary: '分組循環 → 單敗淘汰',
      courtNos: [1, 2],
      checks: [],
      fit: {
        state: 'fits',
        summary: {
          divisionId: 'd1',
          matchCount: 47,
          courtsUsed: 2,
          stages: [],
          start: { dayIndex: 0, minute: 480 },
          end: { dayIndex: 0, minute: 900 },
        },
        closingMinute: 1020,
      },
      generation: { state: 'generated', partial: false, checksFailed: false },
    }],
    readyCount: 1,
    total: 1,
    temporaryDraw: false,
    courtSharing: {
      policy: LEGACY_COURT_SHARING,
      sharesCourts: false,
      comparison: null,
      fillFallback: null,
    },
  };

  it('requires checkbox when adjustedMatchCount > 0 and does not run when cancelled', async () => {
    mocks.generateDivisionSchedules.mockResolvedValue({
      error: null, savedAt: 1, warnings: [], matchCount: 47, generatedDivisionIds: ['d1'], renumbered: false, unplaced: [], blockedLockedMatches: [],
    });

    const el = mount(createElement(GeneratePanel, {
      tournamentId: 't1',
      blockedReason: null,
      overview: specimen('one-confirm-2').overview,
      selectedId: '1',
      revision: 1,
      isPublished: false,
      totalMatchCount: 129,
      readiness,
      editCounts: {
        all: { lockedMatchCount: 8, adjustedMatchCount: 2, adjustedUnlockedCount: 2 },
        byDivision: { '1': { lockedMatchCount: 8, adjustedMatchCount: 2, adjustedUnlockedCount: 2 } },
      },
    }));

    const trigger = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '重新產生公開組')!;
    act(() => { trigger.click(); });

    expect(el.textContent).not.toContain('強度 2 · 勾選確認');
    expect(el.textContent).toContain('2 場已調整、沒鎖定，會被蓋掉');
    expect(el.textContent).toContain('8 場已鎖定，不動');

    const dialog = el.querySelector<HTMLElement>('[role="dialog"]')!;
    const confirmBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '重新產生')!;
    expect(confirmBtn.disabled).toBe(true);

    const cancelBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '取消')!;
    act(() => { cancelBtn.click(); });
    expect(mocks.generateDivisionSchedules).not.toHaveBeenCalled();

    act(() => { trigger.click(); });
    const reopenDialog = el.querySelector<HTMLElement>('[role="dialog"]')!;
    const checkbox = reopenDialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const confirmAfterCheck = [...reopenDialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '重新產生')!;
    act(() => { checkbox.click(); });
    expect(confirmAfterCheck.disabled).toBe(false);
    await act(async () => { confirmAfterCheck.click(); });
    expect(mocks.generateDivisionSchedules).toHaveBeenCalledTimes(1);
  });
});

describe('StagePlanEditor autosave confirmation sheet (494)', () => {
  it('opens variant="sheet" confirmation with cleared match and draw impacts on needs_confirmation', async () => {
    vi.useFakeTimers();
    try {
      const rrConfig = defaultStageConfig('round_robin');
      rrConfig.groupCount = 2;
      rrConfig.groupMethod = 'random';
      rrConfig.sameUnit = 'separate';
      rrConfig.advanceCount = 4;

      const s1Id = '10000000-0000-4000-8000-000000000001';
      const s2Id = '10000000-0000-4000-8000-000000000002';
      const seConfig = defaultStageConfig('single_elim');
      const impact = { revision: 1, clearedMatchCount: 9, clearedDrawStageIds: [s1Id] };
      const autosaveAction = vi
        .fn()
        .mockResolvedValueOnce({ status: 'needs_confirmation' as const, impact })
        .mockResolvedValueOnce({
          status: 'saved' as const,
          baseline: {
            revision: 2,
            stages: [{ id: s2Id, order: 1, name: '淘汰賽', format: 'single_elim', config: seConfig }],
            matchCount: 0,
            currentDraws: [],
            rosterCount: 8,
          },
          clearedMatchCount: 9,
          clearedDrawStageIds: [s1Id],
        });

      const el = mount(createElement(StagePlanEditor, {
        tournamentId: '00000000-0000-4000-8000-000000000001',
        divisionId: '00000000-0000-4000-8000-000000000002',
        divisionName: '公開組',
        rosterCount: 8,
        expectedRevision: 1,
        baseline: {
          revision: 1,
          stages: [
            { id: s1Id, order: 1, name: '預賽', format: 'round_robin', config: rrConfig },
            { id: s2Id, order: 2, name: '決賽', format: 'single_elim', config: seConfig },
          ],
          matchCount: 9,
          currentDraws: [{ stageId: s1Id, version: 1 }],
          rosterCount: 8,
        },
        autosaveAction,
        initialStages: [
          { clientKey: s1Id, existingStageId: s1Id, name: '預賽', config: rrConfig },
          { clientKey: s2Id, existingStageId: s2Id, name: '決賽', config: seConfig },
        ],
        locked: false,
        stageMatchCounts: { [s1Id]: 6, [s2Id]: 3 },
        currentDrawStageIds: [s1Id],
      }));

      const applyBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.textContent?.includes('套用賽制'),
      )!;
      act(() => { applyBtn.click(); });
      const fromTemplateItem = [...el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) =>
        b.textContent?.includes('更換範本'),
      )!;
      act(() => { fromTemplateItem.click(); });

      const presetBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.textContent?.includes('只有淘汰'),
      )!;
      act(() => { presetBtn.click(); });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });

      const dialog = el.querySelector<HTMLElement>('[role="dialog"]')!;
      expect(dialog).not.toBeNull();
      expect(dialog.style.width).toBe(`${440}px`);
      expect(dialog.style.boxShadow).toBe('var(--shadow-surface-lg)');
      expect(dialog.textContent).not.toContain('強度 1 · 一般確認');
      expect(dialog.textContent).toContain('影響說明');
      expect(dialog.textContent).toContain('會清除目前的抽籤（預賽）');
      expect(dialog.textContent).toContain('會清除 公開組 目前的 9 場賽程');
      const checkbox = dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(checkbox.labels?.[0].textContent).toBe('我了解會清除上述 9 場，修改後要到「產生賽程」重新產生');

      const confirmBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '清除並修改')!;
      expect(confirmBtn.disabled).toBe(true);
      act(() => { checkbox.click(); });
      expect(confirmBtn.disabled).toBe(false);
      await act(async () => { confirmBtn.click(); });

      expect(autosaveAction).toHaveBeenCalledTimes(2);
      expect(autosaveAction.mock.calls[1][0]).toMatchObject({ confirm: impact });
    } finally {
      vi.useRealTimers();
    }
  });
});
