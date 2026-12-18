import { expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/auth', () => ({ requireUser: async () => ({ id: 'organizer' }) }));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: async () => ({ name: '秋季公開賽' }) }));
vi.mock('@/lib/tournaments/publication-overview', () => ({
  loadPublishOverview: async () => ({ checklist: { ready: true } }),
}));
vi.mock('@/lib/tournaments/directory-setting', () => ({
  readDirectorySetting: async () => { throw new Error('directory unavailable'); },
}));
vi.mock('@/lib/intro/owner-read', () => ({ readOwnerIntro: async () => ({ public: true }) }));
vi.mock('@/app/(app)/t/[id]/actions', () => ({ updateDirectorySetting: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/publish/actions', () => ({
  cancelTournament: vi.fn(), publishTournament: vi.fn(), renameTournamentSlug: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/publish/PublishControls', () => ({ PublishControls: vi.fn() }));

import PublishPage from '@/app/(app)/t/[id]/publish/page';
import { publishTournament } from '@/app/(app)/t/[id]/publish/actions';

it('keeps the publish overview and action when the directory read fails', async () => {
  const page = await PublishPage({
    params: Promise.resolve({ id: '11111111-1111-4111-8111-111111111111' }),
  });
  expect(page.props).toMatchObject({
    listedInDirectory: null,
    introPublic: true,
    overview: { checklist: { ready: true } },
    publish: publishTournament,
  });
});
