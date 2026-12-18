import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(), requireUser: vi.fn(), revalidatePath: vi.fn(), from: vi.fn(),
  update: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));

import { updateDirectorySetting } from '@/app/(app)/t/[id]/actions';
import { DirectorySettingForm } from '@/app/(app)/t/[id]/DirectorySettingForm';
import { readDirectorySetting } from './directory-setting';

const id = '11111111-1111-4111-8111-111111111111';
const initial = { error: null, savedAt: null };
function form(value?: string, tournamentId = id) {
  const data = new FormData();
  data.set('id', tournamentId);
  if (value !== undefined) data.set('listedInDirectory', value);
  return data;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireUser.mockResolvedValue({ id: 'owner' });
  mocks.maybeSingle.mockResolvedValue({ data: { id, listed_in_directory: true }, error: null });
  const chain = { eq: mocks.eq, select: mocks.select, maybeSingle: mocks.maybeSingle };
  mocks.eq.mockReturnValue(chain);
  mocks.select.mockReturnValue(chain);
  mocks.update.mockReturnValue(chain);
  mocks.from.mockReturnValue({ ...chain, update: mocks.update });
  mocks.createClient.mockResolvedValue({ from: mocks.from });
});

describe('directory setting action', () => {
  it.each(['true', 'false'])('writes only listed_in_directory=%s with owner scope even after publication', async (value) => {
    // A forged form may include scheduling fields; none may reach the update.
    const data = form(value);
    data.set('court_sharing', 'alternate');
    data.set('is_public', 'true');
    data.set('owner_id', 'stranger');
    expect(await updateDirectorySetting(initial, data)).toEqual({ error: null, savedAt: expect.any(Number) });
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ listed_in_directory: value === 'true' });
    expect(mocks.eq.mock.calls).toEqual([['id', id], ['owner_id', 'owner']]);
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith('id');
    expect(mocks.revalidatePath).toHaveBeenCalledExactlyOnceWith(`/t/${id}`);
  });
  it('authenticates before parsing or querying', async () => {
    mocks.requireUser.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(updateDirectorySetting(initial, form('true'))).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.createClient).not.toHaveBeenCalled();
  });
  it.each([undefined, '', 'on', '1', 'TRUE'])('rejects missing or malformed values %s', async (value) => {
    expect((await updateDirectorySetting(initial, form(value))).error).not.toBeNull();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });
  it('rejects malformed ids', async () => {
    expect((await updateDirectorySetting(initial, form('true', 'bad'))).error).not.toBeNull();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });
  it('rejects duplicate values', async () => {
    const data = form('true');
    data.append('listedInDirectory', 'false');
    expect((await updateDirectorySetting(initial, data)).error).not.toBeNull();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });
  it('cannot distinguish a missing row from a tournament owned by someone else', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });
    expect(await updateDirectorySetting(initial, form('false'))).toEqual({ error: '找不到這場賽事，或賽事已刪除。', savedAt: null });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
  it('returns a generic write error', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: { message: 'private' } });
    expect(await updateDirectorySetting(initial, form('true'))).toEqual({ error: '無法儲存，請稍後再試。', savedAt: null });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('owner directory setting read', () => {
  it.each([true, false])('uses the actual persisted %s value, with named columns and ownership', async (listed) => {
    mocks.maybeSingle.mockResolvedValue({ data: { listed_in_directory: listed }, error: null });
    expect(await readDirectorySetting(id, 'owner')).toBe(listed);
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith('listed_in_directory');
    expect(mocks.eq.mock.calls).toEqual([['id', id], ['owner_id', 'owner']]);
  });
  it('does not invent a default when the row is unavailable', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });
    await expect(readDirectorySetting(id, 'owner')).rejects.toThrow('無法載入賽事列表設定。');
  });
});

describe('directory checkbox markup', () => {
  it.each([true, false])('renders persisted %s and remains editable without a publication lock', (listed) => {
    const html = renderToStaticMarkup(createElement(DirectorySettingForm, { id, listed }));
    expect(html).toContain('列在賽事列表（App 可搜尋到）');
    expect(html).toContain(`name="listedInDirectory" value="${listed}"`);
    const checkbox = html.match(/<input[^>]*type="checkbox"[^>]*>/)?.[0];
    expect(checkbox).toBeDefined();
    expect(checkbox?.includes('checked=""')).toBe(listed);
    expect(checkbox).not.toContain('disabled');
    expect(html).toContain('發布後仍可修改');
    expect(html).toContain('已公開的賽事仍可用代碼或 QR Code 開啟');
    expect(html).toContain('role="status"');
  });
});
