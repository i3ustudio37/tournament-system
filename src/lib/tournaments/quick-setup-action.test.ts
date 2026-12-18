import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { QuickSetupDraft } from '@/lib/tournaments/quick-setup';
import { createTournamentQuick, markQuickSetupApplied, readQuickSetup } from '@/app/(app)/new/actions';

const { requireUser, generateSlug, createQuickSetup, listQuickSetup, setQuickSetupApplied } = vi.hoisted(() => ({
  requireUser: vi.fn(),
  generateSlug: vi.fn(),
  createQuickSetup: vi.fn(),
  listQuickSetup: vi.fn(),
  setQuickSetupApplied: vi.fn(),
}));
vi.mock('@/lib/supabase/auth', () => ({ requireUser }));
vi.mock('@/lib/tournaments/slug', () => ({ generateSlug }));
vi.mock('@/lib/tournaments/quick-setup-repository', () => ({
  createQuickSetup, listQuickSetup, setQuickSetupApplied,
}));

const tournamentId = '00000000-0000-4000-8000-000000000001';
const divisionId = '00000000-0000-4000-8000-000000000002';
const draft: QuickSetupDraft = { name: ' 快速建立 ', venue: null, days: [], courtCount: 0, divisions: [] };

beforeEach(() => {
  vi.resetAllMocks();
  requireUser.mockResolvedValue({ id: 'signed-in' });
  generateSlug.mockReturnValue('quick-default');
});

describe('createTournamentQuick', () => {
  it('authenticates before generating a slug or calling the RPC', async () => {
    requireUser.mockRejectedValue(new Error('sign in'));
    await expect(createTournamentQuick(draft)).rejects.toThrow('sign in');
    expect(generateSlug).not.toHaveBeenCalled();
    expect(createQuickSetup).not.toHaveBeenCalled();
  });

  it('returns validation issues without a write', async () => {
    await expect(createTournamentQuick({ ...draft, name: '　' })).resolves.toMatchObject({
      status: 'invalid', issues: [{ field: 'name' }],
    });
    expect(requireUser).toHaveBeenCalledOnce();
    expect(generateSlug).not.toHaveBeenCalled();
    expect(createQuickSetup).not.toHaveBeenCalled();
  });

  it('generates a fresh slug after a slug conflict and returns the repository-validated IDs', async () => {
    const created = { status: 'created', tournamentId, divisionIds: [] };
    generateSlug.mockReturnValueOnce('quick-first').mockReturnValueOnce('quick-second');
    createQuickSetup.mockResolvedValueOnce({ status: 'slug_conflict' }).mockResolvedValueOnce(created);

    await expect(createTournamentQuick(draft)).resolves.toEqual(created);
    expect(generateSlug.mock.calls).toEqual([['快速建立'], ['快速建立']]);
    expect(createQuickSetup.mock.calls).toEqual([
      [{ ...draft, name: '快速建立', version: 1, public_slug: 'quick-first' }],
      [{ ...draft, name: '快速建立', version: 1, public_slug: 'quick-second' }],
    ]);
  });

  it('returns all division IDs in the submitted division order', async () => {
    const divisionIds = ['00000000-0000-4000-8000-000000000003', divisionId];
    const divisions = ['青年組', '公開組'].map((name) => ({ name, templateId: null, estimatedTeamCount: null, dayNos: [] }));
    createQuickSetup.mockResolvedValue({ status: 'created', tournamentId, divisionIds });

    await expect(createTournamentQuick({ ...draft, divisions })).resolves.toEqual({ status: 'created', tournamentId, divisionIds });
    expect(createQuickSetup).toHaveBeenCalledExactlyOnceWith({
      ...draft, name: '快速建立', divisions, version: 1, public_slug: 'quick-default',
    });
  });

  it('attempts at most four slugs when conflicts persist', async () => {
    createQuickSetup.mockResolvedValue({ status: 'slug_conflict' });
    await expect(createTournamentQuick(draft)).resolves.toEqual({ status: 'error' });
    expect(createQuickSetup).toHaveBeenCalledTimes(4);
    expect(generateSlug).toHaveBeenCalledTimes(4);
  });

  it('stops on a non-retryable result and returns the fixed error shape', async () => {
    createQuickSetup.mockResolvedValue({ status: 'error' });
    await expect(createTournamentQuick(draft)).resolves.toEqual({ status: 'error' });
    expect(createQuickSetup).toHaveBeenCalledOnce();
  });
});

describe('markQuickSetupApplied and readQuickSetup', () => {
  it('authenticates both entry points even for invalid IDs', async () => {
    requireUser.mockRejectedValue(new Error('sign in'));
    await expect(markQuickSetupApplied({ tournamentId: 'bad', divisionId })).rejects.toThrow('sign in');
    await expect(readQuickSetup('bad')).rejects.toThrow('sign in');
    expect(setQuickSetupApplied).not.toHaveBeenCalled();
    expect(listQuickSetup).not.toHaveBeenCalled();
  });

  it('validates the tournament and division IDs before passing them on', async () => {
    await expect(markQuickSetupApplied({ tournamentId, divisionId: 'bad' })).resolves.toEqual({ status: 'error' });
    await expect(markQuickSetupApplied({ tournamentId: 'bad', divisionId })).resolves.toEqual({ status: 'error' });
    await expect(readQuickSetup('bad')).resolves.toEqual({ status: 'error' });
    expect(setQuickSetupApplied).not.toHaveBeenCalled();
    expect(listQuickSetup).not.toHaveBeenCalled();
  });

  it('passes only the validated UUIDs to the repository', async () => {
    const input = { tournamentId: ` ${tournamentId} `, divisionId, appliedTeamCount: 999 };
    setQuickSetupApplied.mockResolvedValue({ status: 'applied' });
    listQuickSetup.mockResolvedValue({ status: 'ready', divisions: [] });

    await expect(markQuickSetupApplied(input)).resolves.toEqual({ status: 'applied' });
    expect(setQuickSetupApplied).toHaveBeenCalledWith(tournamentId, divisionId);
    await expect(readQuickSetup(input.tournamentId)).resolves.toEqual({ status: 'ready', divisions: [] });
    expect(listQuickSetup).toHaveBeenCalledWith(tournamentId);
  });
});
