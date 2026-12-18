import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';

import { run } from '../../../scripts/create-organizer.mjs';

const url = 'http://127.0.0.1:54321';
const email = 'organizer@example.invalid';
const password = 'sample password 123';
const anonKey = 'fake-anon-key';
const serviceRoleKey = 'fake-service-role-key';

function terminal(answer = password) {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn() });
  const output = new PassThrough();
  let transcript = '';
  output.on('data', (chunk) => { transcript += chunk.toString(); });
  output.on('data', (chunk) => {
    if (chunk.toString().includes('密碼：')) queueMicrotask(() => input.write(answer + '\r'));
  });
  return { input, output, transcript: () => transcript };
}

function options() {
  return {
    args: ['--email', email],
    env: {
      NEXT_PUBLIC_SUPABASE_URL: url,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey,
      SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey,
    },
  };
}

const closedSettings = { disable_signup: true, external: { anonymous_users: false } };

function errorMessage(result: Promise<void>) {
  return result.then(
    () => { throw new Error('預期建立帳號失敗。'); },
    (error: Error) => error.message,
  );
}

it('設定關閉時以管理 API 建立帳號，終端機不顯示密碼', async ({ onTestFinished }) => {
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  onTestFinished(() => timeout.mockRestore());
  const tty = terminal();
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(closedSettings))
    .mockResolvedValueOnce(Response.json({ id: 'fake-user' }));
  await run({ ...options(), ...tty, fetch });
  expect(timeout.mock.calls).toEqual([[15_000], [15_000]]);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenNthCalledWith(1, url + '/auth/v1/settings', {
    headers: { apikey: anonKey }, redirect: 'error', signal: expect.any(AbortSignal),
  });
  expect(fetch).toHaveBeenNthCalledWith(2, url + '/auth/v1/admin/users', {
    method: 'POST',
    headers: {
      apikey: serviceRoleKey,
      Authorization: 'Bearer ' + serviceRoleKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
    redirect: 'error',
    signal: expect.any(AbortSignal),
  });
  expect(tty.transcript()).toContain('主辦帳號已建立');
  expect(tty.transcript()).not.toContain(password);
  expect(tty.input.setRawMode).toHaveBeenLastCalledWith(false);
});

it('拒絕 11 個字元的密碼', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(closedSettings));
  await expect(run({ ...options(), ...terminal('abcdefghijk'), fetch })).rejects.toThrow('至少 12 個字元');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('接受 12 個字元的密碼', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(closedSettings))
    .mockResolvedValueOnce(Response.json({ id: 'fake-user' }));
  await run({ ...options(), ...terminal('abcdefghijkl'), fetch });
  expect(fetch).toHaveBeenNthCalledWith(2, url + '/auth/v1/admin/users', expect.objectContaining({
    body: JSON.stringify({ email, password: 'abcdefghijkl', email_confirm: true }),
  }));
});

it('stdin 不是 TTY 時拒絕建帳號', async () => {
  const tty = terminal();
  tty.input.isTTY = false;
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(closedSettings));
  await expect(run({ ...options(), ...tty, fetch })).rejects.toThrow('互動式終端機');
  expect(tty.transcript()).toBe('');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each(['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'])(
  '缺少 %s 時拒絕建帳號',
  async (name) => {
    const { args, env } = options();
    const tty = terminal();
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(run({ args, env: { ...env, [name]: undefined }, ...tty, fetch })).rejects.toThrow(name);
    expect(fetch).not.toHaveBeenCalled();
    expect(tty.transcript()).toBe('');
  },
);

it.each([
  ['自助註冊開啟', () => Response.json({ ...closedSettings, disable_signup: false })],
  ['匿名登入開啟', () => Response.json({ ...closedSettings, external: { anonymous_users: true } })],
  ['缺少註冊欄位', () => Response.json({ external: closedSettings.external })],
  ['缺少匿名登入欄位', () => Response.json({ disable_signup: true, external: {} })],
  ['欄位型別不符', () => Response.json({ ...closedSettings, disable_signup: 'true' })],
  ['設定端點回傳錯誤', () => new Response(serviceRoleKey, { status: 403 })],
  ['設定端點回傳非 JSON', () => new Response(password)],
  ['網路錯誤', () => { throw new Error(password); }],
])('%s時拒絕建帳號並提示停用方式', async (_label, reply) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => reply());
  const tty = terminal();
  const message = await errorMessage(run({ ...options(), ...tty, fetch }));
  expect(message).toContain('enable_anonymous_sign_ins');
  expect(message).not.toContain(password);
  expect(message).not.toContain(serviceRoleKey);
  expect(tty.transcript()).toBe('');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('拒絕從命令列傳入密碼', async () => {
  const settings = options();
  const fetch = vi.fn<typeof globalThis.fetch>();
  await expect(run({ ...settings, args: [...settings.args, '--password', password], ...terminal(), fetch }))
    .rejects.toThrow('用法');
  expect(fetch).not.toHaveBeenCalled();
});

it('管理 API 拒絕時只回報狀態碼', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(closedSettings))
    .mockResolvedValueOnce(new Response(password + serviceRoleKey, { status: 422 }));
  const message = await errorMessage(run({ ...options(), ...terminal(), fetch }));
  expect(message).toContain('HTTP 422');
  expect(message).not.toContain(password);
  expect(message).not.toContain(serviceRoleKey);
});

it('管理 API 發生網路錯誤時提示確認帳號狀態，不輸出底層錯誤', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(closedSettings))
    .mockRejectedValueOnce(new Error(password + serviceRoleKey));
  const message = await errorMessage(run({ ...options(), ...terminal(), fetch }));
  expect(message).toContain('請先在後台確認帳號狀態再重試');
  expect(message).not.toContain(password);
  expect(message).not.toContain(serviceRoleKey);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('拒絕可能透過外部明文 HTTP 傳送密碼及金鑰的網址', async () => {
  const settings = options();
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(closedSettings));
  await expect(run({
    ...settings, env: { ...settings.env, NEXT_PUBLIC_SUPABASE_URL: 'http://db.example.invalid' },
    ...terminal(), fetch,
  })).rejects.toThrow('HTTPS');
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ['路徑', 'https://db.example.invalid/path'],
  ['query', 'https://db.example.invalid?test=true'],
  ['userinfo', 'https://test:example@db.example.invalid'],
])('網址含 %s 時拒絕建帳號', async (_part, address) => {
  const { args, env } = options();
  const fetch = vi.fn<typeof globalThis.fetch>();
  await expect(run({
    args, env: { ...env, NEXT_PUBLIC_SUPABASE_URL: address }, ...terminal(), fetch,
  })).rejects.toThrow('origin');
  expect(fetch).not.toHaveBeenCalled();
});

it.each(['https://db.example.invalid/', 'http://localhost:54321', 'http://[::1]:54321'])(
  '接受 %s 作為 Supabase 網址',
  async (address) => {
    const { args, env } = options();
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(closedSettings))
      .mockResolvedValueOnce(Response.json({ id: 'fake-user' }));
    await run({ args, env: { ...env, NEXT_PUBLIC_SUPABASE_URL: address }, ...terminal(), fetch });
    const origin = new URL(address).origin;
    expect(fetch).toHaveBeenNthCalledWith(1, origin + '/auth/v1/settings', expect.anything());
    expect(fetch).toHaveBeenNthCalledWith(2, origin + '/auth/v1/admin/users', expect.anything());
  },
);
