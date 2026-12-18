import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  appendTeams: vi.fn(),
  checkUploadFile: vi.fn(),
  deleteTeam: vi.fn(),
  getTournamentDetail: vi.fn(),
  insertDivisions: vi.fn(),
  insertTeam: vi.fn(),
  listDivisionTargets: vi.fn(),
  listTeams: vi.fn(),
  listTeamsForDivision: vi.fn(),
  parseTeamWorkbook: vi.fn(),
  revalidatePath: vi.fn(),
  replaceTeams: vi.fn(),
  requireUser: vi.fn(),
  updateTeam: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/divisions/repository', () => ({ insertDivisions: mocks.insertDivisions }));
vi.mock('@/lib/teams/parse', () => ({ parseTeamWorkbook: mocks.parseTeamWorkbook }));
vi.mock('@/lib/teams/upload', () => ({ checkUploadFile: mocks.checkUploadFile }));
vi.mock('@/lib/teams/repository', () => ({
  appendTeams: mocks.appendTeams,
  deleteTeam: mocks.deleteTeam,
  getTournamentDetail: mocks.getTournamentDetail,
  insertTeam: mocks.insertTeam,
  listDivisionTargets: mocks.listDivisionTargets,
  listTeams: mocks.listTeams,
  listTeamsForDivision: mocks.listTeamsForDivision,
  replaceTeams: mocks.replaceTeams,
  updateTeam: mocks.updateTeam,
}));

import { requireUser } from '@/lib/supabase/auth';
import {
  appendTeams,
  deleteTeam,
  getTournamentDetail,
  insertTeam,
  listDivisionTargets,
  listTeams,
  replaceTeams,
  updateTeam,
  type DivisionRosterTarget,
  type TeamRecord,
  type TournamentDetail,
} from '@/lib/teams/repository';
import {
  confirmPasteTeams,
  previewPasteTeams,
} from '@/app/(app)/t/[id]/teams/actions';
import { MAX_EVENT_TEAMS, MAX_TEAMS } from '@/lib/teams/types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TOURNAMENT_ID = '11111111-1111-4111-8111-111111111111';
const DIVISION_ID = '22222222-2222-4222-8222-222222222222';

const DETAIL: TournamentDetail = {
  id: TOURNAMENT_ID,
  name: '秋季公開賽',
  venue: null,
  publicSlug: 'autumn-open',
  isPublic: false,
  publishedAt: null,
  createdAt: '2026-09-24T00:00:00.000Z',
  teamCount: 0,
  stageCount: 0,
  units: {},
};

const TARGET_DIVISION: DivisionRosterTarget = {
  id: DIVISION_ID,
  name: '男子雙人',
  divisionOrder: 1,
  stageCount: 0,
};

const DESIGN_SAMPLE = [
  '單位,隊伍名稱,領隊,管理,教練,隊員1,隊員2,隊員3,隊員4,種子序',
  '雲羽滾球促進協會,星谷 A,風虹君,風海君,海藍君,風松君,海葉君,風竹君,,1',
  '雲羽滾球促進協會,星谷 B,,,,海冬君,海虹君',
  '"星灣市,雲虹區滾球會",中正一隊,,,,風羽君,風冬君',
].join('\n');

const PREVIOUS_PREVIEW = { error: null, preview: null, blocked: null, at: null };
const PREVIOUS_WRITE = {
  error: null,
  savedAt: null,
  imported: 0,
  preview: null,
  blocked: null,
};

function form(text = '新北\t新北快攻'): FormData {
  const data = new FormData();
  data.set('tournamentId', TOURNAMENT_ID);
  data.set('divisionId', DIVISION_ID);
  data.set('text', text);
  return data;
}

function team(
  id: string,
  divisionId: string,
  name: string,
  teamNo: number,
): TeamRecord {
  return { id, divisionId, name, org: null, seed: null, teamNo, ...EMPTY_TEAM_STAFF };
}

function teamsInDivision(
  divisionId: string,
  count: number,
  prefix: string,
): TeamRecord[] {
  return Array.from({ length: count }, (_, index) =>
    team(prefix + '-' + index, divisionId, prefix + ' ' + index, index + 1),
  );
}

function expectNoWrites() {
  expect(appendTeams).not.toHaveBeenCalled();
  expect(insertTeam).not.toHaveBeenCalled();
  expect(updateTeam).not.toHaveBeenCalled();
  expect(deleteTeam).not.toHaveBeenCalled();
  expect(replaceTeams).not.toHaveBeenCalled();
  expect(mocks.insertDivisions).not.toHaveBeenCalled();
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireUser).mockResolvedValue({ id: OWNER_ID } as never);
  vi.mocked(getTournamentDetail).mockResolvedValue(DETAIL);
  vi.mocked(listDivisionTargets).mockResolvedValue([TARGET_DIVISION]);
  vi.mocked(listTeams).mockResolvedValue([]);
  vi.mocked(appendTeams).mockResolvedValue({ ok: true });
});

describe('paste team server actions', () => {
  it('denies both preview and confirmation when the signed-in user does not own the tournament', async () => {
    vi.mocked(getTournamentDetail).mockResolvedValue(null);

    const preview = await previewPasteTeams(PREVIOUS_PREVIEW, form());
    const confirmation = await confirmPasteTeams(PREVIOUS_WRITE, form());

    expect(preview).toMatchObject({
      error: '找不到這場賽事，或賽事已刪除。',
      preview: null,
      blocked: null,
    });
    expect(confirmation).toEqual({
      error: '找不到這場賽事，或賽事已刪除。',
      savedAt: null,
      imported: 0,
      preview: null,
      blocked: null,
    });
    expect(getTournamentDetail).toHaveBeenNthCalledWith(1, TOURNAMENT_ID, OWNER_ID);
    expect(getTournamentDetail).toHaveBeenNthCalledWith(2, TOURNAMENT_ID, OWNER_ID);
    expect(listDivisionTargets).not.toHaveBeenCalled();
    expect(listTeams).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it('propagates authentication rejection before either action can read or write tournament data', async () => {
    const authenticationError = new Error('authentication required');
    vi.mocked(requireUser).mockRejectedValue(authenticationError);

    await expect(previewPasteTeams(PREVIOUS_PREVIEW, form())).rejects.toBe(authenticationError);
    await expect(confirmPasteTeams(PREVIOUS_WRITE, form())).rejects.toBe(authenticationError);

    expect(getTournamentDetail).not.toHaveBeenCalled();
    expect(listDivisionTargets).not.toHaveBeenCalled();
    expect(listTeams).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it('returns a useful preview without writing or revalidating any data', async () => {
    const preview = await previewPasteTeams(PREVIOUS_PREVIEW, form());

    expect(preview.error).toBeNull();
    expect(preview.blocked).toBeNull();
    expect(preview.preview).toMatchObject({
      importable: true,
      validRows: [{ rowNumber: 1, name: '新北快攻', org: '新北', divisionName: '男子雙人' }],
      issues: [],
    });
    expect(listTeams).toHaveBeenCalledExactlyOnceWith(TOURNAMENT_ID);
    expectNoWrites();
  });

  it('rechecks the roster at confirmation and blocks a name added after preview', async () => {
    const pastedName = '新北快攻';
    const pasted = ',' + pastedName;
    vi.mocked(listTeams)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([team('existing-1', DIVISION_ID, pastedName, 1)]);

    const preview = await previewPasteTeams(PREVIOUS_PREVIEW, form(pasted));
    expect(preview.preview?.importable).toBe(true);

    const confirmation = await confirmPasteTeams(PREVIOUS_WRITE, form(pasted));

    expect(listTeams).toHaveBeenCalledTimes(2);
    expect(confirmation.error).toBe('貼上內容仍有必須修正的錯誤，沒有新增任何隊伍。');
    expect(confirmation.blocked).toBeNull();
    expect(confirmation.preview?.importable).toBe(false);
    expect(confirmation.preview?.validRows).toEqual([]);
    expect(confirmation.preview?.issues[0]?.message).toContain('已存在');
    expectNoWrites();
  });

  it('rechecks division capacity at confirmation after another team fills the last slot', async () => {
    const initialRoster = teamsInDivision(DIVISION_ID, MAX_TEAMS - 1, 'target');
    const changedRoster = [
      ...initialRoster,
      ...teamsInDivision(DIVISION_ID, 1, 'concurrent'),
    ];
    vi.mocked(listTeams)
      .mockResolvedValueOnce(initialRoster)
      .mockResolvedValueOnce(changedRoster);

    const preview = await previewPasteTeams(PREVIOUS_PREVIEW, form());
    expect(preview.blocked).toBeNull();
    expect(preview.preview?.importable).toBe(true);

    const confirmation = await confirmPasteTeams(PREVIOUS_WRITE, form());

    expect(listTeams).toHaveBeenCalledTimes(2);
    expect(confirmation.error).toContain('已有 ' + MAX_TEAMS + ' 隊');
    expect(confirmation.blocked).toBe(confirmation.error);
    expect(confirmation.preview?.importable).toBe(true);
    expectNoWrites();
  });

  it('rechecks event capacity at confirmation after another team fills the last slot', async () => {
    const otherDivisions: DivisionRosterTarget[] = Array.from({ length: 5 }, (_, index) => ({
      id: 'other-division-' + index,
      name: '其他組別 ' + index,
      divisionOrder: index + 2,
      stageCount: 0,
    }));
    vi.mocked(listDivisionTargets).mockResolvedValue([TARGET_DIVISION, ...otherDivisions]);

    let remainingSlots = MAX_EVENT_TEAMS - 1 - (MAX_TEAMS - 1);
    const initialRoster = [
      ...teamsInDivision(DIVISION_ID, MAX_TEAMS - 1, 'target'),
      ...otherDivisions.flatMap((division, index) => {
        const count = Math.min(MAX_TEAMS, remainingSlots);
        remainingSlots -= count;
        return teamsInDivision(division.id, count, 'other-' + index);
      }),
    ];
    const changedRoster = [
      ...initialRoster,
      ...teamsInDivision(otherDivisions[4].id, 1, 'last-slot'),
    ];
    expect(initialRoster).toHaveLength(MAX_EVENT_TEAMS - 1);
    expect(changedRoster).toHaveLength(MAX_EVENT_TEAMS);
    vi.mocked(listTeams)
      .mockResolvedValueOnce(initialRoster)
      .mockResolvedValueOnce(changedRoster);

    const preview = await previewPasteTeams(PREVIOUS_PREVIEW, form());
    expect(preview.blocked).toBeNull();
    expect(preview.preview?.importable).toBe(true);

    const confirmation = await confirmPasteTeams(PREVIOUS_WRITE, form());

    expect(listTeams).toHaveBeenCalledTimes(2);
    expect(confirmation.error).toContain('超過一場賽事 ' + MAX_EVENT_TEAMS + ' 隊');
    expect(confirmation.blocked).toBe(confirmation.error);
    expect(confirmation.preview?.importable).toBe(true);
    expect(confirmation.preview?.validRows).toHaveLength(1);
    expectNoWrites();
  });

  it('reports what it understood: separator, header line and staff-bearing rows', async () => {
    const preview = await previewPasteTeams(PREVIOUS_PREVIEW, form(DESIGN_SAMPLE));

    expect(preview.error).toBeNull();
    expect(preview.preview?.summary).toEqual({
      delimiter: 'comma',
      headerRow: 1,
      unrecognized: [],
      ignoredDivision: false,
    });
    expect(preview.preview?.rows.map((row) => row.rowNumber)).toEqual([2, 3, 4]);
    expect(preview.preview?.validRows).toHaveLength(3);
    expectNoWrites();
  });

  it('writes staff names and seed from the pasted rows when confirmed', async () => {
    const confirmation = await confirmPasteTeams(PREVIOUS_WRITE, form(DESIGN_SAMPLE));

    expect(confirmation.error).toBeNull();
    expect(confirmation.imported).toBe(3);
    expect(appendTeams).toHaveBeenCalledTimes(1);
    const [, , targets] = vi.mocked(appendTeams).mock.calls[0];
    expect(targets).toHaveLength(1);
    expect(targets[0].divisionId).toBe(DIVISION_ID);
    expect(targets[0].rows[0]).toMatchObject({
      name: '星谷 A',
      org: '雲羽滾球促進協會',
      seed: 1,
      leader: '風虹君',
      manager: '風海君',
      coach: '海藍君',
      member1: '風松君',
      member2: '海葉君',
      member3: '風竹君',
      member4: null,
      divisionName: '男子雙人',
    });
    expect(targets[0].rows[2]).toMatchObject({ org: '星灣市,雲虹區滾球會', member2: '風冬君' });
  });

  it('asks for at least one team when only a header line is pasted', async () => {
    const preview = await previewPasteTeams(PREVIOUS_PREVIEW, form('單位,隊伍名稱,領隊'));
    const confirmation = await confirmPasteTeams(PREVIOUS_WRITE, form('單位,隊伍名稱,領隊'));

    expect(preview.error).toBe('請貼上至少一隊資料，再檢查名單。');
    expect(preview.preview).toBeNull();
    expect(confirmation.error).toBe('請貼上至少一隊資料，再檢查名單。');
    expectNoWrites();
  });
});
