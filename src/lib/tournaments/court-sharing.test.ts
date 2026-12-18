import { describe, expect, it } from 'vitest';

import {
  courtSharingFromRow,
  describeCourtSharing,
  divisionsShareCourts,
  LEGACY_COURT_SHARING,
  otherCourtSharing,
  parseCourtSharingForm,
} from './court-sharing';

describe('court sharing values (#44)', () => {
  it('reads a row and refuses values the database could not hold', () => {
    expect(courtSharingFromRow({ court_sharing: 'alternate', fill_idle_courts: false })).toEqual({
      mode: 'alternate',
      fillIdleCourts: false,
    });
    expect(courtSharingFromRow({ court_sharing: 'sequential', fill_idle_courts: true })).toEqual(LEGACY_COURT_SHARING);
    expect(courtSharingFromRow({ court_sharing: 'strict', fill_idle_courts: true })).toBeNull();
    expect(courtSharingFromRow({ court_sharing: 'alternate', fill_idle_courts: 'true' })).toBeNull();
    expect(courtSharingFromRow({ court_sharing: null, fill_idle_courts: null })).toBeNull();
  });

  it('parses the form strictly', () => {
    expect(parseCourtSharingForm('alternate', 'true')).toEqual({ mode: 'alternate', fillIdleCourts: true });
    expect(parseCourtSharingForm('sequential', 'false')).toEqual({ mode: 'sequential', fillIdleCourts: false });

    for (const [mode, fill] of [
      ['Alternate', 'true'],
      ['alternate ', 'true'],
      ['', 'true'],
      [null, 'true'],
      ['alternate', 'on'],
      ['alternate', ''],
      ['alternate', null],
      ['alternate', 'TRUE'],
    ]) {
      expect(parseCourtSharingForm(mode, fill)).toBeNull();
    }
  });

  it('describes the setting and its alternative', () => {
    expect(describeCourtSharing({ mode: 'alternate', fillIdleCourts: true })).toBe('輪流（空場往前補）');
    expect(describeCourtSharing({ mode: 'alternate', fillIdleCourts: false })).toBe('輪流（每輪盡量同時開打）');
    expect(describeCourtSharing({ mode: 'sequential', fillIdleCourts: false })).toBe('一組先打完');
    expect(otherCourtSharing({ mode: 'alternate', fillIdleCourts: false })).toEqual({
      mode: 'sequential',
      fillIdleCourts: false,
    });
    expect(otherCourtSharing(LEGACY_COURT_SHARING)).toEqual({ mode: 'alternate', fillIdleCourts: true });
    expect(otherCourtSharing({ mode: 'sequential', fillIdleCourts: false })).toEqual({
      mode: 'alternate',
      fillIdleCourts: true,
    });
  });

  it('detects a court listed by two divisions', () => {
    expect(divisionsShareCourts([])).toBe(false);
    expect(divisionsShareCourts([{ courtNos: [1, 2, 2] }])).toBe(false);
    expect(divisionsShareCourts([{ courtNos: [1, 2] }, { courtNos: [3, 4] }])).toBe(false);
    expect(divisionsShareCourts([{ courtNos: [1, 2] }, { courtNos: [3] }, { courtNos: [2, 5] }])).toBe(true);
  });
});
