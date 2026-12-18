import { describe, expect, it } from 'vitest';

import { buildQuickSetupPayload, validateQuickSetupDraft, type QuickSetupDraft } from './quick-setup';

const day = {
  date: '2028-02-29',
  startMinute: 480,
  endMinute: 1440,
  breaks: [{ startMinute: 720, durationMinutes: 60 }],
};
const division = { name: '公開組', templateId: 'groups-round-robin-final' as const, estimatedTeamCount: 12, dayNos: [1, 2] };
const seniorDivision = { name: '長青組', templateId: null, estimatedTeamCount: null, dayNos: [1, 2] };
const draft: QuickSetupDraft = {
  name: '　賽事\u00a0',
  venue: '　\u00a0',
  days: [{ ...day, date: '2028-03-01', breaks: [] }, day],
  courtCount: 2,
  divisions: [division, seniorDivision],
};

function makeBreaks(length: number, start = 600, step = 10) {
  return Array.from({ length }, (_, index) => ({ startMinute: start + index * step, durationMinutes: 5 }));
}

const maxDraft: QuickSetupDraft = {
  name: '賽'.repeat(120),
  venue: '場'.repeat(200),
  courtCount: 64,
  days: Array.from({ length: 14 }, (_, index) => ({
    ...day,
    date: new Date(Date.UTC(2028, 1, 29 + index)).toISOString().slice(0, 10),
    endMinute: 1080,
    breaks: makeBreaks(16),
  })),
  divisions: Array.from({ length: 32 }, (_, index) => ({
    ...division, name: `${'組'.repeat(78)}${String(index + 1).padStart(2, '0')}`, estimatedTeamCount: 200,
    dayNos: Array.from({ length: 14 }, (_, index) => index + 1),
  })),
};

describe('validateQuickSetupDraft', () => {
  it('normalizes names, collapses a blank venue, and sorts days without mutating the draft', () => {
    const result = validateQuickSetupDraft(draft);

    expect(result).toEqual({
      ok: true,
      value: { ...draft, name: '賽事', venue: null, days: [day, draft.days[0]] },
    });
    expect(draft.days[0].date).toBe('2028-03-01');
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 7])('accepts optional section combination %i', (mask) => {
    expect(validateQuickSetupDraft({
      ...draft,
      days: mask & 1 ? [] : draft.days,
      courtCount: mask & 2 ? 0 : draft.courtCount,
      divisions: mask & 4 ? [] : draft.divisions.map((item) => ({ ...item, dayNos: mask & 1 ? [] : item.dayNos })),
    }).ok).toBe(true);
  });

  it.each([
    ['draft', null],
    ['draft', { ...draft, owner_id: 'example' }],
    ['name', { ...draft, name: '　\u00a0' }],
    ['name', { ...draft, name: '\u200b\u200d' }],
    ['name', { ...draft, name: '賽'.repeat(121) }],
    ['venue', { ...draft, venue: false }],
    ['venue', { ...draft, venue: 'x'.repeat(201) }],
    ['days', { ...draft, days: [day, { ...day, date: '2029-03-02' }] }],
    ['days', { ...draft, days: [{ ...day, date: '2028-02-30' }] }],
    ['days', { ...draft, days: [{ ...day, date: '0000-01-01' }] }],
    ['days', { ...draft, days: [{ ...day, startMinute: 480.5 }] }],
    ['days', { ...draft, days: [{ ...day, endMinute: 480 }] }],
    ['days', { ...draft, days: [{ ...day, breaks: [{ startMinute: 1439, durationMinutes: 5 }] }] }],
    ['days', { ...draft, days: [{ ...day, breaks: [{ startMinute: 720, durationMinutes: 241 }] }] }],
    ['days', { ...draft, days: [{ ...day, breaks: [{ ...day.breaks[0], label: '午休' }] }] }],
    ['days', { ...draft, days: [{ ...day, breaks: [day.breaks[0], day.breaks[0]] }] }],
    ['days', { ...draft, days: Array.from({ length: 15 }, () => day) }],
    ['courtCount', { ...draft, courtCount: '2' }],
    ['courtCount', { ...draft, courtCount: true }],
    ['courtCount', { ...draft, courtCount: 65 }],
    ['divisions', { ...draft, divisions: [{ ...division, name: '　' }] }],
    ['divisions', { ...draft, divisions: [{ ...division, name: '組'.repeat(81) }] }],
    ['divisions', { ...draft, divisions: [{ ...division, templateId: 'single-round-robin' }] }],
    ['divisions', { ...draft, divisions: [{ ...division, estimatedTeamCount: 1 }] }],
    ['divisions', { ...draft, divisions: [{ ...division, estimatedTeamCount: 201 }] }],
    ['divisions', { ...draft, divisions: [{ ...division, estimatedTeamCount: 3.5 }] }],
    ['divisions', { ...draft, divisions: [{ ...division, estimatedTeamCount: '12' }] }],
    ['divisions', { ...draft, divisions: Array.from({ length: 33 }, () => division) }],
  ])('rejects malformed %s', (field, value) => {
    expect(validateQuickSetupDraft(value)).toMatchObject({ ok: false, issues: [{ field }] });
  });

  it.each([
    ['two breaks', 1080, [{ startMinute: 700, durationMinutes: 5 }, { startMinute: 600, durationMinutes: 5 }]],
    ['16 breaks', 1080, makeBreaks(16)],
    ['unordered breaks', 1080, [
      { startMinute: 700, durationMinutes: 5 }, { startMinute: 600, durationMinutes: 5 },
      { startMinute: 650, durationMinutes: 10 },
    ]],
    ['adjacent breaks', 1080, makeBreaks(2, 600, 5)],
    ['a break at the start of the day', 1080, makeBreaks(2, 480)],
    ['a break at the end of the day', 1080, makeBreaks(2, 1065)],
    ['16 adjacent breaks filling the entire day', 560, makeBreaks(16, 480, 5)],
  ] as const)('accepts %s and outputs sorted breaks with closed keys', (_name, endMinute, breaks) => {
    const original = [...breaks];
    const value = { ...draft, days: [{ ...day, endMinute, breaks }],
      divisions: draft.divisions.map((item) => ({ ...item, dayNos: [1] })),
    };
    const checked = validateQuickSetupDraft(value);
    if (!checked.ok) throw new Error('Expected a valid draft');

    expect(buildQuickSetupPayload(checked.value, 'quick-123').days).toEqual([
      { ...day, endMinute, breaks: [...original].sort((left, right) => left.startMinute - right.startMinute) },
    ]);
    expect(breaks).toEqual(original);
  });

  it.each([
    ['17 breaks', makeBreaks(17), '一個比賽日最多只能設定 16 段休息。'],
    ['partially overlapping breaks', [{ startMinute: 600, durationMinutes: 15 }, { startMinute: 610, durationMinutes: 5 }], '休息時段不得互相重疊。'],
    ['identical breaks', makeBreaks(2, 600, 0), '休息時段不得互相重疊。'],
    ['two breaks with the same start and different lengths', [{ startMinute: 600, durationMinutes: 5 }, { startMinute: 600, durationMinutes: 10 }], '休息時段不得互相重疊。'],
    ['an overlap after sorting', [{ startMinute: 620, durationMinutes: 5 }, { startMinute: 700, durationMinutes: 5 }, { startMinute: 600, durationMinutes: 25 }], '休息時段不得互相重疊。'],
    ['a second break starting before the day', makeBreaks(2, 600, -121), '休息時段必須完整落在比賽日的開放時間內。'],
    ['a second break ending after the day', makeBreaks(2, 600, 476), '休息時段必須完整落在比賽日的開放時間內。'],
  ] as const)('rejects %s', (_name, breaks, message) => {
    expect(validateQuickSetupDraft({ ...draft, days: [{ ...day, endMinute: 1080, breaks }] })).toEqual({
      ok: false, issues: [{ field: 'days', index: 0, message }],
    });
  });

  it.each([
    ['extra label', { startMinute: 750, durationMinutes: 5, label: '午休' }],
    ['missing duration', { startMinute: 750 }],
    ['non-object', false],
    ['string duration', { startMinute: 750, durationMinutes: '5' }],
    ['fractional duration', { startMinute: 750, durationMinutes: 5.5 }],
    ['4-minute duration', { startMinute: 750, durationMinutes: 4 }],
    ['241-minute duration', { startMinute: 750, durationMinutes: 241 }],
  ] as const)('rejects a malformed 16th break with %s', (_name, lastBreak) => {
    expect(validateQuickSetupDraft({ ...draft, days: [{ ...day, breaks: [...makeBreaks(15), lastBreak] }] })).toEqual({
      ok: false, issues: [{ field: 'days', index: 0, message: '請輸入有效的休息開始時間與長度。' }],
    });
  });

  it('accepts 14 days with 16 breaks each, 64 courts, and 32 divisions', () => {
    const checked = validateQuickSetupDraft(maxDraft);
    expect(checked).toEqual({ ok: true, value: maxDraft });
    if (!checked.ok) throw new Error('Expected a valid draft');

    const payload = buildQuickSetupPayload(checked.value, `s05-quick-max-${'x'.repeat(50)}`);
    expect(new TextEncoder().encode(JSON.stringify(payload)).byteLength).toBeLessThan(65_536);
  });

  it('rejects 17 breaks on the 14th day', () => {
    const lastDay = { ...maxDraft.days[13], breaks: makeBreaks(17) };
    expect(validateQuickSetupDraft({ ...maxDraft, days: [...maxDraft.days.slice(0, 13), lastDay] })).toEqual({
      ok: false, issues: [{ field: 'days', index: 13, message: '一個比賽日最多只能設定 16 段休息。' }],
    });
  });

  it('rejects duplicate dates and reports the date rule', () => {
    const days = [draft.days[0], day, day];
    expect(validateQuickSetupDraft({ ...draft, days })).toEqual({
      ok: false,
      issues: [{ field: 'days', index: 2, message: '比賽日日期不得重複。' }],
    });
  });

  it('rejects duplicate trimmed division names and identifies the second entry', () => {
    expect(validateQuickSetupDraft({ ...draft, divisions: [division, { ...division, name: '\u00a0公開組　' }] })).toEqual({
      ok: false,
      issues: [{ field: 'divisions', index: 1, message: '組別名稱不得重複。' }],
    });
  });

  it('keeps each division’s selected dates when sorting the validated output', () => {
    const allDays = [2, 1];
    const divisions = [
      { ...division, dayNos: [1] },
      { ...seniorDivision, dayNos: [2] },
      { ...division, name: '青年組', dayNos: allDays },
      { ...division, name: '壯年組', dayNos: [1.0] },
    ];
    const checked = validateQuickSetupDraft({ ...draft, days: [{ ...draft.days[0], date: '2028-03-08' }, day], divisions });
    if (!checked.ok) throw new Error('Expected a valid draft');
    const payload = buildQuickSetupPayload(checked.value, 'quick-123');

    expect(payload.divisions.map(({ dayNos }) => dayNos)).toEqual([[2], [1], [1, 2], [2]]);
    expect(payload.divisions.map(({ dayNos }) => dayNos.map((dayNo) => payload.days[dayNo - 1].date)))
      .toEqual([['2028-03-08'], ['2028-02-29'], ['2028-02-29', '2028-03-08'], ['2028-03-08']]);
    expect(allDays).toEqual([2, 1]);
  });

  it('maps the selected second input to the first calendar day', () => {
    const input = {
      ...draft,
      days: [{ ...day, date: '2026-12-20' }, { ...day, date: '2026-12-16' }],
      divisions: [{ ...division, dayNos: [2] }],
    };
    const checked = validateQuickSetupDraft(input);
    if (!checked.ok) throw new Error('Expected a valid draft');

    expect(checked.value.days.map(({ date }) => date)).toEqual(['2026-12-16', '2026-12-20']);
    expect(checked.value.divisions[0].dayNos).toEqual([1]);
    expect(input.divisions[0].dayNos).toEqual([2]);
    expect(validateQuickSetupDraft(checked.value)).toEqual(checked);
  });

  it.each([
    ['a number', 1], ['a string', '1'], ['an object', { 0: 1 }], ['a boolean', true], ['null', null],
    ['zero', [0]], ['the day count plus one', [3]], ['a negative value', [-1]], ['a fraction', [1.5]],
    ['a string element', ['1']], ['a boolean element', [true]], ['duplicate numbers', [1, 1]],
    ['a duplicate with decimal notation', [1, 1.0]], ['a nested array', [[1]]],
    ['an object element', [{}]], ['a null element', [null]], ['integer overflow', [2147483648]],
    ['a large exponential number', [1e20]], ['an invalid first division before a valid one', [2, 0]],
  ] as const)('rejects dayNos containing %s without substituting a selection', (_label, dayNos) => {
    expect(validateQuickSetupDraft({ ...draft, divisions: [{ ...division, dayNos }, seniorDivision] })).toEqual({
      ok: false, issues: [{ field: 'divisions', index: 0, message: '請選擇有效的比賽日。' }],
    });
  });

  it('rejects an empty selection when days exist', () => {
    expect(validateQuickSetupDraft({ ...draft, divisions: [{ ...division, dayNos: [] }] })).toEqual({
      ok: false, issues: [{ field: 'divisions', index: 0, message: '每個組別至少選擇一個比賽日。' }],
    });
  });

  it('rejects a selection without event days', () => {
    expect(validateQuickSetupDraft({ ...draft, days: [], divisions: [{ ...division, dayNos: [1] }] }))
      .toMatchObject({ ok: false, issues: [{ field: 'divisions', index: 0 }] });
  });

  it.each([0, 1])('rejects a missing dayNos key at division index %i', (index) => {
    const divisions = draft.divisions.map((item, position) => position === index
      ? { name: item.name, templateId: item.templateId, estimatedTeamCount: item.estimatedTeamCount }
      : item);
    expect(validateQuickSetupDraft({ ...draft, divisions })).toEqual({
      ok: false, issues: [{ field: 'divisions', index, message: '組別資料格式不正確。' }],
    });
  });

  it('rejects 15 selections even when all 14 event days exist', () => {
    const divisions = [{ ...division, dayNos: Array.from({ length: 15 }, (_, index) => index + 1) }];
    expect(validateQuickSetupDraft({ ...maxDraft, divisions }))
      .toMatchObject({ ok: false, issues: [{ field: 'divisions', index: 0 }] });
  });

  it('rejects the invalid 32nd division after 31 valid divisions', () => {
    const divisions = [...maxDraft.divisions.slice(0, 31), { ...maxDraft.divisions[31], dayNos: [15] }];
    expect(validateQuickSetupDraft({ ...maxDraft, divisions }))
      .toMatchObject({ ok: false, issues: [{ field: 'divisions', index: 31 }] });
  });

  it('builds a closed v1 payload with an explicit slug, numeric minutes, and nullable metadata', () => {
    const checked = validateQuickSetupDraft(draft);
    if (!checked.ok) throw new Error('Expected a valid draft');

    expect(buildQuickSetupPayload(checked.value, 'quick-123')).toEqual({
      version: 1,
      name: '賽事',
      venue: null,
      public_slug: 'quick-123',
      days: [day, draft.days[0]],
      courtCount: 2,
      divisions: [division, seniorDivision],
    });
  });
});
