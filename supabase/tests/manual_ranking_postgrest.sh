#!/usr/bin/env bash
# G4 through PostgREST, exclusively against the running local Supabase
# instance. Writes nothing: every call below is refused before any write
# (anon has no grant; a signed-in non-owner gets the single not_found code).
# The owner paths (malformed team_ids / basis, basis mismatch, foreign stage,
# group_no, stale revision, submitted, single elimination) are covered by
# supabase/tests/manual_ranking_test.sql.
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
// A real local tournament and stage, so "not_found" is about ownership, not existence.
const row = execFileSync('docker', ['exec', 'supabase_db_Sports_Tournament_Management', 'psql', '-U', 'postgres',
  '-d', 'postgres', '-X', '-At', '-F', ' ', '-c', "select t.id, s.id from public.tournaments t join public.stages s on s.tournament_id = t.id where t.published_at is not null and s.format = 'round_robin' order by t.id, s.id limit 1"],
  { encoding: 'utf8', timeout: 20000 }).trim().split(' ');
const [tournamentId, stageId] = row.length === 2 ? row : [randomUUID(), randomUUID()];
const before = execFileSync('docker', ['exec', 'supabase_db_Sports_Tournament_Management', 'psql', '-U', 'postgres',
  '-d', 'postgres', '-X', '-At', '-c', `select count(*) || ':' || (select schedule_revision from public.tournaments where id = '${tournamentId}') from public.stage_group_manual_rankings`],
  { encoding: 'utf8', timeout: 20000 }).trim();
const team = randomUUID();
const set = { p_tournament_id: tournamentId, p_expected_revision: 0, p_stage_id: stageId, p_group_no: 0,
  p_team_ids: [team], p_basis: [[team]] };
const clear = { p_tournament_id: tournamentId, p_expected_revision: 0, p_stage_id: stageId, p_group_no: 0 };

let r = await call('/rest/v1/rpc/set_stage_group_manual_ranking_v1', anonHeaders, set);
expect('anon cannot execute set', r.status === 401 || r.body?.code === '42501', r);
r = await call('/rest/v1/rpc/clear_stage_group_manual_ranking_v1', anonHeaders, clear);
expect('anon cannot execute clear', r.status === 401 || r.body?.code === '42501', r);
r = await call('/rest/v1/stage_group_manual_rankings?select=*', anonHeaders);
expect('anon cannot read the table', r.status === 401 || r.body?.code === '42501', r);
r = await call('/rest/v1/rpc/set_stage_group_manual_ranking_v1', strangerHeaders, set);
expect('signed-in non-owner set: {status: not_found}', r.status === 200 && JSON.stringify(r.body) === '{"status":"not_found"}', r);
r = await call('/rest/v1/rpc/clear_stage_group_manual_ranking_v1', strangerHeaders, clear);
expect('signed-in non-owner clear: {status: not_found}', r.status === 200 && JSON.stringify(r.body) === '{"status":"not_found"}', r);
r = await call('/rest/v1/stage_group_manual_rankings?select=*', strangerHeaders);
expect('signed-in non-owner reads no row', r.status === 200 && Array.isArray(r.body) && r.body.length === 0, r);
r = await call('/rest/v1/stage_group_manual_rankings', strangerHeaders,
  { tournament_id: tournamentId, stage_id: stageId, group_no: 0, team_ids: [team], basis: [[team]], created_by: team, created_at: new Date().toISOString() });
expect('signed-in direct insert denied', r.body?.code === '42501', r);
const after = execFileSync('docker', ['exec', 'supabase_db_Sports_Tournament_Management', 'psql', '-U', 'postgres',
  '-d', 'postgres', '-X', '-At', '-c', `select count(*) || ':' || (select schedule_revision from public.tournaments where id = '${tournamentId}') from public.stage_group_manual_rankings`],
  { encoding: 'utf8', timeout: 20000 }).trim();
expect('nothing written, revision unchanged', before === after, { before, after });
JS
