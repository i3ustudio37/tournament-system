import { beforeEach, expect, it, vi } from 'vitest';
import { listTournaments } from './queries';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({ select: vi.fn(), eq: vi.fn(), order: vi.fn(), overrideTypes: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({
  from: () => ({ select: mocks.select }),
}) }));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.select.mockReturnValue({ eq: mocks.eq });
  mocks.eq.mockReturnValue({ order: mocks.order });
  mocks.order.mockReturnValue({ overrideTypes: mocks.overrideTypes });
});
it('uses calendar min/max across unordered event days without changing selected columns', async () => {
  const base = { id: 'cup', name: '賽事', venue: null, public_slug: 'cup', is_public: true, created_at: '', teams: [] };
  mocks.overrideTypes.mockResolvedValue({ error: null, data: [
    { ...base, event_days: [
      { day_date: '2026-11-15', day_order: 1 },
      { day_date: '2026-11-13', day_order: 3 },
      { day_date: '2026-11-14', day_order: 2 },
    ] },
    { ...base, id: 'empty', event_days: [] },
    { ...base, id: 'single', event_days: [{ day_date: '2026-11-14', day_order: 1 }] },
  ] });
  const rows = await listTournaments('owner');
  expect(rows.map(({ eventDate, eventEndDate }) => [eventDate, eventEndDate])).toEqual([
    ['2026-11-13', '2026-11-15'], [null, null], ['2026-11-14', '2026-11-14'],
  ]);
  expect(mocks.select).toHaveBeenCalledWith('id, name, venue, public_slug, is_public, created_at, teams(count), event_days(day_date, day_order)');
  expect(mocks.eq).toHaveBeenCalledWith('owner_id', 'owner');
});

it('derives draft progress from embedded owner data in one read', async () => {
  const base = {
    id: 'draft', name: '星芽盃', venue: null, public_slug: 'starfield', is_public: false, created_at: '',
    teams: [{ count: 12 }], event_days: [{ id: 'day-1', day_date: '2026-12-12', day_order: 1 }],
    courts: [{ court_no: 2 }],
  };
  const division = {
    id: 'open', name: '公開組', division_order: 1,
    division_courts: [{ court_no: 2 }], division_days: [{ event_day_id: 'day-1' }],
    division_roster_confirmations: [{ division_id: 'open' }], teams: [{ count: 12 }],
    stages: [{ matches: [{ count: 1400 }] }, { matches: [{ count: 0 }] }],
  };
  mocks.overrideTypes.mockResolvedValue({ error: null, data: [
    { ...base, divisions: [division] },
    { ...base, id: 'public', is_public: true, divisions: [division] },
    { ...base, id: 'roster', divisions: [{ ...division, division_roster_confirmations: [] }] },
  ] });
  const [draft, published, roster] = await listTournaments('owner', true);
  expect(mocks.select).toHaveBeenCalledTimes(1);
  expect(mocks.select.mock.calls[0][0]).toContain('division_roster_confirmations(division_id), teams(count), stages(matches(count))');
  expect(draft.setupProgress).toMatchObject({ number: 5, href: '/t/draft?step=generate' });
  expect(published.setupProgress).toBeUndefined();
  expect(roster.setupProgress).toMatchObject({ number: 3, href: '/t/roster/d/open/teams' });
});
