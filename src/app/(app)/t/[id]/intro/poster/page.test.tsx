import { beforeEach, describe, expect, it, vi } from 'vitest';

const { owner, notFound, redirect } = vi.hoisted(() => ({
  owner: vi.fn(),
  notFound: vi.fn(() => { throw new Error('not_found'); }),
  redirect: vi.fn(() => { throw new Error('redirected'); }),
}));
vi.mock('next/navigation', () => ({ notFound, redirect }));
vi.mock('@/lib/intro/owner-read', () => ({ readOwnerIntro: owner }));
vi.mock('@/lib/organizer-flow-data', () => ({
  loadTournamentRenderSnapshot: async () => ({ schedule: { divisions: [] }, stages: [] }),
}));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: async () => ({ id: 'fixture-owner' }) }));
vi.mock('./IntroPosterSheet', () => ({ IntroPosterSheet: () => null }));

import Page, { metadata } from './page';

const id = 'a3573000-0000-4000-8000-000000000010';
const render = () => Page({ params: Promise.resolve({ id }) });

describe('owner introduction poster', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('returns not-found for a non-owner', async () => {
    owner.mockResolvedValueOnce(null);
    await expect(render()).rejects.toThrow('not_found');
    expect(redirect).not.toHaveBeenCalled();
  });

  it('returns to the introduction settings when there is no effective publication', async () => {
    owner.mockResolvedValueOnce({ public: false });
    await expect(render()).rejects.toThrow('redirected');
    expect(redirect).toHaveBeenCalledWith(`/t/${id}?step=resources&sub=intro`);
  });

  it('can render while the introduction is public and the scores are private', async () => {
    const intro = { code: 'hero-fixture', schedulePublished: false };
    owner.mockResolvedValueOnce({ public: true, intro });
    expect((await render()).props).toEqual({ tournamentId: id, intro, stageSummaries: [] });
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});
