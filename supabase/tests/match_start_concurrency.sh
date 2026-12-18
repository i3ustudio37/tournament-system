#!/usr/bin/env bash

# T2 only. Run after the parent has applied the start migration locally.
# The FIFO keeps A's transaction open until B is proved to be blocked by A;
# polling delays never decide when to release the tournament lock.
set -euo pipefail

fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
readonly db_container='supabase_db_Sports_Tournament_Management'
docker_bin="$(command -v docker)" || fail 'docker is unavailable'
command -v node >/dev/null || fail 'node is unavailable'
[[ "$($docker_bin inspect --format '{{.State.Running}}' "$db_container")" == true ]] \
  || fail 'the designated local DB container is not running'
tmp_dir="$(mktemp -d /private/tmp/stm-match-start.XXXXXX)"
[[ "$tmp_dir" =~ ^/private/tmp/stm-match-start\.[A-Za-z0-9]{6}$ ]] || fail 'unexpected temp path'
read -r owner_id tournament_id division_id team_a_id team_b_id stage_1 stage_2 stage_3 match_1 match_2 match_3 \
  <<<"$(node -e 'console.log(Array.from({length:11},()=>require("node:crypto").randomUUID()).join(" "))')"
readonly email="match-start-${owner_id}@example.test"
readonly slug="match-start-${tournament_id}"
readonly app_a="stm_start_${owner_id}_A"
readonly app_b="stm_start_${owner_id}_B"
a_pid=''
b_pid=''
fifo_open=0

run_psql() {
  "$docker_bin" exec -i "$db_container" psql -X -qAt --no-password \
    -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM HUP
  if [[ "$fifo_open" == 1 ]]; then exec 3>&-; fi
  # Exact, per-run application names and UUID/email guards exclude other runs.
  if ! run_psql >"$tmp_dir/cleanup.out" 2>"$tmp_dir/cleanup.err" <<SQL
set statement_timeout='10s';
select pg_catalog.pg_terminate_backend(pid)
from pg_catalog.pg_stat_activity
where application_name in ('$app_a','$app_b')
  and pid <> pg_catalog.pg_backend_pid();
begin;
set local session_replication_role = replica;
update public.tournaments set is_public=false,published_at=null
where id='$tournament_id' and owner_id='$owner_id' and public_slug='$slug';
set local session_replication_role = origin;
delete from public.tournaments
where id='$tournament_id' and owner_id='$owner_id' and public_slug='$slug';
delete from auth.users where id='$owner_id' and email='$email';
commit;
SQL
  then
    cat "$tmp_dir/cleanup.err" >&2
    status=1
  fi
  if [[ -n "$a_pid" ]]; then wait "$a_pid" 2>/dev/null || :; fi
  if [[ -n "$b_pid" ]]; then wait "$b_pid" 2>/dev/null || :; fi
  local remaining
  if remaining="$(run_psql <<SQL
select
  (select count(*) from auth.users where id='$owner_id') || '|' ||
  (select count(*) from public.tournaments where id='$tournament_id') || '|' ||
  (select count(*) from public.divisions where id='$division_id') || '|' ||
  (select count(*) from public.teams where id in ('$team_a_id','$team_b_id')) || '|' ||
  (select count(*) from public.stages where id in ('$stage_1','$stage_2','$stage_3')) || '|' ||
  (select count(*) from public.matches where id in ('$match_1','$match_2','$match_3')) || '|' ||
  (select count(*) from pg_catalog.pg_stat_activity where application_name in ('$app_a','$app_b'));
SQL
  )" && [[ "$remaining" == '0|0|0|0|0|0|0' ]]; then
    printf 'cleanup: users=0 tournaments=0 divisions=0 teams=0 stages=0 matches=0 sessions=0 (exact fixture IDs)\n'
  else
    printf 'FAIL: cleanup left fixture rows or sessions: %s\n' "$remaining" >&2
    status=1
  fi
  rm -rf -- "$tmp_dir"
  if [[ -e "$tmp_dir" ]]; then
    printf 'FAIL: cleanup left the temporary directory\n' >&2
    status=1
  else
    printf 'cleanup: temporary directory removed\n'
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# Read-only preflight, before creating fixtures. No migration or ACL changes.
[[ "$(run_psql -c "select to_regprocedure('public.set_match_start_v1(uuid,bigint,jsonb)') is not null and exists (select 1 from information_schema.columns where table_schema='public' and table_name='matches' and column_name='actual_started_at')")" == t ]] \
  || fail 'the parent must apply the start migration before running T2'

run_psql <<SQL
begin;
insert into auth.users(id,email) values('$owner_id','$email');
insert into public.tournaments(id,owner_id,name,public_slug)
values('$tournament_id','$owner_id','Match start concurrency','$slug');
insert into public.divisions(id,tournament_id,name,division_order)
values('$division_id','$tournament_id','Open',1);
insert into public.teams(id,tournament_id,division_id,name,team_no) values
('$team_a_id','$tournament_id','$division_id','A',1),
('$team_b_id','$tournament_id','$division_id','B',2);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select id,'$tournament_id','$division_id',n,'Race '||n,'round_robin',
'{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'::jsonb
from (values ('$stage_1'::uuid,1),('$stage_2'::uuid,2),('$stage_3'::uuid,3)) as fixture(id,n);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,court_no,scheduled_at)
select id,'$tournament_id','$division_id',stage_id,'rr:g1:r1:m1',1,
'$team_a_id','$team_b_id',1,'2026-10-03 09:00+08'::timestamptz
from (values ('$match_1'::uuid,'$stage_1'::uuid),('$match_2'::uuid,'$stage_2'::uuid),('$match_3'::uuid,'$stage_3'::uuid)) as fixture(id,stage_id);
-- Synthetic fixture publication only, matching the existing T2 harness.
set local session_replication_role = replica;
update public.tournaments set published_at=now(),is_public=true where id='$tournament_id';
commit;
SQL

rpc_sql() {
  local kind=$1 payload=$2 revision=$3
  if [[ "$kind" == start ]]; then
    printf "select 'RESULT:' || public.set_match_start_v1('%s',%s,'%s'::jsonb)::text;\n" "$tournament_id" "$revision" "$payload"
  else
    printf "select 'RESULT:' || public.correct_match_score_v1('%s',%s,'%s'::jsonb)::text;\n" "$tournament_id" "$revision" "$payload"
  fi
}

request_sql() {
  printf "begin; set local statement_timeout='30s'; set local idle_in_transaction_session_timeout='30s';\n"
  printf "select set_config('request.jwt.claim.sub','%s',true);\n" "$owner_id"
  printf "select set_config('request.jwt.claims','{\"sub\":\"%s\",\"role\":\"authenticated\"}',true);\n" "$owner_id"
  printf 'set local role authenticated;\n'
}

run_race() {
  local label=$1 match_id=$2 winner_kind=$3 loser_kind=$4
  local revision expected start_payload score_payload winner_payload loser_payload observed
  revision="$(run_psql -c "select schedule_revision from public.tournaments where id='$tournament_id'")"
  [[ "$revision" =~ ^[0-9]+$ ]] || fail 'cannot read fixture revision'
  expected="$(run_psql -c "select jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status,'actual_started_at',actual_started_at) from public.matches where id='$match_id'")"
  start_payload="{\"version\":1,\"action\":\"start\",\"expected\":$expected}"
  score_payload="$(node -e 'const e=JSON.parse(process.argv[1]);delete e.actual_started_at;console.log(JSON.stringify({version:1,target:{expected:e,next:{score_a:13,score_b:7,end_scores:null,status:"done"}}}));' "$expected")"
  winner_payload=$start_payload
  loser_payload=$start_payload
  if [[ "$winner_kind" == score ]]; then winner_payload=$score_payload; fi
  if [[ "$loser_kind" == score ]]; then loser_payload=$score_payload; fi
  run_psql -c "select to_jsonb(m) from public.matches m where id='$match_id'" >"$tmp_dir/before.json"
  run_psql -c "select coalesce(jsonb_agg(to_jsonb(m) order by id),'[]'::jsonb) from public.matches m where tournament_id='$tournament_id' and id<>'$match_id'" >"$tmp_dir/others-before.json"

  mkfifo "$tmp_dir/a.in"
  run_psql <"$tmp_dir/a.in" >"$tmp_dir/a.out" 2>"$tmp_dir/a.err" &
  a_pid=$!
  exec 3>"$tmp_dir/a.in"
  fifo_open=1
  {
    printf "set application_name='%s';\n" "$app_a"
    request_sql
    rpc_sql "$winner_kind" "$winner_payload" "$revision"
  } >&3
  observed=0
  for ((attempt=0; attempt<100; attempt++)); do
    if [[ "$(run_psql -c "select exists (select 1 from pg_catalog.pg_stat_activity a where application_name='$app_a' and state='idle in transaction' and exists (select 1 from pg_catalog.pg_locks l where l.pid=a.pid and l.locktype='advisory' and l.granted))")" == t ]] \
      && grep -q '^RESULT:' "$tmp_dir/a.out"; then observed=1; break; fi
    sleep 0.05
  done
  [[ "$observed" == 1 ]] || fail "$label: A did not apply and hold the lock: $(cat "$tmp_dir/a.err")"

  # Close the inherited FIFO writer in B so EOF after commit is deterministic.
  {
    printf "set application_name='%s';\n" "$app_b"
    request_sql
    rpc_sql "$loser_kind" "$loser_payload" "$revision"
    printf 'commit;\n'
  } | run_psql 3>&- >"$tmp_dir/b.out" 2>"$tmp_dir/b.err" &
  b_pid=$!
  observed=0
  for ((attempt=0; attempt<100; attempt++)); do
    if [[ "$(run_psql -c "select exists (select 1 from pg_catalog.pg_stat_activity b join pg_catalog.pg_stat_activity a on a.application_name='$app_a' where b.application_name='$app_b' and b.state='active' and b.wait_event_type='Lock' and b.wait_event='advisory' and a.state='idle in transaction' and a.pid=any(pg_catalog.pg_blocking_pids(b.pid)))")" == t ]]; then observed=1; break; fi
    sleep 0.05
  done
  [[ "$observed" == 1 ]] || fail "$label: B was not proved to be blocked by A"
  printf '%s: B is waiting on A advisory lock\n' "$label"
  printf 'commit;\n' >&3
  exec 3>&-
  fifo_open=0
  wait "$a_pid" || fail "$label: A failed: $(cat "$tmp_dir/a.err")"
  a_pid=''
  wait "$b_pid" || fail "$label: B failed: $(cat "$tmp_dir/b.err")"
  b_pid=''
  rm "$tmp_dir/a.in"

  run_psql -c "select schedule_revision from public.tournaments where id='$tournament_id'" >"$tmp_dir/revision"
  run_psql -c "select to_jsonb(m) from public.matches m where id='$match_id'" >"$tmp_dir/after.json"
  run_psql -c "select coalesce(jsonb_agg(to_jsonb(m) order by id),'[]'::jsonb) from public.matches m where tournament_id='$tournament_id' and id<>'$match_id'" >"$tmp_dir/others-after.json"
  node - "$tmp_dir" "$revision" "$winner_kind" <<'NODE'
const fs = require('node:fs'), assert = require('node:assert/strict');
const [dir, revision, kind] = process.argv.slice(2);
const read = name => fs.readFileSync(`${dir}/${name}`, 'utf8').trim();
const result = name => {
  const lines = read(name).split('\n').filter(line => line.startsWith('RESULT:'));
  assert.equal(lines.length, 1, `${name}: exactly one RPC response`);
  return JSON.parse(lines[0].slice(7));
};
const a = result('a.out'), b = result('b.out');
assert.equal(a.version, 1); assert.equal(a.ok, true); assert.equal(a.code, 'applied');
assert.equal(b.version, 1); assert.equal(b.ok, false); assert.equal(b.code, 'stale_revision');
assert.equal(BigInt(a.revision), BigInt(revision) + 1n);
assert.equal(BigInt(read('revision')), BigInt(revision) + 1n);
const before = JSON.parse(read('before.json')), after = JSON.parse(read('after.json'));
assert.equal(before.status, 'pending');
assert.equal(before.score_a, null); assert.equal(before.score_b, null);
assert.equal(before.end_scores, null); assert.equal(before.actual_started_at, null);
const expected = {...before, status: kind === 'start' ? 'playing' : 'done',
  score_a: kind === 'start' ? 0 : 13, score_b: kind === 'start' ? 0 : 7};
if (kind === 'start') {
  assert.equal(a.action, 'start');
  assert.equal(typeof a.actual_started_at, 'string');
  assert.ok(Number.isFinite(Date.parse(a.actual_started_at)));
  assert.equal(Date.parse(a.actual_started_at) % 1000, 0);
  assert.equal(after.actual_started_at, a.actual_started_at);
  expected.actual_started_at = a.actual_started_at;
}
assert.deepEqual(after, expected, 'winner poststate; loser leaves every other field intact');
assert.deepEqual(JSON.parse(read('others-after.json')), JSON.parse(read('others-before.json')),
  'other matches remain unchanged');
NODE
  printf '%s: applied / stale_revision; revision +1; poststate verified\n' "$label"
}

run_race 'start vs start' "$match_1" start start
run_race 'start vs score (start wins)' "$match_2" start score
run_race 'start vs score (score wins)' "$match_3" score start
printf 'PASS: match start concurrency T2\n'
