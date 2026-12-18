// @vitest-environment jsdom
import { act, createElement, type AnchorHTMLAttributes } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const routerMock = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => routerMock,
  usePathname: () => '/t/11111111-1111-4111-8111-111111111111/d/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/teams',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) =>
    createElement('a', props, children),
}));
vi.mock('@/app/(app)/t/[id]/teams/actions', () => ({
  addTeam: vi.fn(),
  editTeam: vi.fn(),
  removeTeam: vi.fn(),
  previewPasteTeams: vi.fn(),
  confirmPasteTeams: vi.fn(),
  previewImport: vi.fn(),
  confirmImport: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/teams/confirmation-actions', () => ({
  setRosterConfirmation: vi.fn(),
}));

import { DivisionRail } from '@/app/(app)/t/[id]/DivisionRail';
import shellStyles from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import { TeamsStepWorkspace } from '@/app/(app)/t/[id]/teams/TeamsStepWorkspace';
import type { EditableTeam } from '@/app/(app)/t/[id]/teams/TeamDialog';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import type { OrganizerFlowSnapshot } from '@/lib/organizer-flow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOURNAMENT_ID = '11111111-1111-4111-8111-111111111111';
const DIV_OPEN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DIV_ALL_AGE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DIV_U13 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const SAMPLE_TEAMS: EditableTeam[] = [
  {
    id: 'team-1',
    teamNo: 1,
    name: '台北磐石',
    org: '雲光市滾球運動協會',
    seed: 1,
    ...EMPTY_TEAM_STAFF,
    leader: '風虹君',
    member1: '風松君',
  },
  {
    id: 'team-2',
    teamNo: 2,
    name: '全齡02隊',
    org: null,
    seed: null,
    ...EMPTY_TEAM_STAFF,
  },
];

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  routerMock.refresh.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('DivisionRail teams scope (450, unreadable fallback)', () => {
  it('renders 已確認, 名單未確認, and 尚無隊伍 for the three confirmation states', async () => {
    const snapshot: OrganizerFlowSnapshot = {
      tournamentId: TOURNAMENT_ID,
      isPublic: false,
      rosterConfirmationReadable: true,
      eventDayCount: 2,
      courtCount: 8,
      matchCount: 0,
      completedMatchCount: 0,
      divisions: [
        { id: DIV_OPEN, divisionOrder: 1, name: '公開組', teamCount: 32, stageCount: 0, matchCount: 0, completedMatchCount: 0, rosterConfirmed: true },
        { id: DIV_ALL_AGE, divisionOrder: 2, name: '全齡組', teamCount: 28, stageCount: 0, matchCount: 0, completedMatchCount: 0, rosterConfirmed: false },
        { id: DIV_U13, divisionOrder: 3, name: 'U13', teamCount: 0, stageCount: 0, matchCount: 0, completedMatchCount: 0, rosterConfirmed: false },
      ],
    };

    await act(async () => root.render(createElement(DivisionRail, {
      scope: 'teams',
      snapshot,
      currentDivisionId: DIV_ALL_AGE,
      collapsed: false,
      onToggleCollapse: () => {},
    })));

    const rows = [...host.querySelectorAll('a')];
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain('已確認');
    expect(rows[0].querySelector(`.${shellStyles.dotDone}`)).not.toBeNull();
    expect(rows[1].textContent).toContain('名單未確認');
    expect(rows[1].querySelector(`.${shellStyles.dotDone}`)).toBeNull();
    expect(rows[2].textContent).toContain('尚無隊伍');
    expect(rows[2].querySelector(`.${shellStyles.dotDone}`)).toBeNull();
  });

  it('falls back to team count and 尚無隊伍 without checkmarks when confirmation is unreadable', async () => {
    const snapshot: OrganizerFlowSnapshot = {
      tournamentId: TOURNAMENT_ID,
      isPublic: false,
      rosterConfirmationReadable: false,
      eventDayCount: 2,
      courtCount: 8,
      matchCount: 0,
      completedMatchCount: 0,
      divisions: [
        { id: DIV_OPEN, divisionOrder: 1, name: '公開組', teamCount: 32, stageCount: 0, matchCount: 0, completedMatchCount: 0 },
        { id: DIV_U13, divisionOrder: 2, name: 'U13', teamCount: 0, stageCount: 0, matchCount: 0, completedMatchCount: 0 },
      ],
    };

    await act(async () => root.render(createElement(DivisionRail, {
      scope: 'teams',
      snapshot,
      currentDivisionId: DIV_OPEN,
      collapsed: false,
      onToggleCollapse: () => {},
    })));

    const rows = [...host.querySelectorAll('a')];
    expect(rows[0].querySelector(`.${shellStyles.railMeta}`)?.textContent).toBe('32 隊');
    expect(rows[0].querySelector(`.${shellStyles.dotDone}`)).toBeNull();
    expect(rows[1].querySelector(`.${shellStyles.railMeta}`)?.textContent).toBe('尚無隊伍');
    expect(rows[0].textContent).not.toContain('已確認');
    expect(rows[0].textContent).not.toContain('名單未確認');
  });
});

describe('TeamsStepWorkspace (450, 451, 457, unreadable)', () => {
  const baseProps = {
    tournamentId: TOURNAMENT_ID,
    division: { id: DIV_ALL_AGE, name: '全齡組', stageCount: 0 },
    teams: SAMPLE_TEAMS,
    totalTournamentTeamCount: 60,
    divisionsWithStages: [] as string[],
    overCap: null,
    atLimit: false,
    isPublished: false,
    rosterConfirmed: false,
    rosterConfirmationReadable: true,
    nextTarget: {
      href: `/t/${TOURNAMENT_ID}/d/${DIV_U13}/teams`,
      label: 'U13',
      isLastDivision: false,
      incompleteHint: null,
    },
    confirmActionFn: vi.fn(async () => ({ error: null, savedAt: Date.now(), confirmed: true })),
  };

  it.each([0, 4])('offers the all-division export from an empty group with %d tournament teams', async (count) => {
    await act(async () => root.render(createElement(TeamsStepWorkspace, {
      ...baseProps, teams: [], totalTournamentTeamCount: count,
    })));
    expect(host.querySelector(`a[href="/t/${TOURNAMENT_ID}/teams/export"]`)?.textContent)
      .toBe(count ? '匯出全部組別' : undefined);
    expect(host.textContent).not.toContain('匯出此組別');
  });

  it('hides the bottom bar and export links while editing order and restores them on cancel', async () => {
    await act(async () => root.render(createElement(TeamsStepWorkspace, baseProps)));

    const controls = ['名單確認', '下一步', '已自動儲存', '匯出此組別', '匯出全部組別'];
    const editButton = [...host.querySelectorAll('button')].find((button) => button.textContent === '編輯順序')!;
    await act(async () => editButton.click());

    expect(host.querySelector('[aria-label="步驟操作"]')).toBeNull();
    for (const label of controls) {
      expect(host.textContent).not.toContain(label);
    }

    const cancelButton = [...host.querySelectorAll('button')].find((button) => button.textContent === '取消')!;
    await act(async () => cancelButton.click());

    expect(host.querySelector('[aria-label="步驟操作"]')).not.toBeNull();
    for (const label of controls) {
      expect(host.textContent).toContain(label);
    }
  });

  it('hides confirmation button when there are 0 teams and renders 3 entry buttons + template download (451)', async () => {
    await act(async () => root.render(createElement(TeamsStepWorkspace, {
      ...baseProps,
      teams: [],
      rosterConfirmed: false,
    })));

    expect(host.textContent).toContain('尚無隊伍');
    expect(host.textContent).not.toContain('還沒有隊伍');
    expect(host.textContent).toContain('一隊一隊新增');
    expect(host.textContent).toContain('貼上名單');
    expect(host.textContent).toContain('Excel 匯入');
    expect(host.textContent).toContain('下載 Excel 範本');
    expect(host.textContent).not.toContain('已自動儲存');
    expect(host.textContent).not.toContain('名單確認');
    expect(host.textContent).not.toContain('名單已確認');
    expect(host.querySelector('table')).toBeNull();
  });

  it('renders 4-column roster table, expandable staff/controls, and confirmation buttons (450 / 450c)', async () => {
    await act(async () => root.render(createElement(TeamsStepWorkspace, baseProps)));

    const headers = [...host.querySelectorAll('thead th')].map((th) => th.textContent?.trim());
    expect(headers).toEqual(['編號', '單位', '隊伍名稱', '種子序']);
    expect(host.textContent).toContain('未完成');
    expect(host.textContent).toContain('名單未確認');
    expect(host.textContent).toContain('名單確認');
    expect(host.querySelector<HTMLInputElement>('input[name="confirmed"]')?.value).toBe('true');

    // Expand row reveals staff & edit/delete controls
    const toggleBtn = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
    await act(async () => toggleBtn.click());
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
    expect(host.textContent).toContain('風虹君');
    expect(host.textContent).toContain('編輯');

    // Confirmed state
    await act(async () => root.render(createElement(TeamsStepWorkspace, {
      ...baseProps,
      rosterConfirmed: true,
    })));
    expect(host.textContent).toContain('名單已確認');
    expect(host.textContent).toContain('取消確認');
    expect(host.querySelector<HTMLInputElement>('input[name="confirmed"]')?.value).toBe('false');
  });

  it('renders 457 incomplete hint on the last division while keeping 下一步 clickable', async () => {
    await act(async () => root.render(createElement(TeamsStepWorkspace, {
      ...baseProps,
      division: { id: DIV_U13, name: 'U13', stageCount: 0 },
      rosterConfirmed: true,
      nextTarget: {
        href: `/t/${TOURNAMENT_ID}/d/${DIV_OPEN}/stages`,
        label: '賽制',
        isLastDivision: true,
        incompleteHint: {
          href: `/t/${TOURNAMENT_ID}/d/${DIV_ALL_AGE}/teams`,
          label: '全齡組名單未確認',
        },
      },
    })));

    const hintLink = [...host.querySelectorAll('a')].find((a) => a.textContent?.includes('全齡組名單未確認'));
    expect(hintLink?.getAttribute('href')).toBe(`/t/${TOURNAMENT_ID}/d/${DIV_ALL_AGE}/teams`);
    const nextLink = [...host.querySelectorAll('a')].find((a) => a.textContent?.includes('下一步：賽制'));
    expect(nextLink?.getAttribute('href')).toBe(`/t/${TOURNAMENT_ID}/d/${DIV_OPEN}/stages`);
  });

  it('hides confirmation button and badge when confirmation state is unreadable', async () => {
    await act(async () => root.render(createElement(TeamsStepWorkspace, {
      ...baseProps,
      rosterConfirmationReadable: false,
    })));

    expect(host.textContent).not.toContain('名單確認');
    expect(host.textContent).not.toContain('名單已確認');
    expect(host.textContent).not.toContain('名單未確認');
    expect(host.textContent).toContain('台北磐石');
  });

  it('keeps confirmation operable on published tournaments while locking add/import', async () => {
    await act(async () => root.render(createElement(TeamsStepWorkspace, {
      ...baseProps,
      isPublished: true,
      nextTarget: null,
    })));

    expect(host.textContent).toContain('設定已鎖定');
    expect(host.textContent).toContain('名單確認');
    const confirmBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('名單確認'));
    expect(confirmBtn?.disabled).toBe(false);
    const addBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('新增隊伍'));
    expect(addBtn?.disabled).toBe(true);
    expect(host.textContent).not.toContain('下一步：');
  });

  it('calls router.refresh() on failed roster mutations so cleared DB confirmation updates immediately', async () => {
    const excelConfirmFn = vi.fn(async () => ({
      error: '覆寫匯入失敗，原本的名單沒有更動。請先重新整理再試一次。',
      savedAt: null,
      imported: 0,
    }));
    const excelPreviewFn = vi.fn(async () => ({
      error: null,
      blocked: null,
      at: Date.now(),
      preview: {
        importable: true,
        newDivisions: [],
        issues: [],
        rows: [
          {
            rowNumber: 2,
            divisionName: '全齡組',
            org: null,
            name: '新隊伍',
            seed: null,
            leader: null,
            manager: null,
            coach: null,
            member1: null,
            member2: null,
            member3: null,
            member4: null,
          },
        ],
      },
    }));
    const pasteConfirmFn = vi.fn(async () => ({
      error: '貼上寫入失敗',
      savedAt: null,
      imported: 0,
      preview: null,
      blocked: null,
    }));
    const pastePreviewFn = vi.fn(async () => ({
      error: null,
      blocked: null,
      at: Date.now(),
      preview: {
        importable: true,
        rows: [],
        validRows: [
          {
            rowNumber: 1,
            divisionName: '全齡組',
            org: null,
            name: '貼上隊',
            seed: null,
            leader: null,
            manager: null,
            coach: null,
            member1: null,
            member2: null,
            member3: null,
            member4: null,
          },
        ],
        issues: [],
        unreadableText: {},
        summary: {
          delimiter: 'none' as const,
          headerRow: null,
          unrecognized: [],
          ignoredDivision: false,
        },
      },
    }));
    const addActionFn = vi.fn(async () => ({ error: '新增失敗', savedAt: null, imported: 0 }));
    const editActionFn = vi.fn(async () => ({ error: '編輯失敗', savedAt: null, imported: 0 }));
    const removeActionFn = vi.fn(async () => ({ error: '刪除失敗', savedAt: null, imported: 0 }));

    await act(async () => root.render(createElement(TeamsStepWorkspace, {
      ...baseProps,
      rosterConfirmed: true,
      addActionFn,
      editActionFn,
      removeActionFn,
      pastePreviewFn,
      pasteConfirmFn,
      excelPreviewFn,
      excelConfirmFn,
    })));

    // 1. Add team failure triggers router.refresh()
    const addBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('新增隊伍'))!;
    await act(async () => addBtn.click());
    const addDialog = document.body.querySelector('[role="dialog"]')!;
    const addNameInput = addDialog.querySelector<HTMLInputElement>('input[name="name"]')!;
    addNameInput.value = '測試隊';
    const addSubmit = [...addDialog.querySelectorAll('button')].find((b) => b.type === 'submit')!;
    await act(async () => addSubmit.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(addActionFn).toHaveBeenCalledTimes(1);
    expect(routerMock.refresh).toHaveBeenCalledTimes(1);
    await act(async () => addDialog.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')!.click());

    // 2. Edit & Delete team failures trigger router.refresh()
    const toggleBtn = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    await act(async () => toggleBtn.click());
    const editBtn = host.querySelector<HTMLButtonElement>('button[aria-label^="編輯「"]')!;
    await act(async () => editBtn.click());
    const editDialog = document.body.querySelector('[role="dialog"]')!;
    const editSubmit = [...editDialog.querySelectorAll('button')].find((b) => b.type === 'submit')!;
    await act(async () => editSubmit.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(editActionFn).toHaveBeenCalledTimes(1);
    expect(routerMock.refresh).toHaveBeenCalledTimes(2);
    await act(async () => editDialog.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')!.click());

    const delBtn = host.querySelector<HTMLButtonElement>('button[aria-label^="刪除「"]')!;
    await act(async () => delBtn.click());
    const delDialog = document.body.querySelector('[role="dialog"]')!;
    const delSubmit = [...delDialog.querySelectorAll('button')].find((b) => b.type === 'submit')!;
    await act(async () => delSubmit.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(removeActionFn).toHaveBeenCalledTimes(1);
    expect(routerMock.refresh).toHaveBeenCalledTimes(3);
    await act(async () => delDialog.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')!.click());

    // 3. Paste confirm failure triggers router.refresh()
    const pasteBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('貼上名單'))!;
    await act(async () => pasteBtn.click());
    const pasteDialog = document.body.querySelector('[role="dialog"]')!;
    const textarea = pasteDialog.querySelector<HTMLTextAreaElement>('textarea')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(textarea, '貼上隊');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const checkBtn = [...pasteDialog.querySelectorAll('button')].find((b) => b.textContent?.includes('檢查貼上名單'))!;
    await act(async () => checkBtn.click());
    const pasteConfirmBtn = [...pasteDialog.querySelectorAll('button')].find((b) => b.textContent?.includes('匯入 1 隊'))!;
    await act(async () => pasteConfirmBtn.click());
    expect(pasteConfirmFn).toHaveBeenCalledTimes(1);
    expect(routerMock.refresh).toHaveBeenCalledTimes(4);
    await act(async () => pasteDialog.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')!.click());

    // 4. Excel overwrite confirm failure triggers router.refresh()
    const excelBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Excel 匯入'))!;
    await act(async () => excelBtn.click());
    const excelDialog = document.body.querySelector('[role="dialog"]')!;
    const fileInput = excelDialog.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['dummy'], 'roster.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const excelConfirmBtn = [...excelDialog.querySelectorAll('button')].find((b) => b.textContent?.includes('確認匯入 1 隊'))!;
    await act(async () => excelConfirmBtn.click());
    expect(excelConfirmFn).toHaveBeenCalledTimes(1);
    expect(routerMock.refresh).toHaveBeenCalledTimes(5);
  });
});
