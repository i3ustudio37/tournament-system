#!/usr/bin/env bash
# Read-only checks, exclusively against the running local Supabase instance.
set -euo pipefail
cd "$(dirname "$0")/../.."
node --input-type=module <<'JS'
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
const status = JSON.parse(execFileSync('npx', ['--no-install', 'supabase', 'status', '-o', 'json'], {
  encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'],
}));
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const unsigned = `${encode({alg:'HS256',typ:'JWT'})}.${encode({role:'authenticated',sub:'f3800001-0000-4000-8000-000000000001',exp:Math.floor(Date.now()/1000)+300})}`;
const token = `${unsigned}.${createHmac('sha256',status.JWT_SECRET).update(unsigned).digest('base64url')}`;
const base = 'http://127.0.0.1:54321';
// Resolve the actual source constants without importing server-only modules.
function columns(path, name, baseName) {
  const source = readFileSync(path, 'utf8');
  const literal = source.match(new RegExp(`const ${baseName} =\\s*'([^']+)' as const;`))?.[1];
  const template = source.match(new RegExp('const ' + name + ' = `([^`]+)` as const;'))?.[1];
  if (!literal || !template) throw new Error(`Cannot read ${name} from ${path}`);
  return template.replace('${' + baseName + '}', literal);
}
const checks = [
  ['teams(count)', 'id,teams(count)'],
  ['DETAIL_COLUMNS', columns('src/lib/teams/repository.ts', 'DETAIL_COLUMNS', 'DETAIL_TOURNAMENT_COLUMNS')],
  ['LIST_COLUMNS', columns('src/lib/tournaments/queries.ts', 'LIST_COLUMNS', 'LIST_TOURNAMENT_COLUMNS')],
  // matches has no direct tournament FK; its existing path is via divisions.
  ['unambiguous tournaments/divisions/matches', 'id,divisions(id,matches(count))'],
  ...['teams', 'stages', 'divisions'].map(table => [`unambiguous tournaments/${table}`, `id,${table}(count)`]),
];
for (const [label, select] of checks) {
  const url = new URL('/rest/v1/tournaments', base);
  url.searchParams.set('select', select);
  url.searchParams.set('limit', '1');
  const response = await fetch(url, {
    headers: { apikey: status.ANON_KEY, Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000),
  });
  if (response.status !== 200) {
    const body = await response.json().catch(() => ({}));
    throw new Error(`${label}: HTTP ${response.status}, code=${body.code ?? 'unknown'}`);
  }
  console.log(`PASS ${label}: HTTP 200`);
}
JS
