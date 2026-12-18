import { describe, expect, it } from 'vitest';

import { createDefaultRulesDocument, normalizeRulesDocument } from './model';
import {
  copiedFieldColumns,
  readRulesRow,
  readSetRulesPublicResponse,
  registrationColumns,
  type RulesRow,
} from './records';

const row = (overrides: Partial<RulesRow> = {}): RulesRow => ({
  tournament_id: 't',
  sections: { version: 1, sections: [] },
  registration_deadline: '2026-11-20',
  registration_url: 'https://example.com/signup',
  contacts: [{ name: '王', phone: '0912345678' }],
  entry_fee: '1800 元',
  award_rule: [{ minTeams: 3, places: 1 }],
  revision: 4,
  published_at: null,
  content_updated_at: '2026-10-08T00:00:00Z',
  ...overrides,
});

describe('readRulesRow', () => {
  it('normalizes the stored row (default chapters filled, contacts completed)', () => {
    expect(readRulesRow(row())).toEqual({
      tournamentId: 't',
      document: createDefaultRulesDocument(),
      registration: {
        deadline: '2026-11-20',
        url: 'https://example.com/signup',
        contacts: [{ name: '王', phone: '0912345678', email: null }],
        entryFee: '1800 元',
      },
      awardRule: [{ minTeams: 3, places: 1 }],
      revision: 4,
      publishedAt: null,
      contentUpdatedAt: '2026-10-08T00:00:00Z',
    });
  });

  it('loads values SQL accepted even when the stricter write validation would refuse them', () => {
    // `%` in the host: the SQL CHECK accepts it, new URL() does not. The editor must still open.
    const record = readRulesRow(
      row({
        registration_url: 'https://exa%mple.com',
        contacts: [{ name: ' 王', phone: null }],
      }),
    );
    expect(record).not.toBeNull();
    expect(record!.registration.url).toBe('https://exa%mple.com');
    expect(record!.registration.contacts).toEqual([{ name: ' 王', phone: null, email: null }]);
  });

  it('loads a document the size check refuses (filled built-ins push it over) instead of failing', () => {
    // 16 custom chapters: 261484 bytes as stored (SQL accepts), 262191 once the 14 built-ins are filled in.
    const body = '\u{20000}'.repeat(4067);
    const sections = Array.from({ length: 16 }, (_, index) => ({
      key: `custom:${index.toString(16).padStart(8, '0')}`,
      hidden: false,
      title: '章',
      body,
    }));
    expect(normalizeRulesDocument({ version: 1, sections }).ok).toBe(false);
    const record = readRulesRow(row({ sections: { version: 1, sections } }));
    expect(record).not.toBeNull();
    expect(record!.document.sections).toHaveLength(30);
  });

  it('still refuses a row that is not the stored shape', () => {
    expect(readRulesRow(row({ sections: { version: 1 } }))).toBeNull();
    expect(readRulesRow(row({ sections: 'x' }))).toBeNull();
    expect(readRulesRow(row({ revision: -1 }))).toBeNull();
  });
});

describe('copiedFieldColumns', () => {
  it('writes only the copied keys, null clears', () => {
    expect(copiedFieldColumns({})).toEqual({});
    expect(copiedFieldColumns({ entryFee: null, awardRule: [{ minTeams: 3, places: 1 }] })).toEqual({
      entry_fee: null,
      award_rule: [{ minTeams: 3, places: 1 }],
    });
    expect(
      copiedFieldColumns({
        registrationPeriod: { opensAt: '2026-11-19T00:30', opensImmediately: false, closesAt: '2026-11-20T18:30' },
        registrationUrl: null,
        contacts: [{ name: '王', phone: null, email: 'a@example.com' }],
      }),
    ).toEqual({
      registration_opens_at: '2026-11-19T00:30:00+08:00',
      registration_opens_immediately: false,
      registration_closes_at: '2026-11-20T18:30:00+08:00',
      registration_url: null,
      contacts: [{ name: '王', phone: null, email: 'a@example.com' }],
    });
  });

  it('never turns extra or inherited properties into columns', () => {
    const copied = JSON.parse('{"__proto__": {"published_at": "x"}, "revision": 9, "entryFee": "1"}');
    expect(copiedFieldColumns(copied)).toEqual({ entry_fee: '1' });

    const contacts = [{ name: '王', phone: null, email: null, extra: 'x' }];
    expect(copiedFieldColumns({ contacts }).contacts).toEqual([{ name: '王', phone: null, email: null }]);
  });
});

describe('registrationColumns', () => {
  it('names all five columns', () => {
    expect(
      registrationColumns({ deadline: null, url: null, contacts: [], entryFee: null }, null),
    ).toEqual({ registration_closes_at: null, registration_url: null, contacts: [], entry_fee: null, award_rule: null });
  });
});

describe('readSetRulesPublicResponse', () => {
  it('reads success and the four refusal codes', () => {
    expect(readSetRulesPublicResponse({ ok: true, publishedAt: '2026-10-08T01:02:03+00:00' })).toEqual({
      ok: true,
      publishedAt: '2026-10-08T01:02:03+00:00',
    });
    expect(readSetRulesPublicResponse({ ok: true, publishedAt: null })).toEqual({ ok: true, publishedAt: null });
    for (const code of ['invalid', 'not_found', 'no_rules', 'empty_rules']) {
      expect(readSetRulesPublicResponse({ ok: false, code })).toEqual({ ok: false, code });
    }
  });

  it('treats anything else as an error', () => {
    for (const raw of [
      null,
      [],
      'x',
      { ok: true },
      { ok: true, publishedAt: 'not a date' },
      { ok: true, publishedAt: null, extra: 1 },
      { ok: false, code: 'other' },
      { ok: false },
    ]) {
      expect(readSetRulesPublicResponse(raw)).toEqual({ ok: false, code: 'error' });
    }
  });
});
