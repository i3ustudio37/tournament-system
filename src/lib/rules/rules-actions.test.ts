import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: vi.fn() }));
vi.mock('@/lib/tournaments/queries', () => ({ listTournaments: vi.fn() }));
vi.mock('@/lib/rules/repository', () => ({
  ownsTournament: vi.fn(),
  readRules: vi.fn(),
  readRulesForTournaments: vi.fn(),
  saveRulesDocument: vi.fn(),
  setRulesPublic: vi.fn(),
}));

import { revalidatePath } from 'next/cache';

import {
  listCopySources,
  loadCopySource,
  saveRules,
  setRulesPublicAction,
} from '@/app/(app)/t/[id]/rules/actions';
import { requireUser } from '@/lib/supabase/auth';
import { listTournaments } from '@/lib/tournaments/queries';

import { createDefaultRulesDocument, toStoredRules } from './model';
import type { RulesRecord } from './records';
import {
  ownsTournament,
  readRules,
  readRulesForTournaments,
  saveRulesDocument,
  setRulesPublic,
} from './repository';

const TARGET = '11111111-1111-4111-8111-111111111111';
const SOURCE = '22222222-2222-4222-8222-222222222222';
const STRANGER = '33333333-3333-4333-8333-333333333333';
const CONFLICT = '競賽規程已在其他分頁或裝置修改。';
const NOT_FOUND = '找不到這場賽事，或賽事已刪除。';

const sections = toStoredRules(createDefaultRulesDocument());

function record(overrides: Partial<RulesRecord> = {}): RulesRecord {
  const document = createDefaultRulesDocument();
  document.sections[0] = { key: 'purpose', hidden: false, body: '推廣滾球' };

  return {
    tournamentId: SOURCE,
    document,
    registration: {
      deadline: '2020-01-01',
      url: 'https://forms.example.com/a',
      contacts: [{ name: '風松君', phone: '0912-345-678', email: null }],
      entryFee: '每隊 600 元',
    },
    awardRule: [{ minTeams: 3, places: 1 }],
    revision: 4,
    publishedAt: '2026-10-01T00:00:00Z',
    contentUpdatedAt: '2026-10-01T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireUser).mockResolvedValue({ id: 'owner' } as never);
  vi.mocked(ownsTournament).mockImplementation(async (id) => id === TARGET || id === SOURCE);
  vi.mocked(saveRulesDocument).mockResolvedValue({ ok: true, revision: 5 });
  vi.mocked(readRules).mockResolvedValue(record());
});

describe('saveRules', () => {
  it('validates and saves the chapters for the owner, then revalidates', async () => {
    const result = await saveRules(TARGET, 4, { sections });

    expect(result).toMatchObject({ ok: true, revision: 5 });
    expect(ownsTournament).toHaveBeenCalledWith(TARGET, 'owner');
    expect(saveRulesDocument).toHaveBeenCalledWith(TARGET, 'owner', 4, createDefaultRulesDocument(), {});
    expect(revalidatePath).toHaveBeenCalledWith(`/t/${TARGET}/rules`);
  });

  it('inserts when there is no row yet (null revision)', async () => {
    await saveRules(TARGET, null, { sections });
    expect(vi.mocked(saveRulesDocument).mock.calls[0][2]).toBeNull();
  });

  it('passes validated copied fields, built key by key; null clears', async () => {
    await saveRules(TARGET, 4, {
      sections,
      copiedFields: { entryFee: '每隊 600 元', registrationUrl: null, contacts: [{ name: '甲', phone: null, email: null }] },
    });

    expect(vi.mocked(saveRulesDocument).mock.calls[0][4]).toEqual({
      entryFee: '每隊 600 元',
      registrationUrl: null,
      contacts: [{ name: '甲', phone: null, email: null }],
    });
  });

  it('refuses a tournament the user does not own without writing', async () => {
    const result = await saveRules(STRANGER, 4, { sections });

    expect(result).toEqual({ ok: false, error: NOT_FOUND });
    expect(saveRulesDocument).not.toHaveBeenCalled();
  });

  it.each([-1, 1.5, '4', undefined])('treats a malformed revision %o as a conflict', async (revision) => {
    expect(await saveRules(TARGET, revision, { sections })).toEqual({ ok: false, error: CONFLICT, conflict: true });
    expect(saveRulesDocument).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown copiedFields key', { sections, copiedFields: { entryFee: 'x', publishedAt: '2026-01-01' } }],
    ['a __proto__ copiedFields key', { sections, copiedFields: JSON.parse('{"__proto__":{"entryFee":"x"}}') }],
    ['a javascript: link', { sections, copiedFields: { registrationUrl: 'javascript:alert(1)' } }],
    ['four contacts', { sections, copiedFields: { contacts: [{ name: '甲' }, { name: '乙' }, { name: '丙' }, { name: '丁' }] } }],
    ['an unknown draft key', { sections, publishedAt: '2026-01-01' }],
    ['a missing sections key', { copiedFields: {} }],
    ['a non-object draft', 'x'],
    ['an extra section property', { sections: { version: 1, sections: [{ key: 'purpose', hidden: false, body: '', html: '<b>' }] } }],
    ['a string hidden flag', { sections: { version: 1, sections: [{ key: 'purpose', hidden: 'false', body: '' }] } }],
  ])('rejects %s without writing', async (_label, draft) => {
    const result = await saveRules(TARGET, 4, draft);

    expect(result.ok).toBe(false);
    expect(saveRulesDocument).not.toHaveBeenCalled();
  });

  it('points a section error at its chapter', async () => {
    const result = await saveRules(TARGET, 4, {
      sections: { version: 1, sections: [{ key: 'custom:abcdef01', hidden: false, title: '', body: '' }] },
    });

    expect(result).toMatchObject({ ok: false, sectionKey: 'custom:abcdef01', field: 'title' });
  });

  it('reports a lost CAS as a plain conflict message', async () => {
    vi.mocked(saveRulesDocument).mockResolvedValue({ ok: false, reason: 'conflict', error: 'x' });

    expect(await saveRules(TARGET, 4, { sections })).toEqual({ ok: false, error: CONFLICT, conflict: true });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('reports a repository ownership refusal as not found', async () => {
    vi.mocked(saveRulesDocument).mockResolvedValue({ ok: false, reason: 'not_owner', error: 'x' });

    expect(await saveRules(TARGET, 4, { sections })).toEqual({ ok: false, error: NOT_FOUND });
  });
});

describe('setRulesPublicAction', () => {
  it('switches the owner rules and returns the new state', async () => {
    vi.mocked(setRulesPublic).mockResolvedValue({ ok: true, publishedAt: '2026-10-08T00:00:00Z' });

    expect(await setRulesPublicAction(TARGET, true)).toEqual({ ok: true, publishedAt: '2026-10-08T00:00:00Z' });
    expect(setRulesPublic).toHaveBeenCalledWith(TARGET, true);
  });

  it('refuses a non-owner and a non-boolean switch', async () => {
    expect(await setRulesPublicAction(STRANGER, true)).toEqual({ ok: false, error: NOT_FOUND });
    expect((await setRulesPublicAction(TARGET, 'true')).ok).toBe(false);
    expect(setRulesPublic).not.toHaveBeenCalled();
  });

  it('explains why the rules cannot be public', async () => {
    vi.mocked(setRulesPublic).mockResolvedValue({ ok: false, code: 'no_rules' });
    expect(await setRulesPublicAction(TARGET, true)).toEqual({ ok: false, error: '請先儲存規程，再公開。' });
  });
});

describe('listCopySources', () => {
  it('lists only the owner’s other tournaments, via listTournaments(user.id)', async () => {
    vi.mocked(listTournaments).mockResolvedValue([
      { id: TARGET, name: '本場', eventDate: null, venue: null, publicSlug: 'a', isPublic: false, createdAt: '', teamCount: 0 },
      { id: SOURCE, name: '上一場', eventDate: '2025-11-28', venue: null, publicSlug: 'b', isPublic: true, createdAt: '', teamCount: 0 },
    ] as never);
    vi.mocked(readRulesForTournaments).mockResolvedValue(new Map([[SOURCE, record()]]));

    const result = await listCopySources(TARGET);

    expect(listTournaments).toHaveBeenCalledWith('owner');
    expect(readRulesForTournaments).toHaveBeenCalledWith([SOURCE]);
    expect(result.ok && result.sources.map((source) => source.id)).toEqual([SOURCE]);
    expect(result.ok && result.sources[0]).toMatchObject({ hasRules: true, deadlinePast: true });
    // Flags only: the rules themselves never leave the server here.
    expect(JSON.stringify(result)).not.toContain('推廣滾球');
    expect(JSON.stringify(result)).not.toContain('0912');
  });

  it('refuses a target the user does not own', async () => {
    expect(await listCopySources(STRANGER)).toEqual({ ok: false, error: NOT_FOUND });
    expect(listTournaments).not.toHaveBeenCalled();
  });
});

describe('loadCopySource', () => {
  it('returns only the checked items of an owned source', async () => {
    const result = await loadCopySource(TARGET, SOURCE, ['entryFee', 'contacts']);

    expect(result).toEqual({
      ok: true,
      payload: { entryFee: '每隊 600 元', contacts: [{ name: '風松君', phone: '0912-345-678', email: null }] },
    });
    expect(ownsTournament).toHaveBeenCalledWith(TARGET, 'owner');
    expect(ownsTournament).toHaveBeenCalledWith(SOURCE, 'owner');
    expect(readRules).toHaveBeenCalledWith(SOURCE, 'owner');
  });

  it('never returns the public state', async () => {
    const result = await loadCopySource(TARGET, SOURCE, ['sectionsContent', 'sectionsLayout', 'awardRule', 'entryFee', 'contacts', 'registrationDeadline', 'registrationUrl']);

    expect(JSON.stringify(result)).not.toContain('publishedAt');
    expect(JSON.stringify(result)).not.toContain('revision');
  });

  it.each([
    ['a source owned by someone else', TARGET, STRANGER],
    ['a target owned by someone else', STRANGER, SOURCE],
  ])('refuses %s without reading rules', async (_label, target, source) => {
    expect(await loadCopySource(target, source, ['entryFee'])).toEqual({ ok: false, error: NOT_FOUND });
    expect(readRules).not.toHaveBeenCalled();
  });

  it('refuses copying a tournament onto itself', async () => {
    expect((await loadCopySource(TARGET, TARGET, ['entryFee'])).ok).toBe(false);
    expect(ownsTournament).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown item', ['entryFee', 'publishedAt']],
    ['__proto__', ['__proto__']],
    ['constructor', ['constructor']],
    ['no items', []],
    ['a non-array', 'entryFee'],
  ])('refuses %s', async (_label, items) => {
    expect((await loadCopySource(TARGET, SOURCE, items)).ok).toBe(false);
    expect(readRules).not.toHaveBeenCalled();
  });

  it('refuses an item the source never filled, and a source without rules', async () => {
    vi.mocked(readRules).mockResolvedValue(record({ registration: { deadline: null, url: null, contacts: [], entryFee: null } }));
    expect((await loadCopySource(TARGET, SOURCE, ['entryFee'])).ok).toBe(false);

    vi.mocked(readRules).mockResolvedValue(null);
    expect((await loadCopySource(TARGET, SOURCE, ['sectionsLayout'])).ok).toBe(false);
  });

  it('refuses malformed ids', async () => {
    expect((await loadCopySource('../x', SOURCE, ['entryFee'])).ok).toBe(false);
    expect(ownsTournament).not.toHaveBeenCalled();
  });
});
