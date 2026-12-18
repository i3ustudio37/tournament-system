// @vitest-environment jsdom
import { act, createElement, type AnchorHTMLAttributes } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CourtRow, SortableChapterRow } from '@/ds';
import { GeneratePanel } from '@/app/(app)/t/[id]/GeneratePanel';
import { specimen } from '@/app/style-check/organizer-v2/schedule-step/fixtures';
import { FlowNavigation } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import { PublishControls } from '@/app/(app)/t/[id]/publish/PublishControls';
import { TournamentUnitsFields } from '@/app/(app)/t/[id]/TournamentUnitsFields';
import { CopyFromPreviousDialog } from '@/app/(app)/t/[id]/rules/CopyFromPreviousDialog';
import { SettingsCourtsStep } from '@/app/(app)/t/[id]/settings/SettingsCourtsStep';
import { SettingsDaysStep } from '@/app/(app)/t/[id]/settings/SettingsDaysStep';
import { SettingsRegistrationStep } from '@/app/(app)/t/[id]/settings/SettingsRegistrationStep';
import { SettingsRulesStep } from '@/app/(app)/t/[id]/settings/SettingsRulesStep';
import { buildOrganizerFlow, type OrganizerFlowSnapshot } from './organizer-flow';
import { createDefaultRulesDocument } from './rules/model';
import {
  formatCourtsRailSummary,
  formatDaysRailSummary,
  formatSettingsDayDate,
  isBasicComplete,
  isCourtsComplete,
  isDaysComplete,
  isRegistrationComplete,
  isRulesComplete,
  isUnitsComplete,
  nextTargetForSettingsSubStep,
  resolveSettingsSubStep,
} from './settings-steps';
import { LEGACY_COURT_SHARING } from './tournaments/court-sharing';
import type { PublishOverview } from './tournaments/publication-overview';
import type { TournamentUnits } from './tournaments/units';

const EMPTY_TOURNAMENT_UNITS: TournamentUnits = {};

const actionMocks = vi.hoisted(() => ({
  saveRegistration: vi.fn(),
  addCourts: vi.fn(),
  renameCourt: vi.fn(),
  deleteCourt: vi.fn(),
  addEventDay: vi.fn(),
  editEventDay: vi.fn(),
  deleteEventDay: vi.fn(),
  listCopySources: vi.fn(),
  loadCopySource: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) =>
    createElement('a', props, children),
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
  generateAllDivisionsV2: vi.fn(), regenerateAllDivisionsV2: vi.fn(), generateOneDivisionV2: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  applyStagePlan: vi.fn(),
  generateDivisionSchedules: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/generate-actions', () => ({
  analyzeScheduleFit: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/resource-actions', () => ({
  replaceDivisionResources: vi.fn(),
  addCourts: actionMocks.addCourts,
  renameCourt: actionMocks.renameCourt,
  deleteCourt: actionMocks.deleteCourt,
  addEventDay: actionMocks.addEventDay,
  editEventDay: actionMocks.editEventDay,
  deleteEventDay: actionMocks.deleteEventDay,
}));
vi.mock('@/app/(app)/t/[id]/registration-actions', () => ({
  saveRegistration: actionMocks.saveRegistration,
}));
vi.mock('@/app/(app)/t/[id]/rules/actions', () => ({
  listCopySources: actionMocks.listCopySources,
  loadCopySource: actionMocks.loadCopySource,
  saveRules: vi.fn(),
  setRulesPublicAction: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/publish/actions', () => ({
  publishTournament: vi.fn(),
  cancelTournament: vi.fn(),
  renameTournamentSlug: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/actions', () => ({
  updateTournament: vi.fn(),
}));

function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const BASE_SNAPSHOT: OrganizerFlowSnapshot = {
  tournamentId: 'test',
  isPublic: false,
  eventDayCount: 2,
  courtCount: 8,
  matchCount: 0,
  completedMatchCount: 0,
  divisions: [],
};

describe('settings-steps completion & defaults', () => {
  it('checks required and optional sub-step completion predicates', () => {
    expect(isBasicComplete('')).toBe(false);
    expect(isBasicComplete('   ')).toBe(false);
    expect(isBasicComplete('星芽盃')).toBe(true);

    expect(isDaysComplete(0)).toBe(false);
    expect(isDaysComplete(2)).toBe(true);

    expect(isCourtsComplete(0)).toBe(false);
    expect(isCourtsComplete(4)).toBe(true);

    expect(isUnitsComplete(EMPTY_TOURNAMENT_UNITS)).toBe(false);
    expect(isUnitsComplete({ ...EMPTY_TOURNAMENT_UNITS, host: ['海松處所'] })).toBe(true);

    expect(isRegistrationComplete(null, null)).toBe(false);
    expect(isRegistrationComplete({ deadline: null, url: null, entryFee: '600', contacts: [] }, null)).toBe(true);
    expect(isRegistrationComplete(null, [{ minTeams: 8, places: 3 }])).toBe(true);

    const blankDoc = createDefaultRulesDocument();
    expect(isRulesComplete(null, null)).toBe(false);
    expect(isRulesComplete(blankDoc, null)).toBe(false);
    expect(isRulesComplete(blankDoc, '2026-11-20T00:00:00Z')).toBe(true);

    const editedDoc = {
      ...blankDoc,
      sections: blankDoc.sections.map((section, index) => (index === 0 ? { ...section, body: '推廣法式滾球' } : section)),
    };
    expect(isRulesComplete(editedDoc, null)).toBe(true);
  });

  it('picks explicit sub-step if valid, else first incomplete required step, else basic', () => {
    expect(resolveSettingsSubStep('rules', { basic: false, days: false, courts: false })).toBe('rules');
    expect(resolveSettingsSubStep(['courts'], { basic: false, days: true, courts: true })).toBe('courts');
    expect(resolveSettingsSubStep('unknown', { basic: false, days: true, courts: true })).toBe('basic');
    expect(resolveSettingsSubStep(undefined, { basic: true, days: false, courts: true })).toBe('days');
    expect(resolveSettingsSubStep(undefined, { basic: true, days: true, courts: false })).toBe('courts');
    expect(resolveSettingsSubStep(undefined, { basic: true, days: true, courts: true })).toBe('basic');
  });

  it('formats day dates and rail summaries concisely', () => {
    expect(formatSettingsDayDate('2026-12-12')).toBe('2026/12/12（六）');
    expect(
      formatDaysRailSummary([
        {
          id: 'd1',
          dayOrder: 1,
          date: '2026-12-12',
          startMinute: 480,
          endMinute: 1080,
          breaks: [{ startMinute: 720, durationMinutes: 60, label: '午休' }],
        },
        {
          id: 'd2',
          dayOrder: 2,
          date: '2026-12-13',
          startMinute: 480,
          endMinute: 1020,
          breaks: [],
        },
      ]),
    ).toBe('12/12、12/13 · 午休 12:00–13:00');
    expect(
      formatCourtsRailSummary(
        Array.from({ length: 8 }, (_, index) => ({ id: `c${index + 1}`, courtNo: index + 1, name: `場地 ${index + 1}` })),
      ),
    ).toBe('場地 1–8');
    expect(nextTargetForSettingsSubStep('t1', 'courts')).toEqual({
      primary: { href: '/t/t1?step=divisions', label: '組別' },
      secondary: { href: '/t/t1?step=resources&sub=units', label: '賽事單位' },
    });
    expect(nextTargetForSettingsSubStep('t1', 'rules').primary).toEqual({ href: '/t/t1?step=resources&sub=intro', label: '落地頁' });
    expect(nextTargetForSettingsSubStep('t1', 'intro').primary).toEqual({ href: '/t/t1?step=divisions', label: '組別' });
  });
});

describe('Step 1 flow progress & default-off props invariance', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('reports X / 3 項 when hasTournamentName is set and keeps steps 2..6 identical', () => {
    const legacy = buildOrganizerFlow(BASE_SNAPSHOT, null);
    const partial = buildOrganizerFlow({ ...BASE_SNAPSHOT, courtCount: 0, hasTournamentName: true }, null);
    const complete = buildOrganizerFlow({ ...BASE_SNAPSHOT, hasTournamentName: true }, null);

    expect(legacy[0]?.completed).toBe(true);
    expect(partial[0]).toMatchObject({
      key: 'resources',
      completed: false,
      doneCount: 2,
      totalCount: 3,
      countUnit: '項',
      status: '2／3 項',
    });
    expect(complete[0]).toMatchObject({
      key: 'resources',
      completed: true,
      doneCount: 3,
      totalCount: 3,
      countUnit: '項',
    });
    expect(partial.slice(1)).toEqual(legacy.slice(1));
    expect(complete.slice(1)).toEqual(legacy.slice(1));
  });

  it('renders 2／3 項 in FlowNavigation when incomplete and 已完成 when complete', async () => {
    const partialSteps = buildOrganizerFlow({ ...BASE_SNAPSHOT, courtCount: 0, hasTournamentName: true }, null);
    await act(async () =>
      root.render(createElement(FlowNavigation, { steps: partialSteps, active: 'resources', onBlocked: () => {} })),
    );
    expect(host.textContent).toContain('2／3 項');

    const completeSteps = buildOrganizerFlow({ ...BASE_SNAPSHOT, hasTournamentName: true }, null);
    await act(async () =>
      root.render(createElement(FlowNavigation, { steps: completeSteps, active: 'resources', onBlocked: () => {} })),
    );
    expect(host.textContent).toContain('已完成');
    expect(host.textContent).not.toContain('3／3 項');
  });

  it('shows the publish directory switch when the setting is readable and preserves GeneratePanel defaults', async () => {
    const baseOverview: PublishOverview = {
      bracketHref: '/t/test?step=generate&d=1&view=bracket',
      isPublished: false,
      publishedAt: null,
      publicSlug: 'moon',
      divisionCount: 1,
      matchCount: 1,
      playableMatchCount: 1,
      eventDateLabel: '12/12',
      conflictCount: 0,
      unplacedMatchCount: 0,
      scoredMatchCount: 0,
      progress: { total: 1, done: 0, playing: 0, donePercent: 0, playingPercent: 0 },
      divisionMatchCounts: [],
      divisions: [{ id: 'd1', name: '公開組', teamCount: 4 }],
      checklist: { ready: true, passed: 0, total: 0, items: [] },
    };
    const actions = { publish: vi.fn(), cancel: vi.fn(), renameSlug: vi.fn(), saveDirectory: vi.fn() };

    await act(async () =>
      root.render(
        createElement(PublishControls, {
          tournamentId: 'test',
          tournamentName: '2026 星芽盃',
          overview: baseOverview,
          listedInDirectory: null,
          ...actions,
        }),
      ),
    );
    expect(host.textContent).not.toContain('賽事列表');

    await act(async () =>
      root.render(
        createElement(PublishControls, {
          tournamentId: 'test',
          tournamentName: '2026 星芽盃',
          overview: baseOverview,
          listedInDirectory: true,
          ...actions,
        }),
      ),
    );
    expect(host.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');

    const readiness = {
      divisions: [
        {
          id: 'd1',
          name: '公開組',
          ready: true,
          teamCount: 4,
          stageCount: 1,
          stageSummary: '單敗',
          courtNos: [1],
          checks: [],
          fit: { state: 'waiting' as const },
          generation: { state: 'ready' as const, partial: false, checksFailed: false },
        },
      ],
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

    await act(async () =>
      root.render(
        createElement(GeneratePanel, {
          tournamentId: 'test',
          blockedReason: null,
          overview: specimen('all').overview,
          selectedId: null,
          totalMatchCount: 0,
          editCounts: { all: { lockedMatchCount: 0, adjustedMatchCount: 0, adjustedUnlockedCount: 0 }, byDivision: {} },
          revision: 1,
          isPublished: false,
          readiness,
        }),
      ),
    );
    expect(host.textContent).not.toContain('自訂政策測試標記');
    const legacyEditHref = [...host.querySelectorAll('a')].find((a) => a.textContent === '修改')?.getAttribute('href');
    expect(legacyEditHref).toBe('/t/test?step=resources');

    await act(async () =>
      root.render(
        createElement(GeneratePanel, {
          tournamentId: 'test',
          blockedReason: null,
          overview: specimen('all').overview,
          selectedId: null,
          totalMatchCount: 0,
          editCounts: { all: { lockedMatchCount: 0, adjustedMatchCount: 0, adjustedUnlockedCount: 0 }, byDivision: {} },
          revision: 1,
          isPublished: false,
          readiness,
          schedulePolicy: createElement('div', null, '自訂政策測試標記'),
        }),
      ),
    );
    expect(host.textContent).toContain('自訂政策測試標記');
    const anchorEditHref = [...host.querySelectorAll('a')].find((a) => a.textContent === '修改')?.getAttribute('href');
    expect(anchorEditHref).toBe('/t/test?step=resources');
    expect(host.querySelector('#schedule-policy')).toBeTruthy();
  });

  it.each([true, false])('shows the contact disclosure only when registration is public (%s)', async (registrationPublic) => {
    await act(async () => root.render(createElement(SettingsRegistrationStep, {
      tournamentId: 'test', revision: 1, registration: null, awardRule: null,
      registrationPublic, awardsPublic: false,
    })));
    const contactLabel = [...host.querySelectorAll('span')].find((node) => node.textContent === '聯絡人');
    expect(contactLabel?.parentElement?.textContent?.includes('會顯示在公開頁')).toBe(registrationPublic);
  });

  it('validates and saves all fields in SettingsRegistrationStep without false shape errors', async () => {
    actionMocks.saveRegistration.mockReset();
    actionMocks.saveRegistration.mockResolvedValue({ ok: true, revision: 2, savedAt: 1 });
    const statuses: string[] = [];

    await act(async () =>
      root.render(
        createElement(SettingsRegistrationStep, {
          tournamentId: 'test',
          revision: 1,
          registration: null,
          awardRule: null,
          registrationPublic: false,
          awardsPublic: false,
          onStatusChange: (phase) => statuses.push(phase),
        }),
      ),
    );

    const form = host.querySelector('form')!;
    const deadline = host.querySelector<HTMLInputElement>('#settings-reg-deadline')!;
    const fee = host.querySelector<HTMLInputElement>('#settings-reg-fee')!;
    const url = host.querySelector<HTMLInputElement>('#settings-reg-url')!;
    await act(async () => {
      setInputValue(deadline, '2026-12-01');
      setInputValue(fee, '每隊 600 元');
      setInputValue(url, 'https://example.com/reg');
    });

    const addContactBtn = [...host.querySelectorAll('button')].find((btn) => btn.textContent?.includes('新增聯絡人'))!;
    await act(async () => addContactBtn.click());
    await act(async () => {
      setInputValue(host.querySelector<HTMLInputElement>('#settings-reg-contact-0-name')!, '風松君');
      setInputValue(host.querySelector<HTMLInputElement>('#settings-reg-contact-0-phone')!, '0912345678');
      setInputValue(host.querySelector<HTMLInputElement>('#settings-reg-contact-0-email')!, 'a@example.com');
    });

    const addAwardBtn = [...host.querySelectorAll('button')].find((btn) => btn.textContent?.includes('新增一級'))!;
    await act(async () => addAwardBtn.click());
    await act(async () => {
      const minInput = host.querySelector<HTMLInputElement>('input[aria-label="第 1 級參賽隊數"]')!;
      const placesInput = host.querySelector<HTMLInputElement>('input[aria-label="第 1 級取前幾名"]')!;
      setInputValue(minInput, '6');
      setInputValue(placesInput, '2');
    });

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(actionMocks.saveRegistration).toHaveBeenCalledTimes(1);
    expect(actionMocks.saveRegistration).toHaveBeenCalledWith('test', 1, {
      opensAt: null,
      opensImmediately: false,
      closesAt: '2026-12-01T23:59',
      url: 'https://example.com/reg',
      entryFee: '每隊 600 元',
      contacts: [{ name: '風松君', phone: '0912345678', email: 'a@example.com' }],
      awardRule: [{ minTeams: 6, places: 2 }],
    });
    expect(host.textContent).not.toContain('報名資訊格式不正確');
    expect(statuses.at(-1)).toBe('saved');
  });

  it('keeps court name editable when published and reports cleared match count on court delete', async () => {
    actionMocks.renameCourt.mockReset();
    actionMocks.renameCourt.mockResolvedValue({ error: null, savedAt: 2, savedName: '主場地 A' });
    actionMocks.deleteCourt.mockReset();
    actionMocks.deleteCourt.mockResolvedValue({
      error: null,
      savedAt: 3,
      notice: '已刪除場地 1。 已清除 5 場尚未開始的賽程，請重新產生。',
    });
    const events: Array<{ phase: string; notice?: string | null }> = [];

    await act(async () =>
      root.render(
        createElement(SettingsCourtsStep, {
          tournamentId: 'test',
          revision: 1,
          courts: [{ id: 'c1', courtNo: 1, name: '場地 1' }],
          isPublished: true,
          unstartedMatchCount: 5,
          onStatusChange: (phase, notice) => events.push({ phase, notice }),
        }),
      ),
    );

    const courtInput = host.querySelector<HTMLInputElement>('#settings-court-c1')!;
    const deleteBtn = host.querySelector<HTMLButtonElement>('button[aria-label*="刪除場地 1"]')!;
    const addSubmit = [...host.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find((b) =>
      b.textContent?.includes('新增場地'),
    )!;
    expect(courtInput.disabled).toBe(false);
    expect(deleteBtn.disabled).toBe(true);
    expect(addSubmit.disabled).toBe(true);

    await act(async () => {
      courtInput.focus();
      setInputValue(courtInput, '主場地 A');
      courtInput.blur();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(actionMocks.renameCourt).toHaveBeenCalledTimes(1);

    await act(async () =>
      root.render(
        createElement(SettingsCourtsStep, {
          tournamentId: 'test',
          revision: 1,
          courts: [{ id: 'c1', courtNo: 1, name: '場地 1' }],
          isPublished: false,
          unstartedMatchCount: 5,
          onStatusChange: (phase, notice) => events.push({ phase, notice }),
        }),
      ),
    );

    const enabledDeleteBtn = host.querySelector<HTMLButtonElement>('button[aria-label*="刪除場地 1"]')!;
    await act(async () => enabledDeleteBtn.click());
    const confirmDeleteBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === '刪除場地',
    )!;
    expect(confirmDeleteBtn).toBeTruthy();
    await act(async () => confirmDeleteBtn.click());
    expect(actionMocks.deleteCourt).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.phase === 'saved' && e.notice === '已清除 5 場尚未開始的賽程')).toBe(true);
  });

  it.each([0, 2])('shows the tournament lock count in all resource clear confirmations (%i locked)', async (lockedMatchCount) => {
    const props = { tournamentId: 'test', revision: 1, isPublished: false, unstartedMatchCount: 5, lockedMatchCount };
    const day = { id: 'd1', dayOrder: 1, date: '2026-12-12', startMinute: 480, endMinute: 1080, breaks: [] };
    const dialog = () => document.body.querySelector('[role="dialog"]')!;
    const checkAndCancel = async () => {
      expect(dialog()).toBeTruthy();
      expect(dialog().textContent?.includes('已鎖定 2 場')).toBe(lockedMatchCount > 0);
      const cancel = [...dialog().querySelectorAll('button')].find(button => button.textContent?.trim() === '取消')!;
      await act(async () => cancel.click());
    };

    await act(async () => root.render(createElement(SettingsDaysStep, { ...props, days: [day], nextDate: '2026-12-13' })));
    const start = host.querySelector<HTMLInputElement>('#settings-day-d1-start')!;
    await act(async () => setInputValue(start, '09:00'));
    await act(async () => start.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await checkAndCancel();
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="刪除第 1 天"]')!.click());
    await checkAndCancel();

    await act(async () => root.render(createElement(SettingsCourtsStep, {
      ...props, courts: [{ id: 'c1', courtNo: 1, name: '場地 1' }],
    })));
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="刪除場地 1"]')!.click());
    await checkAndCancel();
  });

  it('keeps edited day draft with pending confirm notice when confirm dialog is canceled', async () => {
    actionMocks.editEventDay.mockReset();
    await act(async () =>
      root.render(
        createElement(SettingsDaysStep, {
          tournamentId: 'test',
          revision: 1,
          days: [
            {
              id: 'd1',
              dayOrder: 1,
              date: '2026-12-12',
              startMinute: 480,
              endMinute: 1080,
              breaks: [],
            },
          ],
          nextDate: '2026-12-13',
          isPublished: false,
          unstartedMatchCount: 3,
        }),
      ),
    );

    const startInput = host.querySelector<HTMLInputElement>('#settings-day-d1-start')!;
    const form = startInput.closest('form')!;
    await act(async () => {
      setInputValue(startInput, '09:00');
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    const cancelBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === '取消',
    )!;
    expect(cancelBtn).toBeTruthy();
    await act(async () => cancelBtn.click());

    expect(startInput.value).toBe('09:00');
    expect([...host.querySelectorAll('[data-f6-day-row] button')].map((button) => button.textContent?.trim()))
      .toEqual(['捨棄修改', '確認並儲存']);
    expect(host.textContent).toContain('有修改尚未儲存');
    expect(host.textContent).toContain('確認並儲存');
    expect(actionMocks.editEventDay).not.toHaveBeenCalled();
  });

  const resourceConflict = '資料剛剛被其他分頁更新，請重新整理後再試一次。';

  function resourceWrites() {
    let serverRevision = 7;
    const write = (_previous: unknown, data: FormData) => {
      if (data.get('revision') !== String(serverRevision)) {
        return { error: resourceConflict, savedAt: null };
      }
      return { error: null, savedAt: 1780000000000, revision: ++serverRevision };
    };
    actionMocks.editEventDay.mockReset().mockImplementation(write);
    actionMocks.deleteEventDay.mockReset().mockImplementation(write);
    actionMocks.deleteCourt.mockReset().mockImplementation(write);
    return { write, externalWrite: () => { serverRevision += 1; } };
  }

  async function renderTwoDays(onStatusChange?: (phase: string) => void, revision = 7, firstDayEnd = 1080) {
    await act(async () =>
      root.render(
        createElement(SettingsDaysStep, {
          tournamentId: 'test',
          revision,
          days: [1, 2].map((dayOrder) => ({
            id: `d${dayOrder}`, dayOrder,
            date: `2026-12-${11 + dayOrder}`, startMinute: 540,
            endMinute: dayOrder === 1 ? firstDayEnd : 1080, breaks: [],
          })),
          nextDate: '2026-12-14',
          isPublished: false,
          unstartedMatchCount: 0,
          onStatusChange,
        }),
      ),
    );
  }

  async function editDayTime(day: number, field: 'start' | 'end', value: string) {
    const input = host.querySelector<HTMLInputElement>(`#settings-day-d${day}-${field}`)!;
    await act(async () => setInputValue(input, value));
    await act(async () => input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  }

  async function confirmResourceDeletion(rowLabel: string, confirmLabel: string) {
    const remove = host.querySelector<HTMLButtonElement>(`button[aria-label^="${rowLabel}"]`);
    expect(remove).toBeTruthy();
    await act(async () => remove!.click());
    const confirm = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.trim() === confirmLabel,
    )!;
    await act(async () => confirm.click());
  }

  function deletionDialog() {
    return document.body.querySelector('[role="dialog"]');
  }

  function holdResponse() {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    return { held, release };
  }

  it.each([1, 2])('saves day 1 then day %i before fresh server props arrive', async (secondDay) => {
    resourceWrites();
    const phases: string[] = [];
    await renderTwoDays((phase) => phases.push(phase));

    await editDayTime(1, 'end', '21:00');
    expect(phases.at(-1)).toBe('saved');
    await editDayTime(secondDay, 'start', '10:00');

    expect(actionMocks.editEventDay.mock.calls.map(([, data]) => data.get('revision'))).toEqual(['7', '8']);
    expect(actionMocks.editEventDay.mock.calls[1][1].get('end')).toBe(secondDay === 1 ? '21:00' : '18:00');
    expect(phases.at(-1)).toBe('saved');
  });

  function holdFirstDayResponse() {
    const { write, externalWrite } = resourceWrites();
    const { held, release } = holdResponse();
    actionMocks.editEventDay.mockImplementationOnce(async (previous, data: FormData) => {
      const result = write(previous, data);
      await held;
      return result;
    });
    return { release, externalWrite };
  }

  it.each([1, 2])('saves the pending edit on day %i after the first response and updated server props', async (secondDay) => {
    const { release } = holdFirstDayResponse();
    await renderTwoDays();
    await editDayTime(1, 'end', '21:00');
    await editDayTime(secondDay, 'start', '10:00');
    expect(actionMocks.editEventDay).toHaveBeenCalledTimes(1);

    await renderTwoDays(undefined, 8, 1260);
    expect(host.querySelector<HTMLInputElement>(`#settings-day-d${secondDay}-start`)?.value).toBe('10:00');
    await act(async () => release());

    expect(actionMocks.editEventDay.mock.calls.map(([, data]) => data.get('revision'))).toEqual(['7', '8']);
    expect(actionMocks.editEventDay.mock.calls[1][1].get('start')).toBe('10:00');
    expect(actionMocks.editEventDay.mock.calls[1][1].get('end')).toBe(secondDay === 1 ? '21:00' : '18:00');
  });

  it('preserves a queued draft and the conflict when a different tab writes before it', async () => {
    const { release, externalWrite } = holdFirstDayResponse();
    await renderTwoDays();
    await editDayTime(1, 'end', '21:00');
    await editDayTime(2, 'start', '10:00');
    externalWrite();
    await renderTwoDays(undefined, 9, 1260);
    await act(async () => release());

    expect(actionMocks.editEventDay.mock.calls.map(([, data]) => data.get('revision'))).toEqual(['7', '8']);
    expect(host.textContent).toContain(resourceConflict);
    expect(host.querySelector<HTMLInputElement>('#settings-day-d2-start')?.value).toBe('10:00');
  });

  it('shows the existing conflict after another tab writes before a day edit', async () => {
    const { externalWrite } = resourceWrites();
    await renderTwoDays();
    await editDayTime(1, 'end', '21:00');
    externalWrite();
    await editDayTime(2, 'start', '10:00');

    expect(host.textContent).toContain(resourceConflict);
  });

  it('inserts two ordered dates before fresh server props arrive', async () => {
    actionMocks.addEventDay.mockReset().mockImplementation((_previous, data: FormData) => {
      const revision = Number(data.get('revision'));
      return { error: null, savedAt: 1780000000000, revision: revision + 1 };
    });
    const phases: string[] = [];
    await renderTwoDays((phase) => phases.push(phase));

    for (let iteration = 0; iteration < 2; iteration += 1) {
      const open = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) => button.textContent === '新增比賽日',
      )!;
      await act(async () => open.click());
      const input = host.querySelector<HTMLInputElement>('#settings-new-day-start')!;
      await act(async () => input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
      expect(phases.at(-1)).toBe('saved');
    }

    expect(actionMocks.addEventDay).toHaveBeenCalledTimes(2);
    expect(actionMocks.addEventDay.mock.calls.map(([, data]) => [data.get('revision'), data.get('date')]))
      .toEqual([['7', '2026-12-14'], ['8', '2026-12-15']]);
  });

  it('edits a day and deletes the last day before fresh server props arrive', async () => {
    resourceWrites();
    const phases: string[] = [];
    await renderTwoDays((phase) => phases.push(phase));

    await editDayTime(1, 'end', '21:00');
    await confirmResourceDeletion('刪除第 2 天', '刪除比賽日');

    expect(actionMocks.deleteEventDay.mock.calls[0][1].get('revision')).toBe('8');
    expect(phases.at(-1)).toBe('saved');
  });

  it('waits for a day edit response before deleting the last day', async () => {
    const { release } = holdFirstDayResponse();
    await renderTwoDays();
    await editDayTime(1, 'end', '21:00');
    await confirmResourceDeletion('刪除第 2 天', '刪除比賽日');
    expect(actionMocks.deleteEventDay).not.toHaveBeenCalled();

    await act(async () => release());
    expect(actionMocks.deleteEventDay.mock.calls.map(([, data]) => data.get('revision'))).toEqual(['8']);
    expect(deletionDialog()).toBeNull();
    expect(host.querySelector('#settings-day-d2-end')).toBeNull();
  });

  it.each(['開始時間必須早於結束時間。', resourceConflict])(
    'keeps the day deletion confirmation when the preceding edit fails with %s',
    async (error) => {
      resourceWrites();
      const { held, release } = holdResponse();
      actionMocks.editEventDay.mockImplementationOnce(async () => {
        await held;
        return { error, savedAt: null };
      });
      await renderTwoDays();
      await editDayTime(1, 'end', '21:00');
      await confirmResourceDeletion('刪除第 2 天', '刪除比賽日');
      await act(async () => release());

      expect(actionMocks.deleteEventDay).not.toHaveBeenCalled();
      expect(deletionDialog()?.textContent).toContain(error);
      expect(host.querySelector('#settings-day-d2-end')).not.toBeNull();
    },
  );

  it('shows a genuine conflict without retrying a queued day deletion', async () => {
    const { release, externalWrite } = holdFirstDayResponse();
    await renderTwoDays();
    await editDayTime(1, 'end', '21:00');
    await confirmResourceDeletion('刪除第 2 天', '刪除比賽日');
    externalWrite();
    await renderTwoDays(undefined, 9, 1260);
    await act(async () => release());

    expect(actionMocks.deleteEventDay.mock.calls.map(([, data]) => data.get('revision'))).toEqual(['8']);
    expect(deletionDialog()?.textContent).toContain(resourceConflict);
    expect(host.querySelector('#settings-day-d2-end')).not.toBeNull();
  });

  it('deletes the last day and edits the remaining day before fresh server props arrive', async () => {
    resourceWrites();
    const phases: string[] = [];
    await renderTwoDays((phase) => phases.push(phase));

    await confirmResourceDeletion('刪除第 2 天', '刪除比賽日');
    await editDayTime(1, 'end', '21:00');

    expect(actionMocks.editEventDay.mock.calls[0][1].get('revision')).toBe('8');
    expect(phases.at(-1)).toBe('saved');
  });

  it('deletes the last day twice before fresh server props arrive', async () => {
    resourceWrites();
    await renderTwoDays();

    await confirmResourceDeletion('刪除第 2 天', '刪除比賽日');
    await confirmResourceDeletion('刪除第 1 天', '刪除比賽日');

    expect(actionMocks.deleteEventDay.mock.calls.map(([, data]) => data.get('revision'))).toEqual(['7', '8']);
    expect(host.querySelector('#settings-new-day-date')).not.toBeNull();
  });

  async function renderThreeCourts(onStatusChange?: (phase: string) => void) {
    await act(async () =>
      root.render(
        createElement(SettingsCourtsStep, {
          tournamentId: 'test',
          revision: 7,
          courts: [1, 2, 3].map((courtNo) => ({ id: `c${courtNo}`, courtNo, name: `場地 ${courtNo}` })),
          isPublished: false,
          unstartedMatchCount: 0,
          onStatusChange,
        }),
      ),
    );
  }

  async function renameFirstCourt() {
    const input = host.querySelector<HTMLInputElement>('#settings-court-c1')!;
    await act(async () => {
      input.focus();
      setInputValue(input, '主場地');
      input.blur();
    });
  }

  it.each(['rename', 'add', 'delete'] as const)('waits for a court %s before deleting another court', async (firstWrite) => {
    const { write, externalWrite } = resourceWrites();
    const { held, release } = holdResponse();
    await renderThreeCourts();
    if (firstWrite === 'rename') {
      actionMocks.renameCourt.mockReset().mockImplementationOnce(async () => {
        externalWrite();
        await held;
        return { error: null, savedName: '主場地' };
      });
      await renameFirstCourt();
      expect(actionMocks.renameCourt).toHaveBeenCalledTimes(1);
    } else if (firstWrite === 'add') {
      actionMocks.addCourts.mockReset().mockImplementationOnce(async () => {
        externalWrite();
        await held;
        return { error: null };
      });
      await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
      expect(actionMocks.addCourts).toHaveBeenCalledTimes(1);
    } else {
      actionMocks.deleteCourt.mockImplementationOnce(async (previous, data: FormData) => {
        const result = write(previous, data);
        await held;
        return result;
      });
      await confirmResourceDeletion('刪除場地 1', '刪除場地');
    }
    await confirmResourceDeletion('刪除場地 2', '刪除場地');
    expect(actionMocks.deleteCourt).toHaveBeenCalledTimes(firstWrite === 'delete' ? 1 : 0);

    await act(async () => release());
    expect(actionMocks.deleteCourt.mock.calls.at(-1)?.[1].get('revision')).toBe('8');
    expect(actionMocks.deleteCourt.mock.calls.at(-1)?.[1].get('courtId')).toBe('c2');
    expect(deletionDialog()).toBeNull();
    expect(host.querySelector('#settings-court-c2')).toBeNull();
  });

  it.each(['場地名稱不符。', resourceConflict])(
    'keeps the court deletion confirmation when its preceding rename fails with %s',
    async (error) => {
      resourceWrites();
      const { held, release } = holdResponse();
      actionMocks.renameCourt.mockReset().mockImplementationOnce(async () => {
        await held;
        return { error };
      });
      await renderThreeCourts();
      await renameFirstCourt();
      await confirmResourceDeletion('刪除場地 2', '刪除場地');
      await act(async () => release());

      expect(actionMocks.deleteCourt).not.toHaveBeenCalled();
      expect(deletionDialog()?.textContent).toContain(error);
      expect(host.querySelector('#settings-court-c2')).not.toBeNull();
    },
  );

  it('keeps a court when another tab advances its revision before a queued deletion', async () => {
    const { externalWrite } = resourceWrites();
    const { held, release } = holdResponse();
    actionMocks.renameCourt.mockReset().mockImplementationOnce(async () => {
      externalWrite();
      await held;
      return { error: null, savedName: '主場地' };
    });
    await renderThreeCourts();
    await renameFirstCourt();
    await confirmResourceDeletion('刪除場地 2', '刪除場地');
    externalWrite();
    await act(async () => release());

    expect(actionMocks.deleteCourt.mock.calls.map(([, data]) => data.get('revision'))).toEqual(['8']);
    expect(deletionDialog()?.textContent).toContain(resourceConflict);
    expect(host.querySelector('#settings-court-c2')).not.toBeNull();
  });

  it('deletes two courts before fresh server props arrive', async () => {
    resourceWrites();
    const phases: string[] = [];
    await renderThreeCourts((phase) => phases.push(phase));

    await confirmResourceDeletion('刪除場地 1', '刪除場地');
    await confirmResourceDeletion('刪除場地 1', '刪除場地');

    expect(actionMocks.deleteCourt.mock.calls.map(([, data]) => data.get('revision'))).toEqual(['7', '8']);
    expect(actionMocks.deleteCourt.mock.calls.map(([, data]) => data.get('courtId'))).toEqual(['c1', 'c2']);
    expect(phases.at(-1)).toBe('saved');
  });

  it('keeps CopyFromPreviousDialog legacy text by default and updates copy when autosave is true', async () => {
    actionMocks.listCopySources.mockReset();
    actionMocks.listCopySources.mockResolvedValue({
      ok: true,
      sources: [
        {
          id: 'prev-1',
          name: '2025 星光盃',
          eventDate: '2025-12-01',
          hasRules: true,
          deadlinePast: false,
          availability: {
            sectionsContent: { available: true },
            sectionsLayout: { available: true },
            registrationDeadline: { available: false, reason: '未填' },
            registrationUrl: { available: false, reason: '未填' },
            contacts: { available: false, reason: '未填' },
            entryFee: { available: false, reason: '未填' },
            awardRule: { available: false, reason: '未填' },
          },
        },
      ],
    });

    for (const autosave of [false, true]) {
      await act(async () =>
        root.render(
          createElement(CopyFromPreviousDialog, {
            open: true,
            tournamentId: 'test',
            ...(autosave ? { autosave: true } : {}),
            onClose: () => {},
            onApply: () => {},
          }),
        ),
      );

      await act(async () => Promise.resolve());
      const radio = document.body.querySelector<HTMLInputElement>('input[name="copy-source"]')!;
      await act(async () => radio.click());
      const nextBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === '下一步',
      )!;
      await act(async () => nextBtn.click());

      if (autosave) {
        expect(document.body.textContent).toContain('複製後會自動儲存。');
        expect(document.body.textContent).toContain('複製並套用');
      } else {
        expect(document.body.textContent).toContain('複製後要按「儲存」才會寫入。');
        expect(document.body.textContent).toContain('複製到草稿');
      }

      await act(async () => root.render(createElement('div')));
    }
  });

  it('renders G02 SortableChapterRow and G11 CourtRow interactions', async () => {
    const onSelect = vi.fn();
    const onToggleHidden = vi.fn();
    const onDelete = vi.fn();

    await act(async () =>
      root.render(
        createElement('div', null, [
          createElement(
            'ol',
            { key: 'list' },
            createElement(SortableChapterRow, {
              title: '1. 目的',
              note: '已隱藏',
              selected: true,
              hidden: true,
              eyeLabel: '顯示「目的」',
              onSelect,
              onToggleHidden,
            }),
          ),
          createElement(CourtRow, {
            key: 'court',
            courtNo: 1,
            value: '中央場',
            deleteLabel: '刪除場地 1',
            onChange: () => {},
            onDelete,
          }),
        ]),
      ),
    );

    const rowBtn = host.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')!;
    expect(rowBtn).toBeTruthy();
    await act(async () => rowBtn.click());
    expect(onSelect).toHaveBeenCalledTimes(1);

    const eyeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="顯示「目的」"]')!;
    await act(async () => eyeBtn.click());
    expect(onToggleHidden).toHaveBeenCalledTimes(1);

    const delBtn = host.querySelector<HTMLButtonElement>('button[aria-label="刪除場地 1"]')!;
    await act(async () => delBtn.click());
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('renders only the grip button when a SortableChapterRow has no select or visibility action', async () => {
    await act(async () => root.render(createElement('ol', null, createElement(SortableChapterRow, {
      title: '1. 甲隊',
      note: '大同',
      handleProps: { 'aria-label': '調整「甲隊」順序，可用上下方向鍵移動' },
    }))));

    const buttons = host.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('aria-label')).toBe('調整「甲隊」順序，可用上下方向鍵移動');
    expect(host.querySelector('[aria-pressed]')).toBeNull();
    expect(host.textContent).toBe('1. 甲隊大同');
  });

  it('preserves TournamentUnitsFields output when compact is omitted and hides intro when compact is true', () => {
    const legacyHtml = renderToStaticMarkup(createElement(TournamentUnitsFields, { units: EMPTY_TOURNAMENT_UNITS }));
    const explicitDefaultHtml = renderToStaticMarkup(
      createElement(TournamentUnitsFields, { units: EMPTY_TOURNAMENT_UNITS, compact: false }),
    );
    const compactHtml = renderToStaticMarkup(
      createElement(TournamentUnitsFields, { units: EMPTY_TOURNAMENT_UNITS, compact: true }),
    );

    expect(legacyHtml).toBe(explicitDefaultHtml);
    expect(legacyHtml).toContain('選填 · 每類最多');
    expect(compactHtml).not.toContain('選填 · 每類最多');
    expect(compactHtml).not.toContain('tournament-units-heading');
  });

  it('renders SettingsRulesStep chapter list and header without numbering or dash prefixes', async () => {
    const doc = createDefaultRulesDocument();
    await act(async () =>
      root.render(
        createElement(SettingsRulesStep, {
          tournamentId: 'test',
          publicSlug: 'moon',
          tournamentPublished: false,
          initialDocument: doc,
          initialRevision: 1,
          initialPublishedAt: null,
          savedRegistration: { deadline: null, url: null, contacts: [], entryFee: null },
          savedAwardRule: null,
          source: {
            tournament: { name: '2026 星芽盃', venue: '星灣綜合體育場', units: EMPTY_TOURNAMENT_UNITS },
            eventDays: [{ date: '2026-12-12', startMinute: 480, endMinute: 1080 }],
            divisions: [],
          },
          tiebreakHint: null,
        }),
      ),
    );

    const rows = [...host.querySelectorAll('ol[aria-label="競賽規程章節目錄"] li')];
    expect(rows.length).toBe(doc.sections.length);
    const titles = rows.map((row) => row.querySelector('button[aria-pressed] span')?.textContent ?? '');
    expect(titles[0]).toBe('目的');
    expect(titles[1]).toBe('主辦單位');
    expect(titles.some((title) => /^(?:—|[一二三四五六七八九十]+[.、]|附件)/.test(title))).toBe(false);
    expect(host.textContent).toContain('規程未公開');
    expect(host.textContent).toContain('系統帶入');
    expect(host.textContent).toContain('不顯示');

    const titleInput = host.querySelector<HTMLInputElement>('input[data-title="purpose"]')!;
    const cardHeaderText = titleInput.closest('[class*="cardHeader"]')?.textContent ?? '';
    expect(cardHeaderText).not.toContain('—');
    expect(cardHeaderText).not.toContain('一、');
  });
});
