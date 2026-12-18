import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: vi.fn() }));
vi.mock('@/lib/teams/repository', () => ({ getTournamentDetail: vi.fn() }));
vi.mock('@/lib/rules/repository', () => ({
  RULES_CONFLICT_ERROR: '規程已在其他分頁或裝置修改，請重新整理。',
  saveRulesRegistration: vi.fn(),
}));

import { revalidatePath } from 'next/cache';

import { saveRegistration } from '@/app/(app)/t/[id]/registration-actions';
import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail } from '@/lib/teams/repository';

import { saveRulesRegistration } from './repository';

const TOURNAMENT_ID = '11111111-1111-4111-8111-111111111111';
const CONFLICT = '規程已在其他分頁或裝置修改，請重新整理。';

const values = {
  deadline: ' 2026-11-20 ',
  url: ' https://forms.example.com/apply ',
  contacts: [
    { name: ' 風松君 ', phone: ' 0912-345-678 ', email: ' ming@example.com ' },
    { name: '', phone: '', email: '' },
  ],
  entryFee: '　每隊 600 元　',
  awardRule: [{ minTeams: 3, places: 1 }, { minTeams: 6, places: 2 }],
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireUser).mockResolvedValue({ id: 'owner' } as never);
  vi.mocked(getTournamentDetail).mockResolvedValue({ id: TOURNAMENT_ID, publicSlug: 'l1-fixture' } as never);
  vi.mocked(saveRulesRegistration).mockResolvedValue({ ok: true, revision: 4 });
});

describe('saveRegistration', () => {
  it('trims, validates and saves for the owner, then revalidates', async () => {
    const result = await saveRegistration(TOURNAMENT_ID, 3, values);

    expect(result).toMatchObject({ ok: true, revision: 4, savedAt: expect.any(Number) });
    expect(getTournamentDetail).toHaveBeenCalledWith(TOURNAMENT_ID, 'owner');
    expect(saveRulesRegistration).toHaveBeenCalledWith(
      TOURNAMENT_ID,
      'owner',
      3,
      {
        deadline: '2026-11-20',
        url: 'https://forms.example.com/apply',
        contacts: [{ name: '風松君', phone: '0912-345-678', email: 'ming@example.com' }],
        entryFee: '每隊 600 元',
      },
      [{ minTeams: 3, places: 1 }, { minTeams: 6, places: 2 }],
    );
    expect(revalidatePath).toHaveBeenCalledWith(`/t/${TOURNAMENT_ID}`);
    expect(revalidatePath).toHaveBeenCalledWith('/p/l1-fixture/intro');
  });

  it('passes exact Taipei minutes to the shared write and returns a fixed database field error', async () => {
    const period = { opensAt: null, opensImmediately: true, closesAt: '2026-12-13T18:30' };
    vi.mocked(saveRulesRegistration).mockResolvedValue({ ok: false, reason: 'field', field: 'closesAt', error: '請輸入有效的報名期限日期與時間。' });
    await expect(saveRegistration(TOURNAMENT_ID, 3, period)).resolves.toMatchObject({ ok: false, field: 'closesAt' });
    expect(saveRulesRegistration).toHaveBeenCalledWith(TOURNAMENT_ID, 'owner', 3, expect.objectContaining({ period }), null);
  });

  it('inserts when there is no rules row yet (null revision), clearing blank fields', async () => {
    await saveRegistration(TOURNAMENT_ID, null, { deadline: '', url: '', contacts: [], entryFee: '', awardRule: [] });

    expect(saveRulesRegistration).toHaveBeenCalledWith(
      TOURNAMENT_ID,
      'owner',
      null,
      { deadline: null, url: null, contacts: [], entryFee: null },
      null,
    );
  });

  it('refuses a tournament the user does not own without writing', async () => {
    vi.mocked(getTournamentDetail).mockResolvedValue(null);

    const result = await saveRegistration(TOURNAMENT_ID, 3, values);

    expect(result).toEqual({ ok: false, error: '找不到這場賽事，或賽事已刪除。' });
    expect(saveRulesRegistration).not.toHaveBeenCalled();
  });

  it('refuses a malformed tournament id before reading anything', async () => {
    const result = await saveRegistration('../other', 3, values);

    expect(result.ok).toBe(false);
    expect(getTournamentDetail).not.toHaveBeenCalled();
    expect(saveRulesRegistration).not.toHaveBeenCalled();
  });

  it.each([-1, 1.5, '3', Number.NaN, undefined])('treats a malformed revision %o as a conflict', async (revision) => {
    const result = await saveRegistration(TOURNAMENT_ID, revision, values);

    expect(result).toEqual({ ok: false, error: CONFLICT, conflict: true });
    expect(saveRulesRegistration).not.toHaveBeenCalled();
  });

  it.each([
    [{ url: 'http://forms.example.com' }, 'url'],
    [{ url: 'javascript:alert(1)' }, 'url'],
    [{ url: 'https://user@evil.example.com' }, 'url'],
    [{ url: 'https://example.com/<script>' }, 'url'],
    [{ deadline: '2026-02-30' }, 'deadline'],
    [{ contacts: [{ name: '', phone: '0912345678', email: '' }] }, 'contacts.0.name'],
    [{ contacts: [{ name: '甲', phone: 'call me', email: '' }] }, 'contacts.0.phone'],
    [{ contacts: [{ name: '甲', phone: '', email: 'a@b' }] }, 'contacts.0.email'],
    [{ contacts: [{ name: '甲', phone: '', email: '', role: 'x' }] }, 'contacts.0'],
    [{ contacts: [{ name: '甲' }, { name: '乙' }, { name: '丙' }, { name: '丁' }] }, 'contacts'],
    [{ entryFee: '第一行\n第二行' }, 'entryFee'],
    [{ awardRule: [{ minTeams: 6, places: 2 }, { minTeams: 3, places: 1 }] }, 'awardRule.1.minTeams'],
    [{ awardRule: [{ minTeams: 3, places: 17 }] }, 'awardRule.0.places'],
    [{ awardRule: [{ minTeams: '3', places: 1 }] }, 'awardRule.0.minTeams'],
  ])('rejects invalid input %o without writing', async (override, field) => {
    const result = await saveRegistration(TOURNAMENT_ID, 3, { ...values, ...override });

    expect(result).toMatchObject({ ok: false, field });
    expect(saveRulesRegistration).not.toHaveBeenCalled();
  });

  it('rejects a contact row carrying a __proto__ key', async () => {
    const contacts = JSON.parse('[{"name":"甲","__proto__":{"admin":true}}]') as unknown;

    const result = await saveRegistration(TOURNAMENT_ID, 3, { ...values, contacts });

    expect(result).toMatchObject({ ok: false, field: 'contacts.0' });
    expect(saveRulesRegistration).not.toHaveBeenCalled();
  });

  it.each([
    ['not an object', 'x'],
    ['an array', []],
    ['an unknown key', { ...values, publishedAt: '2026-01-01' }],
    ['an oversized list', { ...values, contacts: Array.from({ length: 21 }, () => ({ name: '' })) }],
  ])('rejects %s as malformed without writing', async (_label, input) => {
    const result = await saveRegistration(TOURNAMENT_ID, 3, input);

    expect(result.ok).toBe(false);
    expect(saveRulesRegistration).not.toHaveBeenCalled();
  });

  it('reports a lost CAS as the conflict message', async () => {
    vi.mocked(saveRulesRegistration).mockResolvedValue({ ok: false, reason: 'conflict', error: CONFLICT });

    const result = await saveRegistration(TOURNAMENT_ID, 3, values);

    expect(result).toEqual({ ok: false, error: CONFLICT, conflict: true });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('reports a repository ownership refusal as not found', async () => {
    vi.mocked(saveRulesRegistration).mockResolvedValue({ ok: false, reason: 'not_owner', error: '儲存失敗，請稍後再試一次。' });

    const result = await saveRegistration(TOURNAMENT_ID, 3, values);

    expect(result).toEqual({ ok: false, error: '找不到這場賽事，或賽事已刪除。' });
  });

  it('passes a generic write error through', async () => {
    vi.mocked(saveRulesRegistration).mockResolvedValue({ ok: false, reason: 'error', error: '儲存失敗，請稍後再試一次。' });

    const result = await saveRegistration(TOURNAMENT_ID, 3, values);

    expect(result).toEqual({ ok: false, error: '儲存失敗，請稍後再試一次。' });
  });

  it('returns a generic error when the ownership read fails', async () => {
    vi.mocked(getTournamentDetail).mockRejectedValue(new Error('network'));

    const result = await saveRegistration(TOURNAMENT_ID, 3, values);

    expect(result).toEqual({ ok: false, error: '無法儲存，請稍後再試。' });
    expect(saveRulesRegistration).not.toHaveBeenCalled();
  });
});
