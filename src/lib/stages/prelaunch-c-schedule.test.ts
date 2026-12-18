import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('@/lib/calls/repository', () => ({ listMatchCalls: async () => [] }));
const mocks = vi.hoisted(() => ({ revision: vi.fn(), stages: vi.fn(), matches: vi.fn(), write: vi.fn(), conflicts: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: async () => ({ id: 'owner' }) }));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: async () => ({ id: T }), listTeams: async () => [] }));
vi.mock('@/lib/stages/repository', () => ({ readScheduleRevision: mocks.revision, listStages: mocks.stages, listMatches: mocks.matches, adjustMatchAtomically: mocks.write }));
vi.mock('@/lib/divisions/repository', () => ({ readEventSchedule: async () => ({ courts: [{courtNo:1},{courtNo:2}],
  days: [{date:'2026-08-01',startMinute:540,endMinute:1200,breaks:[]}], divisions: [] }) }));
vi.mock('@/lib/stages/schedule', async () => ({ ...await vi.importActual('@/lib/stages/schedule'),
  assessManualSchedule: () => ({ warnings: mocks.conflicts(), hard: [] }),
}));
import { adjustMatch, type AdjustState } from '@/app/(app)/t/[id]/schedule/actions';
import { COURT_DISABLED_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
const T = '10000000-0000-4000-8000-000000000001';
const M = '70000000-0000-4000-8000-000000000001';
const old = { id:M, stageId:'s', matchKey:'rr:r1:m1', courtNo:1, scheduledAt:'2026-08-01T09:00:00+08:00', exactTime:true };
const initial: AdjustState = { error:null, savedAt:null, conflicts:[], pendingPlacement:null };
function form(confirm = false) {
  const f = new FormData();
  Object.entries({tournamentId:T,matchId:M,courtNo:'2',startTime:'10:00', expectedCourtNo:'1', expectedScheduledAt:old.scheduledAt}).forEach(([k,v]) => f.set(k,v));
  if(confirm) f.set('confirm','1'); return f;
}
beforeEach(() => { vi.resetAllMocks(); mocks.revision.mockResolvedValue(7); mocks.stages.mockResolvedValue([{id:'s',divisionId:'d'}]); mocks.matches.mockResolvedValue([old]); mocks.conflicts.mockReturnValue([]); mocks.write.mockResolvedValue({ok:true,revision:8}); });
it.each([false,true])('rejects the second old screen, including confirm=%s', async (confirm) => {
  const state = confirm ? {...initial,revision:7,pendingPlacement:{courtNo:'2',startTime:'10:00'}} : initial;
  expect((await adjustMatch(state, form(confirm))).error).toBeNull();
  mocks.write.mockClear(); mocks.revision.mockResolvedValue(8);
  mocks.matches.mockResolvedValue([{...old,courtNo:2,scheduledAt:'2026-08-01T10:00:00+08:00'}]);
  expect((await adjustMatch(state, form(confirm))).error).toContain('重新整理');
  expect(mocks.write).not.toHaveBeenCalled();
});
it('rejects a mixed snapshot without a write', async () => {
  mocks.revision.mockResolvedValueOnce(7).mockResolvedValueOnce(8);
  expect((await adjustMatch(initial,form())).error).toContain('重新整理'); expect(mocks.write).not.toHaveBeenCalled();
});
it('S4: maps a disabled target court (ZC001) to the shared message', async () => {
  mocks.write.mockResolvedValue({ ok:false, code:'court_disabled' });
  expect(await adjustMatch(initial, form())).toEqual({ ...initial, error: COURT_DISABLED_ERROR });
  mocks.write.mockResolvedValue({ ok:false, code:'unknown' });
  expect((await adjustMatch(initial, form())).error).toBe('儲存失敗，請稍後再試一次。');
});

it('explains that another match occupies the selected court', async () => {
  mocks.write.mockResolvedValue({ ok: false, code: 'court_busy' });
  expect(await adjustMatch(initial, form())).toEqual({ ...initial, error: '場地被占用，請改選其他場地。' });
});
