import { describe, expect, it } from 'vitest';
import { createDefaultRulesDocument } from '@/lib/rules/model';
import { mergeCopiedRules, projectCopySource } from '@/lib/rules/copy';
import { initialRegistrationPeriodDraft, registrationPeriodValues } from '@/lib/rules/registration-draft';
import { copiedFieldColumns } from '@/lib/rules/records';
import { parseCopiedFields } from '@/lib/rules/save-input';
import { registrationLocalMinute, validateRegistrationPeriod } from '@/lib/rules/validate';

const period = { opensAt: '2026-11-30T00:30', opensImmediately: false, closesAt: '2026-12-01T18:30' };
const registration = { deadline: '2026-12-01', url: null, entryFee: null, contacts: [], period };

describe('Taipei registration minutes', () => {
  it('reads UTC and offset timestamps in the Taipei calendar and preserves the exact minutes through copying', () => {
    expect(registrationLocalMinute('2026-11-29T16:30:00Z')).toBe(period.opensAt);
    expect(registrationLocalMinute('2026-12-01T10:30:00Z')).toBe(period.closesAt);
    const document = createDefaultRulesDocument();
    const items = ['registrationDeadline'] as const;
    const source = projectCopySource({ document, registration, awardRule: null }, items);
    const draft = mergeCopiedRules({ document, copiedFields: {} }, source, items);
    const copied = parseCopiedFields(draft.copiedFields);
    expect(copied.ok && copiedFieldColumns(copied.value)).toEqual({
      registration_opens_at: '2026-11-30T00:30:00+08:00', registration_opens_immediately: false,
      registration_closes_at: '2026-12-01T18:30:00+08:00',
    });
    expect(copiedFieldColumns({ registrationPeriod: { ...period, opensAt: null, opensImmediately: true } })).toMatchObject({
      registration_opens_at: null, registration_opens_immediately: true,
    });
  });

  it('presents default start and deadline times and builds the two calendar-minute values', () => {
    expect(initialRegistrationPeriodDraft(null)).toEqual({
      opensDate: '', opensTime: '00:00', opensImmediately: false, closesDate: '', closesTime: '23:59',
    });
    expect(registrationPeriodValues(initialRegistrationPeriodDraft(registration))).toEqual(period);
    expect(registrationPeriodValues(initialRegistrationPeriodDraft(null))).toEqual({ opensAt: null, opensImmediately: false, closesAt: null });
  });

  it.each([
    { ...period, opensAt: '2026-11-30T00:30:00' }, { ...period, opensAt: '2026-11-30T00:30+08:00' },
    { ...period, opensAt: '2026-11-30' }, { ...period, opensAt: '1999-12-31T23:59' },
    { ...period, opensAt: '2026-02-29T00:30' }, { ...period, opensAt: '2026-11-30T24:00' },
    { ...period, opensImmediately: 'false' }, { ...period, opensImmediately: true },
    { ...period, closesAt: '2026-11-30T00:29' }, { ...period, closesAt: '2101-01-01T00:00' },
    { opensAt: null, closesAt: null }, { ...period, extra: true },
  ])('refuses invalid values before saving and copying', (bad) => {
    expect(validateRegistrationPeriod(bad).ok).toBe(false);
    expect(parseCopiedFields({ registrationPeriod: bad }).ok).toBe(false);
  });
});
