#!/usr/bin/env bash
# M44 (G2) through PostgREST, exclusively against the running local Supabase
# instance. Writes nothing: every call below is refused before any write
# (anon has no grant; a signed-in non-owner gets the single not_found code).
# The owner paths (malformed ranking, foreign stage, group_no, stale revision)
# are covered by supabase/tests/group_confirmation_test.sql.
set -euo pipefail
cd "$(dirname "$0")/../.."
node --input-type=module <<'JS'
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
const status = JSON.parse(execFileSync('npx', ['--no-install', 'supabase', 'status', '-o', 'json'], {
  encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'],
}));
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role: 'authenticated', sub: randomUUID(), exp: Math.floor(Date.now() / 1000) + 300 })}`;
const stranger = `${unsigned}.${createHmac('sha256', status.JWT_SECRET).update(unsigned).digest('base64url')}`;
const base = 'http://127.0.0.1:54321';
const anonHeaders = { apikey: status.ANON_KEY, Authorization: `Bearer ${status.ANON_KEY}`, 'Content-Type': 'application/json' };
const strangerHeaders = { ...anonHeaders, Authorization: `Bearer ${stranger}` };
async function call(path, headers, body) {
  const response = await fetch(new URL(path, base), {
    method: body === undefined ? 'GET' : 'POST', headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}
function expect(label, ok, detail) {
  if (!ok) throw new Error(`${label}: ${JSON.stringify(detail)}`);
  console.log(`PASS ${label}`);
}
// A real local tournament, so "not_found" is about ownership, not existence.
const tournamentId = execFileSync('docker', ['exec', 'supabase_db_Sports_Tournament_Management', 'psql', '-U', 'postgres',
  '-d', 'postgres', '-X', '-At', '-c', 'select id from public.tournaments where published_at is not null order by id limit 1'],
  { encoding: 'utf8', timeout: 20000 }).trim() || randomUUID();
const confirm = { p_tournament_id: tournamentId, p_expected_revision: 0, p_stage_id: randomUUID(), p_group_no: 0,
  p_ranking: [{ teamId: randomUUID(), rank: 1 }] };
const unconfirm = { p_tournament_id: tournamentId, p_expected_revision: 0, p_stage_id: randomUUID(), p_group_no: 0 };

let r = await call('/rest/v1/rpc/confirm_stage_group_v1', anonHeaders, confirm);
expect('anon cannot execute confirm', r.status === 401 || r.body?.code === '42501', r);
r = await call('/rest/v1/rpc/unconfirm_stage_group_v1', anonHeaders, unconfirm);
expect('anon cannot execute unconfirm', r.status === 401 || r.body?.code === '42501', r);
r = await call('/rest/v1/stage_group_confirmations?select=*', anonHeaders);
expect('anon cannot read the table', r.status === 401 || r.body?.code === '42501', r);
r = await call('/rest/v1/rpc/confirm_stage_group_v1', strangerHeaders, confirm);
expect('signed-in non-owner confirm: {status: not_found}', r.status === 200 && JSON.stringify(r.body) === '{"status":"not_found"}', r);
r = await call('/rest/v1/rpc/unconfirm_stage_group_v1', strangerHeaders, unconfirm);
expect('signed-in non-owner unconfirm: {status: not_found}', r.status === 200 && JSON.stringify(r.body) === '{"status":"not_found"}', r);
r = await call('/rest/v1/stage_group_confirmations?select=*', strangerHeaders);
expect('signed-in non-owner reads no row', r.status === 200 && Array.isArray(r.body) && r.body.length === 0, r);
r = await call('/rest/v1/stage_group_confirmations', strangerHeaders,
  { tournament_id: tournamentId, stage_id: randomUUID(), group_no: 0, legacy: true, confirmed_at: new Date().toISOString() });
expect('signed-in direct insert denied', r.body?.code === '42501', r);
JS
