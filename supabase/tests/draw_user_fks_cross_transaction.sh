#!/usr/bin/env bash
# Commit only this isolated fixture; deletion probe uses another connection and
# ROLLBACK. Cleanup removes only the two exact fixture users on success/failure.
set -euo pipefail
cd "$(dirname "$0")/../.."
psql_local() {
 docker exec -i supabase_db_Sports_Tournament_Management psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"
}
# Refuse collisions before arming cleanup, preserving any pre-existing data.
psql_local <<'SQL'
do $$ begin
 if exists(select 1 from auth.users where id in ('00000000-0000-4000-8000-00000000e411','00000000-0000-4000-8000-00000000e412'))
 or exists(select 1 from public.tournaments where id in ('10000000-0000-4000-8000-00000000e411','10000000-0000-4000-8000-00000000e412')) then
 raise exception 'M41 fixture collision'; end if;
end $$;
SQL
cleanup() {
 psql_local <<'SQL'
delete from auth.users where id in ('00000000-0000-4000-8000-00000000e411','00000000-0000-4000-8000-00000000e412');
SQL
}
trap cleanup EXIT
{
 echo 'begin;'
 cat supabase/tests/support/draw-user-fks-fixture.sql
 echo 'select pg_temp.draw_and_redraw();'
 echo 'commit;'
} | psql_local
psql_local <<'SQL'
begin;
delete from auth.users where id='00000000-0000-4000-8000-00000000e411';
do $$ declare tab text; n bigint; begin
 foreach tab in array array['tournaments','divisions','stages','matches','stage_draws','stage_draw_audits','operation_log'] loop
 execute format('select count(*) from public.%I where %I=$1',tab,case when tab='tournaments' then 'id' else 'tournament_id' end)
 into n using '10000000-0000-4000-8000-00000000e411'::uuid;
 if n<>0 then raise exception '% has % remaining rows',tab,n; end if;
 end loop;
 if not exists(select 1 from public.tournaments where id='10000000-0000-4000-8000-00000000e412') then raise exception 'other owner changed'; end if;
end $$;
rollback;
SQL
echo 'cross-transaction: PASS (7 cascade checks + other owner preserved)'
