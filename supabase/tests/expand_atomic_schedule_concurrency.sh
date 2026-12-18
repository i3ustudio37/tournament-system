#!/usr/bin/env bash

set -u -o pipefail

readonly fixture_user_id='00000000-0000-4000-8000-00000000c100'
readonly fixture_tournament_id='10000000-0000-4000-8000-00000000c100'
readonly fixture_division_id='20000000-0000-4000-8000-00000000c100'
readonly fixture_event_day_id='30000000-0000-4000-8000-00000000c100'
readonly fixture_email='stm-expand-concurrency-c100@example.test'
readonly fixture_slug='stm-expand-concurrency-c100'

# Docker/psql process startup and pg_stat_activity observation are host-side
# control-plane work, so they need budgets independent from the transaction's
# lock hold. A single five-second window made the assertion depend on machine
# load: the lock was correct, but session A could commit before B's wait was
# observable. These bounds keep every wait finite while leaving enough overlap
# for both advisory-lock scenarios on a loaded local Docker runtime.
readonly lock_hold_seconds=15
readonly sleep_readiness_timeout_seconds=8
readonly wait_observation_timeout_seconds=10
readonly completion_timeout_seconds=40

script_dir=''
repo_root=''
project_id=''
expected_name=''
invocation_token=''
fixture_owner_name=''
session_a_tag=''
session_b_tag=''
delete_session_a_tag=''
delete_session_b_tag=''
docker_bin=''
db_container=''
tmp_dir=''
tmp_valid=0
container_ready=0
fixture_owned=0
fixture_may_be_owned=0
session_tags_owned=0
cleanup_running=0
success_report_pending=0
a_pid=''
b_pid=''
a_reaped=0
b_reaped=0
a_status=-1
b_status=-1
b_elapsed=-1

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

run_psql() {
  "$docker_bin" exec -i "$db_container" \
    psql -X -v ON_ERROR_STOP=1 --no-password -U postgres -d postgres \
      -v "invocation_token=$invocation_token" \
      -v "fixture_owner_name=$fixture_owner_name" \
      -v "session_a_tag=$session_a_tag" \
      -v "session_b_tag=$session_b_tag" \
      -v "delete_session_a_tag=$delete_session_a_tag" \
      -v "delete_session_b_tag=$delete_session_b_tag" \
      -v "lock_hold_seconds=$lock_hold_seconds"
}

control_query() {
  run_psql
}

exact_line_count() {
  awk -v expected="$2" '
    $0 == expected { count += 1 }
    END { print count + 0 }
  ' "$1"
}

cleanup() {
  local original_status=$?
  local final_status=$original_status
  local command_status=0
  local cleanup_count=0
  local cleanup_failed=0

  trap - EXIT INT TERM HUP
  if (( cleanup_running != 0 )); then
    exit 1
  fi
  cleanup_running=1

  if (( container_ready == 1 && session_tags_owned == 1 )); then
    control_query >/dev/null 2>&1 <<'SQL'
\set QUIET 1
select pg_catalog.pg_terminate_backend(activity.pid)
from pg_catalog.pg_stat_activity as activity
where activity.application_name in (
  :'session_a_tag', :'session_b_tag',
  :'delete_session_a_tag', :'delete_session_b_tag'
)
  and activity.pid <> pg_catalog.pg_backend_pid();
SQL
    command_status=$?
    if (( command_status != 0 )); then
      cleanup_failed=1
    fi
  fi

  if [[ -n "$a_pid" ]] && (( a_reaped == 0 )); then
    if kill -0 "$a_pid" 2>/dev/null; then
      kill "$a_pid" 2>/dev/null || true
    fi
    wait "$a_pid" 2>/dev/null
    a_status=$?
    a_reaped=1
  fi

  if [[ -n "$b_pid" ]] && (( b_reaped == 0 )); then
    if kill -0 "$b_pid" 2>/dev/null; then
      kill "$b_pid" 2>/dev/null || true
    fi
    wait "$b_pid" 2>/dev/null
    b_status=$?
    b_reaped=1
  fi

  if (( container_ready == 1 && fixture_may_be_owned == 1 )); then
    control_query >"$tmp_dir/cleanup-delete.out" \
      2>"$tmp_dir/cleanup-delete.err" <<'SQL'
\set QUIET 1
begin;
set local statement_timeout = '5s';
delete from public.tournaments
where id = '10000000-0000-4000-8000-00000000c100'
  and owner_id = '00000000-0000-4000-8000-00000000c100'
  and name = :'fixture_owner_name'
  and public_slug = 'stm-expand-concurrency-c100'
  and exists (
    select 1 from auth.users
    where id = '00000000-0000-4000-8000-00000000c100'
      and email = 'stm-expand-concurrency-c100@example.test'
      and raw_app_meta_data ->> 'stm_expand_concurrency_owner'
        = :'invocation_token'
  );
delete from auth.users
where id = '00000000-0000-4000-8000-00000000c100'
  and email = 'stm-expand-concurrency-c100@example.test'
  and raw_app_meta_data ->> 'stm_expand_concurrency_owner' = :'invocation_token'
  and not exists (
    select 1 from public.tournaments
    where id = '10000000-0000-4000-8000-00000000c100'
  );
commit;
SQL
    command_status=$?
    if (( command_status != 0 )); then
      cleanup_failed=1
    fi
  fi

  if (( container_ready == 1 )); then
    control_query >"$tmp_dir/cleanup-verify.out" \
      2>"$tmp_dir/cleanup-verify.err" <<'SQL'
\set QUIET 1
\pset format unaligned
\pset tuples_only on
select case when
  not exists (
    select 1 from auth.users
    where id = '00000000-0000-4000-8000-00000000c100'
       or email = 'stm-expand-concurrency-c100@example.test'
  )
  and not exists (
    select 1 from public.tournaments
    where id = '10000000-0000-4000-8000-00000000c100'
       or public_slug = 'stm-expand-concurrency-c100'
  )
  and not exists (
    select 1 from public.divisions
    where id = '20000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.event_days
    where id = '30000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.courts
    where id = '40000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.teams
    where id = '60000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.stages
    where id = '50000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.stage_entries
    where id = '80000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.matches
    where id = '70000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from pg_catalog.pg_stat_activity
    where application_name in (
      :'session_a_tag', :'session_b_tag',
      :'delete_session_a_tag', :'delete_session_b_tag'
    )
  )
then 'CLEANUP_OK' else 'CLEANUP_FAILED' end;
SQL
    command_status=$?
    if (( command_status != 0 )); then
      cleanup_failed=1
    else
      cleanup_count="$(exact_line_count "$tmp_dir/cleanup-verify.out" 'CLEANUP_OK')"
      command_status=$?
      if (( command_status != 0 )) || [[ "$cleanup_count" != '1' ]]; then
        cleanup_failed=1
      fi
    fi
  fi

  if (( tmp_valid == 1 )); then
    if [[ "$tmp_dir" =~ ^/tmp/stm-expand-concurrency\.[A-Za-z0-9]{6}$ ]]; then
      rm -rf -- "$tmp_dir"
      command_status=$?
      if (( command_status != 0 )); then
        cleanup_failed=1
      fi
    else
      cleanup_failed=1
    fi
  fi

  if (( original_status == 0 && cleanup_failed == 1 )); then
    final_status=1
    printf 'FAIL: cleanup did not complete safely\n' >&2
  fi

  if (( final_status == 0 && success_report_pending == 1 )); then
    printf '%s\n' \
      'A observed sleeping' \
      'B observed advisory wait' \
      "B elapsed seconds: $b_elapsed" \
      'A ok revision=1 cleared=0' \
      'B stale_revision' \
      'final revision=1 day=540-1100' \
      'DELETE A held advisory lock' \
      'DELETE B blocked in unchanged RLS policy' \
      'DELETE B completed after release with full cascade' \
      'PASS'
  fi

  exit "$final_status"
}

on_signal() {
  exit "$1"
}

trap cleanup EXIT
trap 'on_signal 130' INT
trap 'on_signal 143' TERM
trap 'on_signal 129' HUP

script_dir="$(CDPATH= cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
[[ -n "$script_dir" ]] || fail 'cannot resolve script directory'
repo_root="$(CDPATH= cd -P -- "$script_dir/../.." && pwd)"
[[ -n "$repo_root" ]] || fail 'cannot resolve repository root'
[[ -f "$repo_root/supabase/config.toml" ]] || fail 'supabase/config.toml is missing'

project_count="$(awk '
  /^[[:space:]]*project_id[[:space:]]*=/ { count += 1 }
  END { print count + 0 }
' "$repo_root/supabase/config.toml")"
[[ "$project_count" == '1' ]] || fail 'config must contain exactly one project_id'

project_line="$(awk '
  /^[[:space:]]*project_id[[:space:]]*=/ {
    sub(/^[^=]*=[[:space:]]*/, "")
    print
    exit
  }
' "$repo_root/supabase/config.toml")"
if [[ "$project_line" =~ ^\"([A-Za-z0-9_]+)\"[[:space:]]*$ ]]; then
  project_id="${BASH_REMATCH[1]}"
else
  fail 'project_id must contain only letters, digits, and underscores'
fi
[[ "$project_id" =~ ^[A-Za-z0-9_]+$ ]] || fail 'invalid project_id'
expected_name="supabase_db_${project_id}"

tmp_dir="$(mktemp -d /tmp/stm-expand-concurrency.XXXXXX)"
if [[ "$tmp_dir" =~ ^/tmp/stm-expand-concurrency\.[A-Za-z0-9]{6}$ ]]; then
  tmp_valid=1
else
  fail 'mktemp returned an unexpected path'
fi

invocation_epoch="$(date +%s)"
shell_pid="$$"
tmp_suffix="${tmp_dir##*.}"
[[ "$invocation_epoch" =~ ^[0-9]+$ ]] || fail 'cannot create invocation epoch token'
[[ "$shell_pid" =~ ^[0-9]+$ ]] || fail 'cannot create invocation process token'
[[ "$tmp_suffix" =~ ^[A-Za-z0-9]{6}$ ]] || fail 'cannot create invocation temp token'
invocation_token="c100_${shell_pid}_${invocation_epoch}_${tmp_suffix}"
session_a_tag="stm_expand_c100_A_${shell_pid}_${invocation_epoch}_${tmp_suffix}"
session_b_tag="stm_expand_c100_B_${shell_pid}_${invocation_epoch}_${tmp_suffix}"
delete_session_a_tag="stm_delete_c100_A_${shell_pid}_${invocation_epoch}_${tmp_suffix}"
delete_session_b_tag="stm_delete_c100_B_${shell_pid}_${invocation_epoch}_${tmp_suffix}"
fixture_owner_name="Concurrency c100 ${invocation_token}"
[[ "$invocation_token" =~ ^[A-Za-z0-9_]+$ ]] || fail 'invalid invocation token'
[[ "$session_a_tag" =~ ^[A-Za-z0-9_]+$ ]] || fail 'invalid session A tag'
[[ "$session_b_tag" =~ ^[A-Za-z0-9_]+$ ]] || fail 'invalid session B tag'
[[ "$delete_session_a_tag" =~ ^[A-Za-z0-9_]+$ ]] \
  || fail 'invalid DELETE session A tag'
[[ "$delete_session_b_tag" =~ ^[A-Za-z0-9_]+$ ]] \
  || fail 'invalid DELETE session B tag'
(( ${#session_a_tag} <= 63 )) || fail 'session A tag is too long'
(( ${#session_b_tag} <= 63 )) || fail 'session B tag is too long'
(( ${#delete_session_a_tag} <= 63 )) || fail 'DELETE session A tag is too long'
(( ${#delete_session_b_tag} <= 63 )) || fail 'DELETE session B tag is too long'
(( ${#fixture_owner_name} <= 120 )) || fail 'fixture owner name is too long'

if command -v docker >/dev/null 2>&1; then
  docker_bin="$(command -v docker)"
else
  docker_bin='/Applications/Docker.app/Contents/Resources/bin/docker'
fi
[[ -x "$docker_bin" ]] || fail 'Docker CLI is unavailable or not executable'

if [[ -n "${DOCKER_HOST-}" ]] \
  && [[ ! "${DOCKER_HOST}" =~ ^unix:///[^[:space:]]+$ ]]; then
  fail 'DOCKER_HOST must be an absolute local unix socket'
fi

docker_endpoint="$("$docker_bin" context inspect \
  --format '{{(index .Endpoints "docker").Host}}' 2>/dev/null)"
[[ "$docker_endpoint" =~ ^unix:///[^[:space:]]+$ ]] \
  || fail 'current Docker context is not a local unix socket'

"$docker_bin" ps --format '{{.ID}}|{{.Names}}' \
  >"$tmp_dir/docker-ps.out" 2>"$tmp_dir/docker-ps.err"
docker_status=$?
(( docker_status == 0 )) || fail 'cannot list running Docker containers'

candidate_count="$(awk -F '|' -v expected="$expected_name" '
  $2 == expected { count += 1 }
  END { print count + 0 }
' "$tmp_dir/docker-ps.out")"
[[ "$candidate_count" == '1' ]] || fail 'expected exactly one running database container'

db_container="$(awk -F '|' -v expected="$expected_name" '
  $2 == expected { print $1 }
' "$tmp_dir/docker-ps.out")"
[[ "$db_container" =~ ^[0-9a-f]+$ ]] || fail 'database container id is invalid'

db_running="$("$docker_bin" inspect --format '{{.State.Running}}' \
  "$db_container" 2>/dev/null)"
[[ "$db_running" == 'true' ]] || fail 'database container is not running'

db_name="$("$docker_bin" inspect --format '{{.Name}}' \
  "$db_container" 2>/dev/null)"
[[ "$db_name" == "/$expected_name" ]] || fail 'database container name mismatch'

db_project_label="$("$docker_bin" inspect \
  --format '{{index .Config.Labels "com.supabase.cli.project"}}' \
  "$db_container" 2>/dev/null)"
[[ "$db_project_label" == "$project_id" ]] || fail 'database project label mismatch'

db_workdir_label="$("$docker_bin" inspect \
  --format '{{index .Config.Labels "com.supabase.cli.workdir"}}' \
  "$db_container" 2>/dev/null)"
[[ "$db_workdir_label" == "$repo_root" ]] || fail 'database workdir label mismatch'

db_image="$("$docker_bin" inspect --format '{{.Config.Image}}' \
  "$db_container" 2>/dev/null)"
if [[ ! "$db_image" =~ ^(supabase/postgres|docker\.io/supabase/postgres|public\.ecr\.aws/supabase/postgres)(:|@)[A-Za-z0-9._:@+-]+$ ]]; then
  fail 'database image is not a trusted Supabase Postgres reference'
fi
container_ready=1

control_query >"$tmp_dir/preflight.out" 2>"$tmp_dir/preflight.err" <<'SQL'
\set QUIET 1
\pset format unaligned
\pset tuples_only on
select case when
  pg_catalog.current_setting('server_version_num')::integer between 170000 and 179999
  and exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260805003125'
  )
  and pg_catalog.to_regprocedure(
    'public.edit_event_day(uuid,uuid,bigint,integer,integer,jsonb)'
  ) is not null
  and not exists (
    select 1 from pg_catalog.pg_attribute
    where attrelid = 'public.tournaments'::pg_catalog.regclass
      and attname = 'event_date'
      and attnum > 0
      and not attisdropped
  )
  and not exists (
    select 1 from auth.users
    where id = '00000000-0000-4000-8000-00000000c100'
       or email = 'stm-expand-concurrency-c100@example.test'
  )
  and not exists (
    select 1 from public.tournaments
    where id = '10000000-0000-4000-8000-00000000c100'
       or public_slug = 'stm-expand-concurrency-c100'
  )
  and not exists (
    select 1 from public.divisions
    where id = '20000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.event_days
    where id = '30000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.courts
    where id = '40000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.teams
    where id = '60000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.stages
    where id = '50000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.stage_entries
    where id = '80000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.matches
    where id = '70000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from pg_catalog.pg_stat_activity
    where application_name in (
      :'session_a_tag', :'session_b_tag',
      :'delete_session_a_tag', :'delete_session_b_tag'
    )
  )
then 'PREFLIGHT_OK' else 'PREFLIGHT_FAILED' end;
SQL
preflight_status=$?
(( preflight_status == 0 )) || fail 'database preflight query failed'
preflight_count="$(exact_line_count "$tmp_dir/preflight.out" 'PREFLIGHT_OK')"
[[ "$preflight_count" == '1' ]] || fail 'database preflight requirements are not satisfied'
session_tags_owned=1
fixture_may_be_owned=1

control_query >"$tmp_dir/setup.out" 2>"$tmp_dir/setup.err" <<'SQL'
\set QUIET 1
\pset format unaligned
\pset tuples_only on
begin;
set local statement_timeout = '5s';
select pg_catalog.set_config(
  'stm.expand_concurrency_invocation_token', :'invocation_token', true
);
select pg_catalog.set_config(
  'stm.expand_concurrency_fixture_owner_name', :'fixture_owner_name', true
);
insert into auth.users (id, email, raw_app_meta_data)
values (
  '00000000-0000-4000-8000-00000000c100',
  'stm-expand-concurrency-c100@example.test',
  pg_catalog.jsonb_build_object(
    'stm_expand_concurrency_owner', :'invocation_token'
  )
);
insert into public.tournaments (
  id, owner_id, name, public_slug, is_public
)
values (
  '10000000-0000-4000-8000-00000000c100',
  '00000000-0000-4000-8000-00000000c100',
  :'fixture_owner_name',
  'stm-expand-concurrency-c100',
  false
);
insert into public.divisions (id, tournament_id, name, division_order)
values (
  '20000000-0000-4000-8000-00000000c100',
  '10000000-0000-4000-8000-00000000c100',
  'Concurrency division',
  1
);
insert into public.event_days (
  id, tournament_id, day_date, day_order, start_minute, end_minute, breaks
)
values (
  '30000000-0000-4000-8000-00000000c100',
  '10000000-0000-4000-8000-00000000c100',
  '2026-08-20',
  1,
  540,
  1080,
  '[]'::jsonb
);
insert into public.courts (id, tournament_id, court_no, name)
values (
  '40000000-0000-4000-8000-00000000c100',
  '10000000-0000-4000-8000-00000000c100',
  1,
  'Concurrency court'
);
insert into public.division_days (
  tournament_id, division_id, event_day_id, start_minute, end_minute
)
values (
  '10000000-0000-4000-8000-00000000c100',
  '20000000-0000-4000-8000-00000000c100',
  '30000000-0000-4000-8000-00000000c100',
  540,
  1080
);
insert into public.division_courts (
  tournament_id, division_id, court_id, court_no
)
values (
  '10000000-0000-4000-8000-00000000c100',
  '20000000-0000-4000-8000-00000000c100',
  '40000000-0000-4000-8000-00000000c100',
  1
);
insert into public.teams (
  id, tournament_id, division_id, name, team_no
)
values (
  '60000000-0000-4000-8000-00000000c100',
  '10000000-0000-4000-8000-00000000c100',
  '20000000-0000-4000-8000-00000000c100',
  'Concurrency team',
  1
);
insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
)
values (
  '50000000-0000-4000-8000-00000000c100',
  '10000000-0000-4000-8000-00000000c100',
  '20000000-0000-4000-8000-00000000c100',
  1,
  'Concurrency stage',
  'round_robin',
  '{}'::jsonb
);
insert into public.stage_entries (
  id, tournament_id, division_id, stage_id, team_id
)
values (
  '80000000-0000-4000-8000-00000000c100',
  '10000000-0000-4000-8000-00000000c100',
  '20000000-0000-4000-8000-00000000c100',
  '50000000-0000-4000-8000-00000000c100',
  '60000000-0000-4000-8000-00000000c100'
);
update public.tournaments
set schedule_revision = 0
where id = '10000000-0000-4000-8000-00000000c100';
do $body$
begin
  if not exists (
    select 1 from auth.users
    where id = '00000000-0000-4000-8000-00000000c100'
      and email = 'stm-expand-concurrency-c100@example.test'
      and raw_app_meta_data ->> 'stm_expand_concurrency_owner'
        = pg_catalog.current_setting(
          'stm.expand_concurrency_invocation_token'
        )
  ) or not exists (
    select 1 from public.tournaments
    where id = '10000000-0000-4000-8000-00000000c100'
      and owner_id = '00000000-0000-4000-8000-00000000c100'
      and name = pg_catalog.current_setting(
        'stm.expand_concurrency_fixture_owner_name'
      )
      and public_slug = 'stm-expand-concurrency-c100'
      and is_public = false
      and schedule_revision = 0
  ) or not exists (
    select 1 from public.divisions
    where id = '20000000-0000-4000-8000-00000000c100'
      and tournament_id = '10000000-0000-4000-8000-00000000c100'
      and name = 'Concurrency division'
      and division_order = 1
  ) or not exists (
    select 1 from public.event_days
    where id = '30000000-0000-4000-8000-00000000c100'
      and tournament_id = '10000000-0000-4000-8000-00000000c100'
      and day_date = '2026-08-20'
      and day_order = 1
      and start_minute = 540
      and end_minute = 1080
      and breaks = '[]'::jsonb
  ) or (select pg_catalog.count(*) from public.divisions
        where tournament_id = '10000000-0000-4000-8000-00000000c100') <> 1
    or (select pg_catalog.count(*) from public.event_days
        where tournament_id = '10000000-0000-4000-8000-00000000c100') <> 1
    or (select pg_catalog.count(*) from public.courts
        where tournament_id = '10000000-0000-4000-8000-00000000c100') <> 1
    or (select pg_catalog.count(*) from public.division_days
        where tournament_id = '10000000-0000-4000-8000-00000000c100') <> 1
    or (select pg_catalog.count(*) from public.division_courts
        where tournament_id = '10000000-0000-4000-8000-00000000c100') <> 1
    or (select pg_catalog.count(*) from public.teams
        where tournament_id = '10000000-0000-4000-8000-00000000c100') <> 1
    or (select pg_catalog.count(*) from public.stages
        where tournament_id = '10000000-0000-4000-8000-00000000c100') <> 1
    or (select pg_catalog.count(*) from public.stage_entries
        where tournament_id = '10000000-0000-4000-8000-00000000c100') <> 1
    or exists (select 1 from public.matches
        where tournament_id = '10000000-0000-4000-8000-00000000c100')
  then
    raise exception 'fixture fingerprint mismatch';
  end if;
end
$body$;
commit;
select 'SETUP_OK';
SQL
setup_status=$?
(( setup_status == 0 )) || fail 'fixture setup transaction failed'
setup_count="$(exact_line_count "$tmp_dir/setup.out" 'SETUP_OK')"
[[ "$setup_count" == '1' ]] || fail 'fixture setup did not produce one success record'
fixture_owned=1

a_start="$(date +%s)"
[[ "$a_start" =~ ^[0-9]+$ ]] || fail 'cannot read epoch time for session A'
run_psql >"$tmp_dir/a.out" 2>"$tmp_dir/a.err" <<'SQL' &
\set QUIET 1
\pset format unaligned
\pset tuples_only on
begin;
set local application_name = :'session_a_tag';
do $body$
begin
  perform pg_catalog.set_config(
    'request.jwt.claim.sub',
    '00000000-0000-4000-8000-00000000c100',
    true
  );
  perform pg_catalog.set_config(
    'request.jwt.claims',
    '{"sub":"00000000-0000-4000-8000-00000000c100","role":"authenticated"}',
    true
  );
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end
$body$;
set local role authenticated;
with rpc(value) as (
  select public.edit_event_day(
    '10000000-0000-4000-8000-00000000c100',
    '30000000-0000-4000-8000-00000000c100',
    0,
    540,
    1100,
    '[]'::jsonb
  )
)
select pg_catalog.concat(
  'A_RESULT|', value ->> 'ok', '|', value ->> 'revision', '|',
  value ->> 'cleared_match_count'
)
from rpc;
reset role;
select pg_catalog.pg_sleep(:'lock_hold_seconds'::double precision);
commit;
SQL
a_pid=$!

a_ready_deadline=$((a_start + sleep_readiness_timeout_seconds))
a_sleep_observed=0
while (( $(date +%s) <= a_ready_deadline )); do
  if ! kill -0 "$a_pid" 2>/dev/null; then
    fail 'session A exited before its sleep was observed'
  fi
  a_probe="$(control_query 2>/dev/null <<'SQL'
\set QUIET 1
\pset format unaligned
\pset tuples_only on
select case when pg_catalog.count(*) = 1 then 'A_SLEEPING' else 'A_NOT_READY' end
from pg_catalog.pg_stat_activity
where application_name = :'session_a_tag'
  and wait_event_type = 'Timeout'
  and wait_event = 'PgSleep';
SQL
)"
  probe_status=$?
  if (( probe_status == 0 )) && [[ "$a_probe" == 'A_SLEEPING' ]]; then
    a_sleep_observed=1
    break
  fi
  sleep 0.1
done
(( a_sleep_observed == 1 )) || fail 'session A sleep readiness deadline expired'

if ! kill -0 "$a_pid" 2>/dev/null; then
  fail 'session A exited before session B launch'
fi

b_start="$(date +%s)"
[[ "$b_start" =~ ^[0-9]+$ ]] || fail 'cannot read epoch time for session B'
run_psql >"$tmp_dir/b.out" 2>"$tmp_dir/b.err" <<'SQL' &
\set QUIET 1
\pset format unaligned
\pset tuples_only on
begin;
set local application_name = :'session_b_tag';
do $body$
begin
  perform pg_catalog.set_config(
    'request.jwt.claim.sub',
    '00000000-0000-4000-8000-00000000c100',
    true
  );
  perform pg_catalog.set_config(
    'request.jwt.claims',
    '{"sub":"00000000-0000-4000-8000-00000000c100","role":"authenticated"}',
    true
  );
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end
$body$;
set local role authenticated;
with rpc(value) as (
  select public.edit_event_day(
    '10000000-0000-4000-8000-00000000c100',
    '30000000-0000-4000-8000-00000000c100',
    0,
    540,
    1120,
    '[]'::jsonb
  )
)
select pg_catalog.concat(
  'B_RESULT|', value ->> 'ok', '|', value ->> 'code'
)
from rpc;
reset role;
commit;
SQL
b_pid=$!

b_wait_deadline=$((b_start + wait_observation_timeout_seconds))
b_wait_observed=0
while (( $(date +%s) <= b_wait_deadline )); do
  if ! kill -0 "$a_pid" 2>/dev/null; then
    fail 'session A exited before session B advisory wait was observed'
  fi
  if ! kill -0 "$b_pid" 2>/dev/null; then
    fail 'session B exited before its advisory wait was observed'
  fi
  b_probe="$(control_query 2>/dev/null <<'SQL'
\set QUIET 1
\pset format unaligned
\pset tuples_only on
select case when pg_catalog.count(*) = 1 then 'B_WAITING' else 'B_NOT_WAITING' end
from pg_catalog.pg_stat_activity
where application_name = :'session_b_tag'
  and wait_event_type = 'Lock'
  and wait_event = 'advisory';
SQL
)"
  probe_status=$?
  if (( probe_status == 0 )) && [[ "$b_probe" == 'B_WAITING' ]]; then
    b_wait_observed=1
    break
  fi
  sleep 0.1
done
(( b_wait_observed == 1 )) || fail 'session B advisory-wait deadline expired'

completion_deadline=$((a_start + completion_timeout_seconds))
b_end=''
while :; do
  a_alive=0
  b_alive=0
  if kill -0 "$a_pid" 2>/dev/null; then a_alive=1; fi
  if kill -0 "$b_pid" 2>/dev/null; then
    b_alive=1
  elif [[ -z "$b_end" ]]; then
    b_end="$(date +%s)"
    [[ "$b_end" =~ ^[0-9]+$ ]] || fail 'cannot read session B completion time'
  fi
  if (( a_alive == 0 && b_alive == 0 )); then
    break
  fi
  now="$(date +%s)"
  [[ "$now" =~ ^[0-9]+$ ]] || fail 'cannot read completion epoch time'
  if (( now > completion_deadline )); then
    fail 'session completion deadline expired'
  fi
  sleep 0.1
done

wait "$a_pid"
a_status=$?
a_reaped=1
wait "$b_pid"
b_status=$?
b_reaped=1
[[ -n "$b_end" ]] || fail 'session B completion time was not recorded'
b_elapsed=$((b_end - b_start))

(( a_status == 0 )) || fail 'session A psql exited nonzero'
(( b_status == 0 )) || fail 'session B psql exited nonzero'
(( b_elapsed >= 2 )) || fail 'session B did not remain blocked for two seconds'

a_result_count="$(exact_line_count "$tmp_dir/a.out" 'A_RESULT|true|1|0')"
[[ "$a_result_count" == '1' ]] || fail 'session A result record is missing or duplicated'
b_result_count="$(exact_line_count "$tmp_dir/b.out" 'B_RESULT|false|stale_revision')"
[[ "$b_result_count" == '1' ]] || fail 'session B stale result is missing or duplicated'

control_query >"$tmp_dir/final.out" 2>"$tmp_dir/final.err" <<'SQL'
\set QUIET 1
\pset format unaligned
\pset tuples_only on
select case when
  exists (
    select 1 from auth.users
    where id = '00000000-0000-4000-8000-00000000c100'
      and email = 'stm-expand-concurrency-c100@example.test'
      and raw_app_meta_data ->> 'stm_expand_concurrency_owner'
        = :'invocation_token'
  )
  and exists (
    select 1 from public.tournaments
    where id = '10000000-0000-4000-8000-00000000c100'
      and owner_id = '00000000-0000-4000-8000-00000000c100'
      and name = :'fixture_owner_name'
      and public_slug = 'stm-expand-concurrency-c100'
      and is_public = false
      and schedule_revision = 1
  )
  and exists (
    select 1 from public.divisions
    where id = '20000000-0000-4000-8000-00000000c100'
      and tournament_id = '10000000-0000-4000-8000-00000000c100'
      and name = 'Concurrency division'
      and division_order = 1
  )
  and exists (
    select 1 from public.event_days
    where id = '30000000-0000-4000-8000-00000000c100'
      and tournament_id = '10000000-0000-4000-8000-00000000c100'
      and day_date = '2026-08-20'
      and day_order = 1
      and start_minute = 540
      and end_minute = 1100
      and breaks = '[]'::jsonb
  )
  and (select pg_catalog.count(*) from public.divisions
       where tournament_id = '10000000-0000-4000-8000-00000000c100') = 1
  and (select pg_catalog.count(*) from public.event_days
       where tournament_id = '10000000-0000-4000-8000-00000000c100') = 1
  and (select pg_catalog.count(*) from public.courts
       where tournament_id = '10000000-0000-4000-8000-00000000c100') = 1
  and (select pg_catalog.count(*) from public.division_days
       where tournament_id = '10000000-0000-4000-8000-00000000c100') = 1
  and (select pg_catalog.count(*) from public.division_courts
       where tournament_id = '10000000-0000-4000-8000-00000000c100') = 1
  and (select pg_catalog.count(*) from public.teams
       where tournament_id = '10000000-0000-4000-8000-00000000c100') = 1
  and (select pg_catalog.count(*) from public.stages
       where tournament_id = '10000000-0000-4000-8000-00000000c100') = 1
  and (select pg_catalog.count(*) from public.stage_entries
       where tournament_id = '10000000-0000-4000-8000-00000000c100') = 1
  and not exists (select 1 from public.matches
       where tournament_id = '10000000-0000-4000-8000-00000000c100')
then 'FINAL_OK|revision=1|day=540-1100' else 'FINAL_FAILED' end;
SQL
final_query_status=$?
(( final_query_status == 0 )) || fail 'final state query failed'
final_count="$(exact_line_count "$tmp_dir/final.out" 'FINAL_OK|revision=1|day=540-1100')"
[[ "$final_count" == '1' ]] || fail 'final fixture fingerprint mismatch'

# Add a pending match only after the edit-overlap case, whose successful edit
# intentionally clears every match. The DELETE case therefore begins with a
# real row in every child-table branch and can prove the complete cascade.
control_query >"$tmp_dir/delete-augment.out" \
  2>"$tmp_dir/delete-augment.err" <<'SQL'
\set QUIET 1
\pset format unaligned
\pset tuples_only on
begin;
set local statement_timeout = '5s';
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, status
)
values (
  '70000000-0000-4000-8000-00000000c100',
  '10000000-0000-4000-8000-00000000c100',
  '20000000-0000-4000-8000-00000000c100',
  '50000000-0000-4000-8000-00000000c100',
  'concurrency:m1',
  1,
  '60000000-0000-4000-8000-00000000c100',
  'pending'
);
commit;
select case when pg_catalog.count(*) = 1
  then 'DELETE_AUGMENT_OK' else 'DELETE_AUGMENT_FAILED' end
from public.matches
where id = '70000000-0000-4000-8000-00000000c100'
  and tournament_id = '10000000-0000-4000-8000-00000000c100'
  and division_id = '20000000-0000-4000-8000-00000000c100'
  and stage_id = '50000000-0000-4000-8000-00000000c100'
  and team_a_id = '60000000-0000-4000-8000-00000000c100'
  and status = 'pending';
SQL
delete_augment_status=$?
(( delete_augment_status == 0 )) || fail 'DELETE fixture augmentation failed'
delete_augment_count="$(
  exact_line_count "$tmp_dir/delete-augment.out" 'DELETE_AUGMENT_OK'
)"
[[ "$delete_augment_count" == '1' ]] \
  || fail 'DELETE fixture augmentation fingerprint mismatch'

# ---------------------------------------------------------------------------
# Parent DELETE: the unchanged RLS policy blocks before the DELETE-only trigger
# ---------------------------------------------------------------------------

# Reuse the supervised process slots only after the original overlap sessions
# were both reaped. Session A owns the same transaction-scoped advisory lock;
# session B's authenticated owner DELETE must wait inside
# tournaments_owner_delete, not fail early in the trigger.
a_pid=''
b_pid=''
a_reaped=0
b_reaped=0
a_status=-1
b_status=-1

delete_a_start="$(date +%s)"
[[ "$delete_a_start" =~ ^[0-9]+$ ]] || fail 'cannot read DELETE session A start time'
run_psql >"$tmp_dir/delete-a.out" 2>"$tmp_dir/delete-a.err" <<'SQL' &
\set QUIET 1
\pset format unaligned
\pset tuples_only on
begin;
set local application_name = :'delete_session_a_tag';
do $body$
begin
  perform pg_catalog.set_config(
    'request.jwt.claim.sub',
    '00000000-0000-4000-8000-00000000c100',
    true
  );
  perform pg_catalog.set_config(
    'request.jwt.claims',
    '{"sub":"00000000-0000-4000-8000-00000000c100","role":"authenticated"}',
    true
  );
end
$body$;
set local role authenticated;
select case
  when private.lock_owned_tournament(
    '10000000-0000-4000-8000-00000000c100'
  ) then 'DELETE_A_LOCKED'
  else 'DELETE_A_NOT_OWNER'
end;
reset role;
select pg_catalog.pg_sleep(:'lock_hold_seconds'::double precision);
commit;
SQL
a_pid=$!

delete_a_ready_deadline=$((delete_a_start + sleep_readiness_timeout_seconds))
delete_a_sleep_observed=0
while (( $(date +%s) <= delete_a_ready_deadline )); do
  if ! kill -0 "$a_pid" 2>/dev/null; then
    fail 'DELETE session A exited before its sleep was observed'
  fi
  delete_a_probe="$(control_query 2>/dev/null <<'SQL'
\set QUIET 1
\pset format unaligned
\pset tuples_only on
select case when pg_catalog.count(*) = 1
  then 'DELETE_A_SLEEPING' else 'DELETE_A_NOT_READY' end
from pg_catalog.pg_stat_activity
where application_name = :'delete_session_a_tag'
  and wait_event_type = 'Timeout'
  and wait_event = 'PgSleep';
SQL
)"
  probe_status=$?
  if (( probe_status == 0 )) \
    && [[ "$delete_a_probe" == 'DELETE_A_SLEEPING' ]]; then
    delete_a_sleep_observed=1
    break
  fi
  sleep 0.1
done
(( delete_a_sleep_observed == 1 )) \
  || fail 'DELETE session A sleep readiness deadline expired'

delete_b_start="$(date +%s)"
[[ "$delete_b_start" =~ ^[0-9]+$ ]] || fail 'cannot read DELETE session B start time'
run_psql >"$tmp_dir/delete-b.out" 2>"$tmp_dir/delete-b.err" <<'SQL' &
\set QUIET 1
\pset format unaligned
\pset tuples_only on
begin;
set local application_name = :'delete_session_b_tag';
do $body$
begin
  perform pg_catalog.set_config(
    'request.jwt.claim.sub',
    '00000000-0000-4000-8000-00000000c100',
    true
  );
  perform pg_catalog.set_config(
    'request.jwt.claims',
    '{"sub":"00000000-0000-4000-8000-00000000c100","role":"authenticated"}',
    true
  );
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end
$body$;
set local role authenticated;
with deleted as (
  delete from public.tournaments
  where id = '10000000-0000-4000-8000-00000000c100'
  returning id
)
select case when pg_catalog.count(*) = 1
  then 'DELETE_B_DELETED' else 'DELETE_B_NOT_DELETED' end
from deleted;
reset role;
commit;
SQL
b_pid=$!

delete_b_wait_deadline=$((delete_b_start + wait_observation_timeout_seconds))
delete_b_wait_observed=0
while (( $(date +%s) <= delete_b_wait_deadline )); do
  if ! kill -0 "$a_pid" 2>/dev/null; then
    fail 'DELETE session A exited before policy wait was observed'
  fi
  if ! kill -0 "$b_pid" 2>/dev/null; then
    fail 'DELETE session B completed before the unchanged policy lock released'
  fi
  delete_b_probe="$(control_query 2>/dev/null <<'SQL'
\set QUIET 1
\pset format unaligned
\pset tuples_only on
select case when pg_catalog.count(*) = 1
  then 'DELETE_B_WAITING' else 'DELETE_B_NOT_WAITING' end
from pg_catalog.pg_stat_activity
where application_name = :'delete_session_b_tag'
  and wait_event_type = 'Lock'
  and wait_event = 'advisory';
SQL
)"
  probe_status=$?
  if (( probe_status == 0 )) \
    && [[ "$delete_b_probe" == 'DELETE_B_WAITING' ]]; then
    delete_b_wait_observed=1
    break
  fi
  sleep 0.1
done
(( delete_b_wait_observed == 1 )) \
  || fail 'DELETE session B policy advisory-wait deadline expired'

# A separate liveness check after observing the wait proves B did not cross
# the policy early and merely linger while committing its already-run DELETE.
sleep 1
kill -0 "$b_pid" 2>/dev/null \
  || fail 'DELETE session B completed before session A released the lock'

delete_completion_deadline=$((delete_a_start + completion_timeout_seconds))
while :; do
  delete_a_alive=0
  delete_b_alive=0
  if kill -0 "$a_pid" 2>/dev/null; then delete_a_alive=1; fi
  if kill -0 "$b_pid" 2>/dev/null; then delete_b_alive=1; fi
  if (( delete_a_alive == 0 && delete_b_alive == 0 )); then
    break
  fi
  now="$(date +%s)"
  [[ "$now" =~ ^[0-9]+$ ]] || fail 'cannot read DELETE completion time'
  if (( now > delete_completion_deadline )); then
    fail 'DELETE session completion deadline expired'
  fi
  sleep 0.1
done

wait "$a_pid"
a_status=$?
a_reaped=1
wait "$b_pid"
b_status=$?
b_reaped=1
(( a_status == 0 )) || fail 'DELETE session A psql exited nonzero'
(( b_status == 0 )) || fail 'DELETE session B psql exited nonzero'

delete_a_result_count="$(
  exact_line_count "$tmp_dir/delete-a.out" 'DELETE_A_LOCKED'
)"
[[ "$delete_a_result_count" == '1' ]] \
  || fail 'DELETE session A lock record is missing or duplicated'
delete_b_result_count="$(
  exact_line_count "$tmp_dir/delete-b.out" 'DELETE_B_DELETED'
)"
[[ "$delete_b_result_count" == '1' ]] \
  || fail 'DELETE session B completion record is missing or duplicated'

control_query >"$tmp_dir/delete-final.out" \
  2>"$tmp_dir/delete-final.err" <<'SQL'
\set QUIET 1
\pset format unaligned
\pset tuples_only on
select case when
  exists (
    select 1 from auth.users
    where id = '00000000-0000-4000-8000-00000000c100'
      and email = 'stm-expand-concurrency-c100@example.test'
      and raw_app_meta_data ->> 'stm_expand_concurrency_owner'
        = :'invocation_token'
  )
  and not exists (
    select 1 from public.tournaments
    where id = '10000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.divisions
    where tournament_id = '10000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.event_days
    where tournament_id = '10000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.courts
    where tournament_id = '10000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.division_courts
    where tournament_id = '10000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.division_days
    where tournament_id = '10000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.teams
    where tournament_id = '10000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.stages
    where tournament_id = '10000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.stage_entries
    where tournament_id = '10000000-0000-4000-8000-00000000c100'
  )
  and not exists (
    select 1 from public.matches
    where tournament_id = '10000000-0000-4000-8000-00000000c100'
  )
then 'DELETE_FINAL_OK' else 'DELETE_FINAL_FAILED' end;
SQL
delete_final_status=$?
(( delete_final_status == 0 )) || fail 'DELETE final state query failed'
delete_final_count="$(
  exact_line_count "$tmp_dir/delete-final.out" 'DELETE_FINAL_OK'
)"
[[ "$delete_final_count" == '1' ]] \
  || fail 'DELETE did not fully cascade the fixture graph'

success_report_pending=1
exit 0
