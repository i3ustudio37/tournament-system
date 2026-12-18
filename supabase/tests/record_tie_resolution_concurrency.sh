#!/usr/bin/env bash

# #19 M7 concurrency (plan §8.2). Run only after M7 is applied to the shared
# local DB; COMMITS fixture data on purpose and removes it on exit.
#
# Every race: A runs its RPC inside an open transaction and holds the
# tournament advisory lock; B is proved to be blocked by A (pg_blocking_pids),
# then A commits. B must come back `stale_revision`: nobody succeeds on a state
# that changed underneath it. Races:
#   1. record vs record (same team set)       -> one row
#   2. record vs score correction, both ways
#   3. delete vs score correction, both ways
#   4. record vs apply_advancement_v1, both ways; then a fresh record is
#      refused with `advancement_submitted`.
#   5. #67 M9: on a finished Swiss stage (with a pending bye row), record vs
#      record and record vs score correction, both ways.
set -euo pipefail

fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
readonly db_container='supabase_db_Sports_Tournament_Management'
docker_bin="$(command -v docker)" || fail 'docker is unavailable'
command -v node >/dev/null || fail 'node is unavailable'
[[ "$($docker_bin inspect --format '{{.State.Running}}' "$db_container")" == true ]] \
  || fail 'the designated local DB container is not running'
tmp_dir="$(mktemp -d /private/tmp/stm-tie-res.XXXXXX)"
[[ "$tmp_dir" =~ ^/private/tmp/stm-tie-res\.[A-Za-z0-9]{6}$ ]] || fail 'unexpected temp path'
read -r owner_id tournament_id division_id stage_1 stage_2 swiss_division stage_3 \
  <<<"$(node -e 'console.log(Array.from({length:7},()=>require("node:crypto").randomUUID()).join(" "))')"
read -r -a team <<<"$(node -e 'console.log(Array.from({length:4},()=>require("node:crypto").randomUUID()).join(" "))')"
read -r -a swiss_team <<<"$(node -e 'console.log(Array.from({length:5},()=>require("node:crypto").randomUUID()).join(" "))')"
readonly email="tie-res-${owner_id}@example.test"
readonly slug="tie-res-${tournament_id}"
# application_name is capped at 63 bytes: keep the per-run part short.
readonly run_tag="${owner_id:0:8}"
readonly app_a="stm_tieres_${run_tag}_A"
readonly app_b="stm_tieres_${run_tag}_B"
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
  (select count(*) from public.stages where id in ('$stage_1','$stage_2','$stage_3')) || '|' ||
  (select count(*) from public.stage_tie_resolutions where tournament_id='$tournament_id') || '|' ||
  (select count(*) from pg_catalog.pg_stat_activity where application_name in ('$app_a','$app_b'));
SQL
  )" && [[ "$remaining" == '0|0|0|0|0' ]]; then
    printf 'cleanup: users=0 tournaments=0 stages=0 resolutions=0 sessions=0 (exact fixture IDs)\n'
  else
    printf 'FAIL: cleanup left fixture rows or sessions: %s\n' "$remaining" >&2
    status=1
  fi
  rm -rf -- "$tmp_dir"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

[[ "$(run_psql -c "select to_regprocedure('public.record_tie_resolution_v1(uuid,bigint,uuid,text,integer,uuid[],text,text)') is not null")" == t ]] \
  || fail 'apply M7 to the local DB before running this script'
[[ "$(run_psql -c "select private.stage_tiebreak_config_valid_v1('swiss','{\"tiebreakRule\":\"diff-v1\"}',null)")" == t ]] \
  || fail 'apply M9 to the local DB before running this script'

# Four teams in one finished group; the final has one pending match.
run_psql <<SQL
begin;
insert into auth.users(id,email) values('$owner_id','$email');
insert into public.tournaments(id,owner_id,name,public_slug)
values('$tournament_id','$owner_id','Tie resolution concurrency','$slug');
insert into public.divisions(id,tournament_id,name,division_order)
values('$division_id','$tournament_id','Open',1);
insert into public.teams(id,tournament_id,division_id,name,team_no) values
('${team[0]}','$tournament_id','$division_id','A',1),
('${team[1]}','$tournament_id','$division_id','B',2),
('${team[2]}','$tournament_id','$division_id','C',3),
('${team[3]}','$tournament_id','$division_id','D',4);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
('$stage_1','$tournament_id','$division_id',1,'League','round_robin',
 '{"format":"round_robin","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":2,"groupCount":1,"pairingRule":"avoid-v1","tiebreakRule":"h2h-ratio-v1"}'),
('$stage_2','$tournament_id','$division_id',2,'Final','single_elim',
 '{"format":"single_elim","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"placementScope":2,"pairingRule":"avoid-v1"}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no)
select '$tournament_id','$division_id','$stage_1',t,1
from unnest(array['${team[0]}','${team[1]}','${team[2]}','${team[3]}']::uuid[]) as t;
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status)
select '$tournament_id','$division_id','$stage_1','rr:g1:r'||row_number() over ()||':m1',1,1,a,b,13,7,'done'
from (values
  ('${team[0]}'::uuid,'${team[1]}'::uuid),('${team[2]}'::uuid,'${team[3]}'::uuid),
  ('${team[0]}'::uuid,'${team[2]}'::uuid),('${team[1]}'::uuid,'${team[3]}'::uuid),
  ('${team[0]}'::uuid,'${team[3]}'::uuid),('${team[1]}'::uuid,'${team[2]}'::uuid)) as pairs(a,b);
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,match_no)
values('$tournament_id','$division_id','$stage_2','se:r1:m1',1,1);
-- #67: five teams, two Swiss rounds, all done; one pending bye row a round.
insert into public.divisions(id,tournament_id,name,division_order)
values('$swiss_division','$tournament_id','Swiss',2);
insert into public.teams(id,tournament_id,division_id,name,team_no) values
('${swiss_team[0]}','$tournament_id','$swiss_division','S1',11),
('${swiss_team[1]}','$tournament_id','$swiss_division','S2',12),
('${swiss_team[2]}','$tournament_id','$swiss_division','S3',13),
('${swiss_team[3]}','$tournament_id','$swiss_division','S4',14),
('${swiss_team[4]}','$tournament_id','$swiss_division','S5',15);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
('$stage_3','$tournament_id','$swiss_division',1,'Swiss','swiss',
 '{"format":"swiss","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null,"roundCount":2,"pairingRule":"avoid-v1","tiebreakRule":"swiss-v1:ow.pd.pf.h2h;self=zero;opp=full"}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id)
select '$tournament_id','$swiss_division','$stage_3',t
from unnest(array['${swiss_team[0]}','${swiss_team[1]}','${swiss_team[2]}','${swiss_team[3]}','${swiss_team[4]}']::uuid[]) as t;
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,score_a,score_b,status,court_no,scheduled_at) values
('$tournament_id','$swiss_division','$stage_3','swiss:r1:m1',1,11,'${swiss_team[0]}','${swiss_team[1]}',13,7,'done',1,now()),
('$tournament_id','$swiss_division','$stage_3','swiss:r1:m2',1,12,'${swiss_team[2]}','${swiss_team[3]}',13,7,'done',2,now()),
('$tournament_id','$swiss_division','$stage_3','swiss:r1:m3',1,null,'${swiss_team[4]}',null,null,null,'pending',null,null),
('$tournament_id','$swiss_division','$stage_3','swiss:r2:m1',2,21,'${swiss_team[0]}','${swiss_team[2]}',13,7,'done',1,now()),
('$tournament_id','$swiss_division','$stage_3','swiss:r2:m2',2,22,'${swiss_team[4]}','${swiss_team[1]}',13,7,'done',2,now()),
('$tournament_id','$swiss_division','$stage_3','swiss:r2:m3',2,null,'${swiss_team[3]}',null,null,null,'pending',null,null);
set local session_replication_role = replica;
update public.tournaments set published_at=now(),is_public=true where id='$tournament_id';
commit;
SQL

revision() { run_psql -c "select schedule_revision from public.tournaments where id='$tournament_id'"; }

# --- RPC bodies (SQL fragments evaluated at the given revision) ------------
record_sql() { # $1 revision, $2 team order (space separated indexes)
  local ids='' i
  for i in $2; do ids+="'${team[$i]}',"; done
  printf "select 'RESULT:' || public.record_tie_resolution_v1('%s',%s,'%s','group',null,array[%s]::uuid[],'playoff',null)::text;\n" \
    "$tournament_id" "$1" "$stage_1" "${ids%,}"
}
delete_sql() { # $1 revision
  printf "select 'RESULT:' || public.delete_tie_resolution_v1('%s',%s,(select id from public.stage_tie_resolutions where tournament_id='%s' limit 1))::text;\n" \
    "$tournament_id" "$1" "$tournament_id"
}
score_sql() { # $1 revision, $2 new score_b
  local expected
  expected="$(run_psql -c "select jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status) from public.matches where stage_id='$stage_1' and match_key='rr:g1:r1:m1'")"
  printf "select 'RESULT:' || public.correct_match_score_v1('%s',%s,'%s'::jsonb)::text;\n" "$tournament_id" "$1" \
    "{\"version\":1,\"target\":{\"expected\":$expected,\"next\":{\"score_a\":13,\"score_b\":$2,\"end_scores\":null,\"status\":\"done\"}}}"
}
advance_sql() { # $1 revision
  printf "select 'RESULT:' || public.apply_advancement_v1('%s','%s',%s,'[{\"team_id\":\"%s\",\"group_no\":null,\"seed_in_stage\":1},{\"team_id\":\"%s\",\"group_no\":null,\"seed_in_stage\":2}]'::jsonb,jsonb_build_array(jsonb_build_object('match_id',(select id from public.matches where stage_id='%s'),'team_a_id','%s','team_b_id','%s')),null)::text;\n" \
    "$tournament_id" "$stage_2" "$1" "${team[0]}" "${team[1]}" "$stage_2" "${team[0]}" "${team[1]}"
}

record_swiss_sql() { # $1 revision, $2 team order (space separated indexes)
  local ids='' i
  for i in $2; do ids+="'${swiss_team[$i]}',"; done
  printf "select 'RESULT:' || public.record_tie_resolution_v1('%s',%s,'%s','group',null,array[%s]::uuid[],'lot',null)::text;\n" \
    "$tournament_id" "$1" "$stage_3" "${ids%,}"
}
score_swiss_sql() { # $1 revision, $2 new score_b of swiss:r2:m2
  local expected
  expected="$(run_psql -c "select jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status) from public.matches where stage_id='$stage_3' and match_key='swiss:r2:m2'")"
  printf "select 'RESULT:' || public.correct_match_score_v1('%s',%s,'%s'::jsonb)::text;\n" "$tournament_id" "$1" \
    "{\"version\":1,\"target\":{\"expected\":$expected,\"next\":{\"score_a\":13,\"score_b\":$2,\"end_scores\":null,\"status\":\"done\"}}}"
}
swiss_rows() { run_psql -c "select count(*) from public.stage_tie_resolutions where stage_id='$stage_3'"; }

request_sql() {
  printf "begin; set local statement_timeout='30s'; set local idle_in_transaction_session_timeout='30s';\n"
  printf "select set_config('request.jwt.claim.sub','%s',true);\n" "$owner_id"
  printf "select set_config('request.jwt.claims','{\"sub\":\"%s\",\"role\":\"authenticated\"}',true);\n" "$owner_id"
  printf "select set_config('private.schedule_revision_markers','',true);\n"
  printf 'set local role authenticated;\n'
}

result_of() { # $1 file -> "ok" or the refusal code
  node -e '
    const lines = require("node:fs").readFileSync(process.argv[1], "utf8").split("\n").filter((l) => l.startsWith("RESULT:"));
    if (lines.length !== 1) { console.log("NO_RESULT"); process.exit(0); }
    const r = JSON.parse(lines[0].slice(7));
    console.log(r.ok ? "ok" : r.code);
  ' "$1"
}

# run_race LABEL A_SQL B_SQL EXPECT_A EXPECT_B
run_race() {
  local label=$1 a_sql=$2 b_sql=$3 expect_a=$4 expect_b=$5 observed before after
  before="$(revision)"
  mkfifo "$tmp_dir/a.in"
  run_psql <"$tmp_dir/a.in" >"$tmp_dir/a.out" 2>"$tmp_dir/a.err" &
  a_pid=$!
  exec 3>"$tmp_dir/a.in"
  fifo_open=1
  { printf "set application_name='%s';\n" "$app_a"; request_sql; printf '%s\n' "$a_sql"; } >&3
  observed=0
  for ((attempt=0; attempt<100; attempt++)); do
    if [[ "$(run_psql -c "select exists (select 1 from pg_catalog.pg_stat_activity a where application_name='$app_a' and state='idle in transaction' and exists (select 1 from pg_catalog.pg_locks l where l.pid=a.pid and l.locktype='advisory' and l.granted))")" == t ]] \
      && grep -q '^RESULT:' "$tmp_dir/a.out"; then observed=1; break; fi
    sleep 0.05
  done
  [[ "$observed" == 1 ]] || fail "$label: A did not run and hold the lock: $(cat "$tmp_dir/a.err" "$tmp_dir/a.out")"

  { printf "set application_name='%s';\n" "$app_b"; request_sql; printf '%s\n' "$b_sql"; printf 'commit;\n'; } \
    | run_psql 3>&- >"$tmp_dir/b.out" 2>"$tmp_dir/b.err" &
  b_pid=$!
  observed=0
  for ((attempt=0; attempt<100; attempt++)); do
    if [[ "$(run_psql -c "select exists (select 1 from pg_catalog.pg_stat_activity b join pg_catalog.pg_stat_activity a on a.application_name='$app_a' where b.application_name='$app_b' and b.state='active' and b.wait_event_type='Lock' and b.wait_event='advisory' and a.state='idle in transaction' and a.pid=any(pg_catalog.pg_blocking_pids(b.pid)))")" == t ]]; then observed=1; break; fi
    sleep 0.05
  done
  [[ "$observed" == 1 ]] || fail "$label: B was not proved to be blocked by A"
  printf 'commit;\n' >&3
  exec 3>&-
  fifo_open=0
  wait "$a_pid" || fail "$label: A failed: $(cat "$tmp_dir/a.err")"
  a_pid=''
  wait "$b_pid" || fail "$label: B failed: $(cat "$tmp_dir/b.err")"
  b_pid=''
  rm "$tmp_dir/a.in"

  local got_a got_b
  got_a="$(result_of "$tmp_dir/a.out")"
  got_b="$(result_of "$tmp_dir/b.out")"
  after="$(revision)"
  [[ "$got_a" == "$expect_a" ]] || fail "$label: A returned $got_a, expected $expect_a"
  [[ "$got_b" == "$expect_b" ]] || fail "$label: B returned $got_b, expected $expect_b"
  [[ "$after" == "$((before + 1))" ]] || fail "$label: revision moved $before -> $after, expected +1"
  printf '%s: A %s / B %s; revision +1\n' "$label" "$got_a" "$got_b"
}

count_rows() { run_psql -c "select count(*) from public.stage_tie_resolutions where tournament_id='$tournament_id'"; }

# 1. Two writes of the same team set at the same revision: one row.
r="$(revision)"
run_race 'record vs record (same set)' "$(record_sql "$r" '2 0 1 3')" "$(record_sql "$r" '0 1 2 3')" ok stale_revision
[[ "$(count_rows)" == 1 ]] || fail 'record vs record left more than one row'
[[ "$(run_psql -c "select team_ids[1] from public.stage_tie_resolutions where tournament_id='$tournament_id'")" == "${team[2]}" ]] \
  || fail 'record vs record kept the loser order'
printf 'record vs record: exactly one row, in the winner order\n'

# 2. Record vs score correction, both ways.
r="$(revision)"
run_race 'record vs score' "$(record_sql "$r" '3 2 1 0')" "$(score_sql "$r" 5)" ok stale_revision
r="$(revision)"
run_race 'score vs record' "$(score_sql "$r" 4)" "$(record_sql "$r" '1 0 2 3')" ok stale_revision
[[ "$(run_psql -c "select score_b from public.matches where stage_id='$stage_1' and match_key='rr:g1:r1:m1'")" == 4 ]] \
  || fail 'score vs record: the score did not land'

# 3. Delete vs score correction, both ways.
r="$(revision)"
run_race 'delete vs score' "$(delete_sql "$r")" "$(score_sql "$r" 3)" ok stale_revision
[[ "$(count_rows)" == 0 ]] || fail 'delete vs score: the row is still there'
r="$(revision)"
run_psql >/dev/null <<SQL
begin;
select set_config('request.jwt.claim.sub','$owner_id',true);
select set_config('request.jwt.claims','{"sub":"$owner_id","role":"authenticated"}',true);
set local role authenticated;
$(record_sql "$r" '0 1 2 3')
commit;
SQL
[[ "$(count_rows)" == 1 ]] || fail 'setup: could not record before score vs delete'
r="$(revision)"
run_race 'score vs delete' "$(score_sql "$r" 2)" "$(delete_sql "$r")" ok stale_revision
[[ "$(count_rows)" == 1 ]] || fail 'score vs delete: a stale delete removed the row'

# 4. Record vs advancement, both ways; afterwards recording is frozen.
r="$(revision)"
run_race 'record vs advancement' "$(record_sql "$r" '3 1 2 0')" "$(advance_sql "$r")" ok stale_revision
[[ "$(run_psql -c "select count(*) from public.stage_entries where stage_id='$stage_2'")" == 0 ]] \
  || fail 'record vs advancement: the stale advancement wrote entries'
r="$(revision)"
run_race 'advancement vs record' "$(advance_sql "$r")" "$(record_sql "$r" '1 2 3 0')" ok stale_revision
[[ "$(run_psql -c "select team_ids[1] from public.stage_tie_resolutions where tournament_id='$tournament_id'")" == "${team[3]}" ]] \
  || fail 'advancement vs record: the stale record overwrote the row'
r="$(revision)"
run_psql >"$tmp_dir/frozen.out" <<SQL
begin;
select set_config('request.jwt.claim.sub','$owner_id',true);
select set_config('request.jwt.claims','{"sub":"$owner_id","role":"authenticated"}',true);
select set_config('private.schedule_revision_markers','',true);
set local role authenticated;
$(record_sql "$r" '1 2 3 0')
$(delete_sql "$r")
commit;
SQL
[[ "$(grep -c 'advancement_submitted' "$tmp_dir/frozen.out")" == 2 ]] \
  || fail "after advancement, record and delete were not both refused: $(cat "$tmp_dir/frozen.out")"
printf 'after advancement: record and delete are refused (advancement_submitted)\n'

# 5. #67: a finished Swiss stage (pending bye rows) takes records under the
#    same lock and revision rules.
r="$(revision)"
run_race 'swiss record vs record (same set)' "$(record_swiss_sql "$r" '1 3')" "$(record_swiss_sql "$r" '3 1')" ok stale_revision
[[ "$(swiss_rows)" == 1 ]] || fail 'swiss record vs record left more than one row'
[[ "$(run_psql -c "select team_ids[1] from public.stage_tie_resolutions where stage_id='$stage_3'")" == "${swiss_team[1]}" ]] \
  || fail 'swiss record vs record kept the loser order'
r="$(revision)"
run_race 'swiss record vs score' "$(record_swiss_sql "$r" '3 1')" "$(score_swiss_sql "$r" 5)" ok stale_revision
r="$(revision)"
run_race 'swiss score vs record' "$(score_swiss_sql "$r" 4)" "$(record_swiss_sql "$r" '1 3')" ok stale_revision
[[ "$(run_psql -c "select score_b from public.matches where stage_id='$stage_3' and match_key='swiss:r2:m2'")" == 4 ]] \
  || fail 'swiss score vs record: the score did not land'
[[ "$(run_psql -c "select team_ids[1] from public.stage_tie_resolutions where stage_id='$stage_3'")" == "${swiss_team[3]}" ]] \
  || fail 'swiss score vs record: the stale record overwrote the row'
printf 'swiss: one row, stale writers refused\n'

printf 'PASS: tie resolution concurrency\n'
