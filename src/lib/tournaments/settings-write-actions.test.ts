import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(), eq: vi.fn(), from: vi.fn(), maybeSingle: vi.fn(),
  revalidatePath: vi.fn(), requireUser: vi.fn(), select: vi.fn(), update: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));

import { updateTournament, updateTournamentBasic, updateTournamentUnits } from '@/app/(app)/t/[id]/actions';
import { UNIT_CATEGORIES } from './units';

const ID = '11111111-1111-4111-8111-111111111111';
const INITIAL = { error: null, savedAt: null };
const NOT_FOUND = { error: '找不到這場賽事，或賽事已刪除。', savedAt: null };
const SAVED = { error: null, savedAt: expect.any(Number) };

function form(values: Record<string, string | undefined> = {}): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries({ id: ID, name: '原名稱', venue: '原地點', ...values })) {
    if (value !== undefined) data.set(key, value);
  }
  return data;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: 'owner-1' });
  mocks.maybeSingle.mockResolvedValue({ data: { id: ID }, error: null });
  mocks.select.mockReturnValue({ maybeSingle: mocks.maybeSingle });
  const chain = { eq: mocks.eq, select: mocks.select };
  mocks.eq.mockReturnValue(chain);
  mocks.update.mockReturnValue(chain);
  mocks.from.mockReturnValue({ update: mocks.update });
  mocks.createClient.mockResolvedValue({ from: mocks.from });
});

afterEach(() => vi.restoreAllMocks());

describe.each([
  ['basic', updateTournamentBasic], ['units', updateTournamentUnits],
] as const)('%s settings action', (_name, action) => {
  it('authenticates before requesting a database client', async () => {
    mocks.requireUser.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(action(INITIAL, form())).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it.each(['malformed', 'missing', 'File'])('rejects a %s id without touching the database', async (kind) => {
    const data = form();
    if (kind === 'missing') data.delete('id');
    else data.set('id', kind === 'File' ? new File(['id'], 'id.txt') : 'not-a-uuid');
    await expect(action(INITIAL, data)).resolves.toEqual(NOT_FOUND);
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it('answers with the same error for an inaccessible or missing row', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });
    await expect(action(INITIAL, form())).resolves.toEqual(NOT_FOUND);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('maps a database error to a generic response', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.maybeSingle.mockResolvedValue({ data: null, error: { code: '23514', message: 'private detail', details: 'private row' } });
    await expect(action(INITIAL, form())).resolves.toEqual({ error: '無法儲存，請稍後再試。', savedAt: null });
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.any(String), '23514', 'private detail');
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('filters exactly by id and owner, reads only id, and revalidates both paths on success', async () => {
    await expect(action(INITIAL, form())).resolves.toEqual(SAVED);
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('tournaments');
    expect(mocks.eq.mock.calls).toEqual([['id', ID], ['owner_id', 'owner-1']]);
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith('id');
    expect(mocks.maybeSingle).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath.mock.calls).toEqual([[`/t/${ID}`], ['/']]);
  });
});

it.each([
  ['  新名稱  ', '原地點', '新名稱', '原地點'],
  ['原名稱', '  新地點  ', '原名稱', '新地點'],
  ['原名稱', '  ', '原名稱', null],
])('basic data updates exactly name %s and venue %s', async (name, venue, savedName, savedVenue) => {
  await expect(updateTournamentBasic(INITIAL, form({
    name, venue, 'units.sponsor': '不寫入', units: '{}', owner_id: 'other',
    public_slug: 'other', is_public: 'true', court_sharing: 'alternate', eventDate: 'invalid',
  }))).resolves.toEqual(SAVED);
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ name: savedName, venue: savedVenue });
});

it.each([{ name: '  ' }, { name: '字'.repeat(121) }, { venue: '字'.repeat(201) }])('rejects invalid basic data before connecting', async (values) => {
  await expect(updateTournamentBasic(INITIAL, form(values))).resolves.toEqual({ error: expect.any(String), savedAt: null });
  expect(mocks.createClient).not.toHaveBeenCalled();
});

it.each(UNIT_CATEGORIES)('updates only the units column for %s', async (category) => {
  await expect(updateTournamentUnits(INITIAL, form({ name: '', venue: 'ignored', owner_id: 'other', [`units.${category}`]: '單位' }))).resolves.toEqual(SAVED);
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ units: { [category]: ['單位'] } });
});

it('clears all units without sending name or venue', async () => {
  await expect(updateTournamentUnits(INITIAL, form({ name: '', venue: 'ignored' }))).resolves.toEqual(SAVED);
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ units: {} });
});

const invalidUnits: Array<[string, string, Array<string | File>]> = [
  ['bare units', 'units', ['{}']], ['unknown category', 'units.unknown', ['X']],
  ['File', 'units.sponsor', [new File(['X'], 'x.txt')]],
  ['more than ten rows', 'units.sponsor', Array(11).fill('X')],
  ['more than 100 characters', 'units.sponsor', ['字'.repeat(101)]],
  ['control character', 'units.sponsor', ['A\u0007B']],
  ['bidi character', 'units.sponsor', ['A\u202eB']],
];

it.each(invalidUnits)('rejects %s before connecting', async (_reason, key, values) => {
  const data = form();
  values.forEach((value) => data.append(key, value));
  await expect(updateTournamentUnits(INITIAL, data)).resolves.toEqual({ error: expect.any(String), savedAt: null });
  expect(mocks.createClient).not.toHaveBeenCalled();
});

it.each([
  ['basic first', false, '新名稱', '新地點', '新贊助'],
  ['units first', true, '新名稱', '原地點', '新贊助'],
  ['clear units after basic', false, '原名稱', '新地點', null],
  ['clear venue after units', true, '原名稱', '', '新贊助'],
] as const)('preserves both tabs’ writes: %s', async (_case, unitsFirst, name, venue, sponsor) => {
  let row = { name: '原名稱', venue: '原地點', units: { sponsor: ['原贊助'] } };
  const basicForm = form({ name, venue, 'units.sponsor': row.units.sponsor[0] });
  const unitsForm = form(sponsor ? { 'units.sponsor': sponsor } : {});
  mocks.update.mockImplementation((patch) => {
    row = { ...row, ...patch };
    return { eq: mocks.eq };
  });
  const saves = [() => updateTournamentBasic(INITIAL, basicForm), () => updateTournamentUnits(INITIAL, unitsForm)];
  if (unitsFirst) saves.reverse();
  for (const save of saves) await expect(save()).resolves.toEqual(SAVED);
  expect(row).toEqual({ name, venue: venue || null, units: sponsor ? { sponsor: [sponsor] } : {} });
});

describe('original three-field action', () => {
  it('writes three columns and normalizes blank venue and repeated units in order', async () => {
    const data = form({ name: ' 新名稱 ', venue: '  ' });
    for (const value of [' 甲 ', ' ', '乙', '甲']) data.append('units.sponsor', value);
    await expect(updateTournament(INITIAL, data)).resolves.toEqual(SAVED);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ name: '新名稱', venue: null, units: { sponsor: ['甲', '乙'] } });
  });

  it.each([{ name: ' ' }, { 'units.sponsor': '字'.repeat(101) }, { 'units.unknown': 'X' }])('rejects invalid fields without writing', async (values) => {
    await expect(updateTournament(INITIAL, form(values))).resolves.toEqual({ error: expect.any(String), savedAt: null });
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it('gives the same error for a missing id, an inaccessible row or a deleted row', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });
    await expect(updateTournament(INITIAL, form({ id: '' }))).resolves.toEqual(NOT_FOUND);
    await expect(updateTournament(INITIAL, form())).resolves.toEqual(NOT_FOUND);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
