import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { createClient } from '@/lib/supabase/server';

import { createDefaultRulesDocument } from './model';
import {
  RULES_CONFLICT_ERROR,
  readRules,
  saveRulesDocument,
  saveRulesRegistration,
  setRulesPublic,
} from './repository';

type Result = { data: unknown; error: unknown };

function mockClient(rules: Result, options: { owned?: boolean; rpc?: Result } = {}) {
  const owner = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: options.owned === false ? null : { id: 't' }, error: null }),
  };
  const table = {
    select: vi.fn().mockReturnThis(),
    insert: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue(rules),
  };
  const from = vi.fn((name: string) => (name === 'tournaments' ? owner : table));
  const rpc = vi.fn().mockResolvedValue(options.rpc ?? { data: null, error: null });
  vi.mocked(createClient).mockResolvedValue({ from, rpc } as never);
  return { owner, table, from, rpc };
}

const registration = {
  deadline: '2026-11-20',
  url: 'https://example.com/signup',
  contacts: [{ name: '王', phone: null, email: null }],
  entryFee: '1800 元',
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('readRules', () => {
  it('returns null when the tournament has no rules row yet', async () => {
    const { table, owner } = mockClient({ data: null, error: null });
    await expect(readRules('t', 'u')).resolves.toBeNull();
    expect(owner.eq).toHaveBeenCalledWith('owner_id', 'u');
    expect(table.eq).toHaveBeenCalledWith('tournament_id', 't');
  });

  it('normalizes a stored row', async () => {
    mockClient({
      data: {
        tournament_id: 't',
        sections: { version: 1, sections: [] },
        registration_deadline: null,
        registration_url: null,
        contacts: [],
        entry_fee: null,
        award_rule: null,
        revision: 2,
        published_at: '2026-10-08T00:00:00Z',
        content_updated_at: '2026-10-07T00:00:00Z',
      },
      error: null,
    });
    await expect(readRules('t', 'u')).resolves.toMatchObject({
      document: createDefaultRulesDocument(),
      revision: 2,
      publishedAt: '2026-10-08T00:00:00Z',
    });
  });

  it('throws on a read error, a non-owner, or a row that fails validation', async () => {
    mockClient({ data: null, error: { code: '500', message: 'x' } });
    await expect(readRules('t', 'u')).rejects.toThrow();

    const { table } = mockClient({ data: null, error: null }, { owned: false });
    await expect(readRules('t', 'u')).rejects.toThrow();
    expect(table.select).not.toHaveBeenCalled();

    mockClient({ data: { tournament_id: 't', sections: { version: 9 }, contacts: [], revision: 0 }, error: null });
    await expect(readRules('t', 'u')).rejects.toThrow();
  });
});

describe('saveRulesDocument', () => {
  it('inserts the first save with the stored document and returns revision 0', async () => {
    const { table } = mockClient({ data: { revision: 0 }, error: null });
    const document = createDefaultRulesDocument();

    await expect(saveRulesDocument('t', 'u', null, document)).resolves.toEqual({ ok: true, revision: 0 });
    expect(table.insert).toHaveBeenCalledWith({
      tournament_id: 't',
      sections: { version: 1, sections: document.sections.map((s) => ({ key: s.key, hidden: false, body: '' })) },
    });
    expect(table.update).not.toHaveBeenCalled();
  });

  it('updates with a revision CAS, together with only the copied fields', async () => {
    const { table } = mockClient({ data: { revision: 6 }, error: null });

    await expect(
      saveRulesDocument('t', 'u', 5, createDefaultRulesDocument(), { entryFee: '500 元', awardRule: null }),
    ).resolves.toEqual({ ok: true, revision: 6 });
    const written = table.update.mock.calls[0][0];
    expect(Object.keys(written).sort()).toEqual(['award_rule', 'entry_fee', 'sections']);
    expect(written).toMatchObject({ entry_fee: '500 元', award_rule: null });
    expect(table.eq).toHaveBeenCalledWith('tournament_id', 't');
    expect(table.eq).toHaveBeenCalledWith('revision', 5);
  });

  it('reports a lost CAS (0 rows) as a conflict', async () => {
    mockClient({ data: null, error: null });
    await expect(saveRulesDocument('t', 'u', 5, createDefaultRulesDocument())).resolves.toEqual({
      ok: false,
      reason: 'conflict',
      error: RULES_CONFLICT_ERROR,
    });
  });

  it('reports a racing first INSERT (23505) as the same conflict', async () => {
    mockClient({ data: null, error: { code: '23505', message: 'duplicate key' } });
    await expect(saveRulesDocument('t', 'u', null, createDefaultRulesDocument())).resolves.toMatchObject({
      ok: false,
      reason: 'conflict',
    });
  });

  it('keeps other database errors apart from conflicts', async () => {
    mockClient({ data: null, error: { code: '23514', message: 'check' } });
    await expect(saveRulesDocument('t', 'u', 1, createDefaultRulesDocument())).resolves.toMatchObject({
      ok: false,
      reason: 'error',
    });
  });

  it.each([
    ['tournament_rules_registration_opens_exclusive', 'opensAt'],
    ['tournament_rules_registration_chronology', 'opensAt'],
    ['tournament_rules_registration_opens_sane', 'opensAt'],
    ['tournament_rules_registration_closes_sane', 'closesAt'],
  ])('maps only named L1 check %s to a field', async (constraint, field) => {
    mockClient({ data: null, error: { code: '23514', message: `new row for relation "tournament_rules" violates check constraint "${constraint}"` } });
    const result = await saveRulesDocument('t', 'u', 1, createDefaultRulesDocument());
    expect(result).toMatchObject({ ok: false, reason: 'field', field });
    expect(JSON.stringify(result)).not.toContain(constraint);
  });

  it('keeps lookalike constraint names generic', async () => {
    mockClient({ data: null, error: { code: '23514', message: 'new row for relation "tournament_rules" violates check constraint "tournament_rules_registration_opens_sane_extra"' } });
    await expect(saveRulesDocument('t', 'u', 1, createDefaultRulesDocument())).resolves.toMatchObject({ ok: false, reason: 'error' });
  });

  it('refuses a non-owner without writing, and a malformed revision as a conflict', async () => {
    const { table } = mockClient({ data: { revision: 1 }, error: null }, { owned: false });
    await expect(saveRulesDocument('t', 'u', 0, createDefaultRulesDocument())).resolves.toMatchObject({
      ok: false,
      reason: 'not_owner',
    });
    expect(table.update).not.toHaveBeenCalled();

    await expect(saveRulesDocument('t', 'u', -1, createDefaultRulesDocument())).resolves.toMatchObject({
      reason: 'conflict',
    });
    await expect(saveRulesDocument('t', 'u', 1.5, createDefaultRulesDocument())).resolves.toMatchObject({
      reason: 'conflict',
    });
  });
});

describe('saveRulesRegistration', () => {
  it('inserts the five fields without sections (database default) when there is no row', async () => {
    const { table } = mockClient({ data: { revision: 0 }, error: null });

    await expect(
      saveRulesRegistration('t', 'u', null, registration, [{ minTeams: 3, places: 1 }]),
    ).resolves.toEqual({ ok: true, revision: 0 });
    expect(table.insert).toHaveBeenCalledWith({
      tournament_id: 't',
      registration_closes_at: '2026-11-20T23:59:00+08:00',
      registration_url: 'https://example.com/signup',
      contacts: [{ name: '王', phone: null, email: null }],
      entry_fee: '1800 元',
      award_rule: [{ minTeams: 3, places: 1 }],
    });
  });

  it('updates the five fields with a revision CAS', async () => {
    const { table } = mockClient({ data: null, error: null });

    await expect(saveRulesRegistration('t', 'u', 3, registration, null)).resolves.toMatchObject({
      ok: false,
      reason: 'conflict',
    });
    expect(Object.keys(table.update.mock.calls[0][0]).sort()).toEqual([
      'award_rule',
      'contacts',
      'entry_fee',
      'registration_closes_at',
      'registration_url',
    ]);
    expect(table.eq).toHaveBeenCalledWith('revision', 3);
  });
});

describe('setRulesPublic', () => {
  it('calls set_rules_public_v1 and reads the answer strictly', async () => {
    const { rpc } = mockClient(
      { data: null, error: null },
      { rpc: { data: { ok: true, publishedAt: '2026-10-08T00:00:00+00:00' }, error: null } },
    );
    await expect(setRulesPublic('t', true)).resolves.toEqual({ ok: true, publishedAt: '2026-10-08T00:00:00+00:00' });
    expect(rpc).toHaveBeenCalledWith('set_rules_public_v1', { p_tournament_id: 't', p_public: true });

    mockClient({ data: null, error: null }, { rpc: { data: { ok: false, code: 'empty_rules' }, error: null } });
    await expect(setRulesPublic('t', true)).resolves.toEqual({ ok: false, code: 'empty_rules' });

    mockClient({ data: null, error: null }, { rpc: { data: null, error: { code: '42501', message: 'denied' } } });
    await expect(setRulesPublic('t', false)).resolves.toEqual({ ok: false, code: 'error' });
  });
});
