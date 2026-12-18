import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

function readPassword(input, output) {
  if (!input.isTTY) throw new Error('請在互動式終端機輸入密碼。');
  const silent = new Writable({
    write(_chunk, _encoding, callback) { callback(); },
  });
  const terminal = createInterface({ input, output: silent, terminal: true, historySize: 0 });

  return new Promise((resolvePassword, reject) => {
    terminal.once('close', () => reject(new Error('已取消密碼輸入。')));
    terminal.once('SIGINT', () => terminal.close());
    terminal.once('error', () => reject(new Error('無法讀取密碼。')));
    output.write('密碼：');
    terminal.question('', resolvePassword);
  }).finally(() => {
    terminal.close();
    output.write('\n');
  });
}

const settingsError = '無法確認自助註冊及匿名登入都已關閉。請檢查專案網址及公開 anon key，並在 Supabase Authentication 關閉 Allow new users to sign up 與 Allow anonymous sign-ins。本機請在 supabase/config.toml 的 [auth] 將 enable_signup 與 enable_anonymous_sign_ins 設為 false，再重啟 Supabase。';

async function checkAuthSettings(origin, anonKey, fetch) {
  try {
    const response = await fetch(origin + '/auth/v1/settings', {
      headers: { apikey: anonKey },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) return await response.json();
  } catch {
    // Connection errors and malformed responses use the same setup instructions.
  }
  throw new Error(settingsError);
}

// The CLI sends an admin key to the Supabase origin, so it validates that origin separately from public site URLs and supports IPv6 loopback for local projects.
function readOrigin(value) {
  const invalid = new Error('Supabase 網址須為 HTTPS 的 origin，本機可使用 loopback HTTP。');
  let url;
  try {
    url = new URL(value);
  } catch {
    throw invalid;
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw invalid;
  if (value !== url.origin && value !== url.origin + '/') throw invalid;
  return url.origin;
}

/**
 * @param {object} [options]
 * @param {string[]} [options.args]
 * @param {Record<string, string | undefined>} [options.env]
 * @param {import('node:stream').Readable & { isTTY?: boolean }} [options.input]
 * @param {import('node:stream').Writable} [options.output]
 * @param {typeof globalThis.fetch} [options.fetch]
 */
export async function run({
  args = process.argv.slice(2),
  env = process.env,
  input = process.stdin,
  output = process.stdout,
  fetch = globalThis.fetch,
} = {}) {
  const [flag, email] = args;
  if (args.length !== 2 || flag !== '--email' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('用法：node scripts/create-organizer.mjs --email <主辦信箱>。');
  }
  const {
    NEXT_PUBLIC_SUPABASE_URL: url,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey,
    SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey,
  } = env;
  if (!url || !anonKey || !serviceRoleKey) {
    throw new Error('請設定 NEXT_PUBLIC_SUPABASE_URL、NEXT_PUBLIC_SUPABASE_ANON_KEY 與 SUPABASE_SERVICE_ROLE_KEY。');
  }

  const origin = readOrigin(url);
  const settings = await checkAuthSettings(origin, anonKey, fetch);
  if (settings?.disable_signup !== true || settings?.external?.anonymous_users !== false) {
    throw new Error(settingsError);
  }

  const password = await readPassword(input, output);
  if ([...password].length < 12) throw new Error('密碼至少 12 個字元。');

  let response;
  try {
    response = await fetch(origin + '/auth/v1/admin/users', {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: 'Bearer ' + serviceRoleKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password, email_confirm: true }),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error('無法連線至 Supabase 管理 API。請先在後台確認帳號狀態再重試。');
  }
  if (!response.ok) {
    throw new Error('Supabase 拒絕建立帳號（HTTP ' + response.status + '）。請檢查金鑰、信箱及密碼政策。');
  }
  output.write('主辦帳號已建立。\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((error) => {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  });
}
