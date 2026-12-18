vi.mock('@/lib/stages/manual-rankings', () => ({ listManualRankings: vi.fn(async () => []) }));
vi.mock('@/lib/stages/group-confirmations', () => ({ listGroupConfirmations: vi.fn(async () => []) }));
import { beforeEach, describe, expect, it, vi } from 'vitest';
const reads = vi.hoisted(() => ({ entries: vi.fn(), overrides: vi.fn(), ties: vi.fn(), awards: vi.fn(), draws: vi.fn(), announcements: vi.fn(), client: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/stages/repository', () => ({ listStageEntriesForDivision: reads.entries, readCurrentAdvancementSnapshot: reads.draws }));
vi.mock('@/lib/stages/advancement-overrides', () => ({ listAdvancementOverrides: reads.overrides }));
vi.mock('@/lib/stages/tie-resolutions', () => ({ listTieResolutions: reads.ties }));
vi.mock('@/lib/divisions/award-settings', () => ({ listDivisionAwardSettings: reads.awards }));
vi.mock('@/lib/public/announcements', () => ({ listPublicAnnouncements: reads.announcements }));
vi.mock('@/lib/supabase/server', () => ({ createClient: reads.client }));
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { organizerFixture } from './ops-fixture';
import { loadOpsData } from './ops-data';
beforeEach(() => {
  vi.resetAllMocks();
  for (const fn of [reads.entries, reads.overrides, reads.ties, reads.awards]) fn.mockResolvedValue([]);
  reads.draws.mockResolvedValue(null); reads.announcements.mockResolvedValue([]); reads.client.mockResolvedValue({});
});
describe('ops data reads', () => {
  it('loads all divisions and receiving stages but never reads announcements before publication', async () => {
    const { snapshot } = organizerFixture(fixtureBoard());
    const result = await loadOpsData(snapshot.tournament.id, 'owner', snapshot);
    expect(reads.entries).toHaveBeenCalledTimes(snapshot.schedule.divisions.length);
    expect(reads.overrides).toHaveBeenCalledTimes(snapshot.schedule.divisions.length);
    expect(reads.ties).toHaveBeenCalledWith(snapshot.tournament.id, snapshot.stages.map((stage) => stage.id));
    expect(reads.draws).toHaveBeenCalledTimes(1);
    expect(reads.announcements).not.toHaveBeenCalled(); expect(reads.client).not.toHaveBeenCalled();
    expect(result.announcements).toBeUndefined();
  });
  it('keeps a failed receiving snapshot undefined and reads published announcements through the existing RPC wrapper', async () => {
    const { snapshot } = organizerFixture(fixtureBoard()); snapshot.tournament.publishedAt = '2026-11-12';
    reads.draws.mockRejectedValue(new Error('unavailable'));
    const result = await loadOpsData(snapshot.tournament.id, 'owner', snapshot);
    expect(Object.values(result.draws)).toEqual([undefined]);
    expect(reads.announcements).toHaveBeenCalledWith(snapshot.tournament.id, {});
  });
  it.each(['entries', 'overrides', 'ties', 'awards'] as const)('fails the render when %s cannot be read', async (key) => {
    const { snapshot } = organizerFixture(fixtureBoard()); reads[key].mockRejectedValue(new Error('unavailable'));
    await expect(loadOpsData(snapshot.tournament.id, 'owner', snapshot)).rejects.toThrow('unavailable');
  });
});
