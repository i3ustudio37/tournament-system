#!/usr/bin/env bash

set -u -o pipefail

readonly db_container_name='supabase_db_Sports_Tournament_Management'

docker_bin=''
db_container=''
tmp_dir=''
fixture_started='0'
fixture_user_id=''
fixture_tournament_id=''
fixture_division_id=''
fixture_stage_id=''
fixture_team_a_id=''
fixture_team_b_id=''
fixture_team_c_id=''
fixture_team_d_id=''
fixture_court_one_id=''
fixture_court_two_id=''
fixture_event_day_id=''
fixture_match_one_id=''
fixture_match_two_id=''

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

new_uuid() {
  if command -v uuidgen >/dev/null 2>&1; then
    uuidgen | tr '[:upper:]' '[:lower:]'
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import uuid; print(uuid.uuid4())'
  else
    return 1
  fi
}

run_psql() {
  "$docker_bin" exec -i "$db_container" \
    psql -X -v ON_ERROR_STOP=1 --no-password -U postgres -d postgres
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM HUP

  if [[ "$fixture_started" == '1' && -n "$db_container" ]]; then
    run_psql >/dev/null 2>&1 <<SQL || true
delete from public.tournaments
where id = '$fixture_tournament_id'
  and owner_id = '$fixture_user_id'
  and name = 'Swiss CAS concurrency $fixture_user_id'
  and public_slug = '$fixture_tournament_id';
delete from auth.users
where id = '$fixture_user_id'
  and email = '$fixture_user_id@example.test';
SQL
  fi

  [[ -z "$tmp_dir" ]] || rm -rf "$tmp_dir"
  exit "$status"
}
trap cleanup EXIT INT TERM HUP

if command -v docker >/dev/null 2>&1; then
  docker_bin="$(command -v docker)"
else
  docker_bin='/Applications/Docker.app/Contents/Resources/bin/docker'
fi
[[ -x "$docker_bin" ]] || fail 'Docker CLI is unavailable'

db_container="$("$docker_bin" ps --filter "name=^/${db_container_name}$" --format '{{.ID}}')"
[[ "$db_container" =~ ^[0-9a-f]+$ ]] || fail 'local Supabase database container is unavailable'

fixture_user_id="$(new_uuid)" || fail 'uuidgen or python3 is required for an isolated fixture'
fixture_tournament_id="$(new_uuid)" || fail 'could not generate tournament fixture id'
fixture_division_id="$(new_uuid)" || fail 'could not generate division fixture id'
fixture_stage_id="$(new_uuid)" || fail 'could not generate stage fixture id'
fixture_team_a_id="$(new_uuid)" || fail 'could not generate team fixture id'
fixture_team_b_id="$(new_uuid)" || fail 'could not generate team fixture id'
fixture_team_c_id="$(new_uuid)" || fail 'could not generate team fixture id'
fixture_team_d_id="$(new_uuid)" || fail 'could not generate team fixture id'
fixture_court_one_id="$(new_uuid)" || fail 'could not generate court fixture id'
fixture_court_two_id="$(new_uuid)" || fail 'could not generate court fixture id'
fixture_event_day_id="$(new_uuid)" || fail 'could not generate event day fixture id'
fixture_match_one_id="$(new_uuid)" || fail 'could not generate match fixture id'
fixture_match_two_id="$(new_uuid)" || fail 'could not generate match fixture id'

uuid_pattern='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
for fixture_id in \
  "$fixture_user_id" "$fixture_tournament_id" "$fixture_division_id" \
  "$fixture_stage_id" "$fixture_team_a_id" "$fixture_team_b_id" \
  "$fixture_team_c_id" "$fixture_team_d_id" \
  "$fixture_court_one_id" "$fixture_court_two_id" "$fixture_event_day_id" \
  "$fixture_match_one_id" "$fixture_match_two_id"; do
  [[ "$fixture_id" =~ $uuid_pattern ]] || fail 'UUID generator returned an invalid identifier'
done

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/persist-swiss-round.XXXXXX")" \
  || fail 'cannot create temporary directory'

existing_count="$(run_psql <<SQL
\set QUIET 1
\pset tuples_only on
\pset format unaligned
select
  (select pg_catalog.count(*) from auth.users
   where id = '$fixture_user_id' or email = '$fixture_user_id@example.test') +
  (select pg_catalog.count(*) from public.tournaments
   where id = '$fixture_tournament_id' or public_slug = '$fixture_tournament_id') +
  (select pg_catalog.count(*) from public.divisions where id = '$fixture_division_id') +
  (select pg_catalog.count(*) from public.stages where id = '$fixture_stage_id') +
  (select pg_catalog.count(*) from public.teams where id in (
    '$fixture_team_a_id', '$fixture_team_b_id', '$fixture_team_c_id', '$fixture_team_d_id'
  )) +
  (select pg_catalog.count(*) from public.courts where id in (
    '$fixture_court_one_id', '$fixture_court_two_id'
  )) +
  (select pg_catalog.count(*) from public.event_days where id = '$fixture_event_day_id') +
  (select pg_catalog.count(*) from public.matches where id in (
    '$fixture_match_one_id', '$fixture_match_two_id'
  ));
SQL
)"
[[ "$existing_count" == '0' ]] || fail 'a generated fixture identifier already exists'
fixture_started='1'

run_psql >"$tmp_dir/fixture.out" <<SQL || fail 'cannot create Swiss concurrency fixture'
begin;
insert into auth.users (id, email)
values ('$fixture_user_id', '$fixture_user_id@example.test');
insert into public.tournaments (id, owner_id, name, public_slug)
values ('$fixture_tournament_id', '$fixture_user_id', 'Swiss CAS concurrency $fixture_user_id', '$fixture_tournament_id');
insert into public.divisions (id, tournament_id, name, division_order)
values ('$fixture_division_id', '$fixture_tournament_id', 'Open', 1);
insert into public.courts (id, tournament_id, court_no) values
  ('$fixture_court_one_id', '$fixture_tournament_id', 1),
  ('$fixture_court_two_id', '$fixture_tournament_id', 2);
insert into public.event_days (
  id, tournament_id, day_date, day_order, start_minute, end_minute
) values (
  '$fixture_event_day_id', '$fixture_tournament_id', '2026-09-25', 1, 540, 1440
);
insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  ('$fixture_tournament_id', '$fixture_division_id', '$fixture_court_one_id', 1),
  ('$fixture_tournament_id', '$fixture_division_id', '$fixture_court_two_id', 2);
insert into public.division_days (tournament_id, division_id, event_day_id)
values ('$fixture_tournament_id', '$fixture_division_id', '$fixture_event_day_id');
insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('$fixture_team_a_id', '$fixture_tournament_id', '$fixture_division_id', 'A', 1),
  ('$fixture_team_b_id', '$fixture_tournament_id', '$fixture_division_id', 'B', 2),
  ('$fixture_team_c_id', '$fixture_tournament_id', '$fixture_division_id', 'C', 3),
  ('$fixture_team_d_id', '$fixture_tournament_id', '$fixture_division_id', 'D', 4);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
values (
  '$fixture_stage_id', '$fixture_tournament_id', '$fixture_division_id', 1,
  'Swiss', 'swiss',
  '{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'
);
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, score_a, score_b, court_no, scheduled_at, status, match_no
) values
  ('$fixture_match_one_id', '$fixture_tournament_id', '$fixture_division_id', '$fixture_stage_id', 'swiss:r1:m1', 1,
   '$fixture_team_a_id', '$fixture_team_d_id', 13, 5, 1, '2026-09-25T09:00:00+08:00', 'done', 1),
  ('$fixture_match_two_id', '$fixture_tournament_id', '$fixture_division_id', '$fixture_stage_id', 'swiss:r1:m2', 1,
   '$fixture_team_b_id', '$fixture_team_c_id', 13, 8, 2, '2026-09-25T09:00:00+08:00', 'done', 2);
commit;
SQL

# Session A captures the revision and fully prepares its next-round payload
# before Session B changes the stage and commits.
expected_revision="$(run_psql <<SQL
\set QUIET 1
\pset tuples_only on
\pset format unaligned
select schedule_revision from public.tournaments where id = '$fixture_tournament_id';
SQL
)"
[[ "$expected_revision" =~ ^[0-9]+$ ]] || fail 'could not capture Session A revision'

payload="$(cat <<JSON
[{"tournament_id":"$fixture_tournament_id","division_id":"$fixture_division_id","stage_id":"$fixture_stage_id","match_key":"swiss:r2:m1","round_no":2,"group_no":null,"team_a_id":"$fixture_team_a_id","team_b_id":"$fixture_team_b_id","court_no":1,"scheduled_at":"2026-09-25T10:00:00+08:00","exact_time":true,"conditional":false,"match_no":3},{"tournament_id":"$fixture_tournament_id","division_id":"$fixture_division_id","stage_id":"$fixture_stage_id","match_key":"swiss:r2:m2","round_no":2,"group_no":null,"team_a_id":"$fixture_team_c_id","team_b_id":"$fixture_team_d_id","court_no":2,"scheduled_at":"2026-09-25T10:00:00+08:00","exact_time":true,"conditional":false,"match_no":4}]
JSON
)"

run_psql >"$tmp_dir/session-b.out" <<SQL || fail 'Session B could not commit the stage change'
set application_name = 'persist_swiss_round_B';
begin;
update public.stages set name = 'Swiss changed by B' where id = '$fixture_stage_id';
commit;
SQL

changed_revision="$(run_psql <<SQL
\set QUIET 1
\pset tuples_only on
\pset format unaligned
select schedule_revision from public.tournaments where id = '$fixture_tournament_id';
SQL
)"
[[ "$changed_revision" =~ ^[0-9]+$ ]] || fail 'could not read Session B revision'
(( changed_revision > expected_revision )) || fail 'Session B did not advance schedule_revision'

response="$(run_psql <<SQL
\set QUIET 1
\pset tuples_only on
\pset format unaligned
set application_name = 'persist_swiss_round_A';
begin;
do \$do\$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', '$fixture_user_id', true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    '{"sub":"$fixture_user_id","role":"authenticated"}',
    true
  );
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
\$do\$;
set local role authenticated;
select public.persist_swiss_round_v1(
  '$fixture_tournament_id',
  '$fixture_division_id',
  '$fixture_stage_id',
  $expected_revision,
  '$payload'::jsonb
) ->> 'code';
commit;
SQL
)"
[[ "$response" == 'stale_revision' ]] \
  || fail "Session A expected stale_revision, received: $response"

verification="$(run_psql <<SQL
\set QUIET 1
\pset tuples_only on
\pset format unaligned
select case when
  (select schedule_revision = $changed_revision
   from public.tournaments where id = '$fixture_tournament_id')
  and not exists (
    select 1 from public.matches
    where tournament_id = '$fixture_tournament_id'
      and stage_id = '$fixture_stage_id'
      and match_key in ('swiss:r2:m1', 'swiss:r2:m2')
  )
then 'SWISS_CAS_OK' else 'SWISS_CAS_FAILED' end;
SQL
)"
[[ "$verification" == 'SWISS_CAS_OK' ]] \
  || fail 'the stale Session A payload changed rows or the committed revision'

printf 'PASS: Session A stale Swiss round was rejected after Session B committed; no A match was inserted\n'
