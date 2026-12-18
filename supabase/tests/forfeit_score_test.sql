begin;
select plan(18);
-- #168 S2b regression -- a forfeit is an ordinary score (the opponent wins pointsToWin:0), SQL side.
-- Everything runs in the runner's rolled-back transaction; no function is patched:
-- A forfeit must work against the CURRENT live functions (M14 + #172's M15 policy change are in this DB).
--   scripts/pgtap-rollback-run.sh <prelude-with-pgtap.sql> supabase/tests/forfeit_score_test.sql
-- Plan: docs/forfeit-shortcut-plan.md. Decision record: docs/advancement-vacant-slot-decision.md.
create function pg_temp.team(p_div integer, p_n integer) returns uuid language sql immutable set search_path = '' as $$
  select pg_catalog.format('20000000-0000-4000-%s-%s', pg_catalog.lpad(p_div::text, 4, '0'), pg_catalog.lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.div_id(p_div integer) returns uuid language sql immutable set search_path = '' as $$
  select pg_catalog.format('30000000-0000-4000-8000-%s', pg_catalog.lpad(p_div::text, 12, '0'))::uuid $$;
create function pg_temp.stage_id(p_div integer, p_order integer) returns uuid language sql immutable set search_path = '' as $$
  select pg_catalog.format('40000000-0000-4000-%s-%s', pg_catalog.lpad(p_div::text, 4, '0'), pg_catalog.lpad(p_order::text, 12, '0'))::uuid $$;

insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000b2001', 's2a-b-owner@example.test');
insert into public.tournaments (id, owner_id, name, public_slug, is_public)
values ('10000000-0000-4000-8000-0000000b2001', '00000000-0000-4000-8000-0000000b2001', 'S2a-B', 's2a-b-probe', false);

create function pg_temp.mk(p_div integer, p_format text, p_config jsonb, p_keys text[])
returns void language plpgsql set search_path = '' as $$
declare k text; n integer := 0;
begin
  insert into public.divisions (id, tournament_id, name, division_order)
  values (pg_temp.div_id(p_div), '10000000-0000-4000-8000-0000000b2001', 'D' || p_div, p_div);
  insert into public.teams (id, tournament_id, division_id, name, team_no)
  select pg_temp.team(p_div, t), '10000000-0000-4000-8000-0000000b2001', pg_temp.div_id(p_div), 'T' || t, t
  from pg_catalog.generate_series(1, 8) as t;
  insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
    (pg_temp.stage_id(p_div, 1), '10000000-0000-4000-8000-0000000b2001', pg_temp.div_id(p_div), 1, 'Groups', 'round_robin',
     pg_catalog.jsonb_build_object('format','round_robin','groupCount',2,'groupMethod','random','sameUnit','separate',
       'pointsToWin',13,'advanceCount',8,'time',pg_catalog.jsonb_build_object('mode','timed','minutes',45,'bufferMinutes',5)));
  insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
    (pg_temp.stage_id(p_div, 2), '10000000-0000-4000-8000-0000000b2001', pg_temp.div_id(p_div), 2, 'Final', p_format::public.stage_format, p_config);
  insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
  select '10000000-0000-4000-8000-0000000b2001', pg_temp.div_id(p_div), pg_temp.stage_id(p_div, 1),
         pg_temp.team(p_div, t), (t - 1) / 4 + 1, ((t - 1) % 4) + 1
  from pg_catalog.generate_series(1, 8) as t;
  foreach k in array p_keys loop
    n := n + 1;
    insert into public.matches (tournament_id, division_id, stage_id, match_key, round_no, court_no, scheduled_at, match_no)
    values ('10000000-0000-4000-8000-0000000b2001', pg_temp.div_id(p_div), pg_temp.stage_id(p_div, 2), k,
      coalesce((pg_catalog.regexp_match(k, '^(?:se|de:wb|de:lb):r([0-9]+):'))[1]::integer, 1),
      1 + n % 4, '2026-08-01T09:00:00+00'::timestamptz + (n * 30) * interval '1 minute', p_div * 100 + n);
  end loop;
end;
$$;
select pg_temp.mk(1, 'single_elim',
  pg_catalog.jsonb_build_object('format','single_elim','placementScope',2,'pointsToWin',13,'advanceCount',null,
    'time',pg_catalog.jsonb_build_object('mode','timed','minutes',45,'bufferMinutes',5),'pairingRule','draw-v1'),
  array['se:r1:m1','se:r1:m2','se:r1:m3','se:r1:m4','se:r2:m1','se:r2:m2','se:r3:m1']);
select pg_temp.mk(2, 'double_elim',
  pg_catalog.jsonb_build_object('format','double_elim','placementScope',2,'pointsToWin',13,'advanceCount',null,
    'grandFinal','reset','time',pg_catalog.jsonb_build_object('mode','timed','minutes',45,'bufferMinutes',5),'pairingRule','draw-v1'),
  array['de:wb:r1:m1','de:wb:r1:m2','de:wb:r1:m3','de:wb:r1:m4','de:wb:r2:m1','de:wb:r2:m2','de:wb:r3:m1',
        'de:lb:r1:m1','de:lb:r1:m2','de:lb:r2:m1','de:lb:r2:m2','de:lb:r3:m1','de:lb:r4:m1','de:gf:1','de:gf:2']);
update public.matches set
  team_a_id = pg_temp.team(1, case match_key when 'se:r1:m1' then 1 when 'se:r1:m2' then 4 when 'se:r1:m3' then 2 else 3 end),
  team_b_id = pg_temp.team(1, case match_key when 'se:r1:m1' then 8 when 'se:r1:m2' then 5 when 'se:r1:m3' then 7 else 6 end)
where stage_id = pg_temp.stage_id(1, 2) and match_key in ('se:r1:m1','se:r1:m2','se:r1:m3','se:r1:m4');
update public.matches set
  team_a_id = pg_temp.team(2, case match_key when 'de:wb:r1:m1' then 1 when 'de:wb:r1:m2' then 4 when 'de:wb:r1:m3' then 2 else 3 end),
  team_b_id = pg_temp.team(2, case match_key when 'de:wb:r1:m1' then 8 when 'de:wb:r1:m2' then 5 when 'de:wb:r1:m3' then 7 else 6 end)
where stage_id = pg_temp.stage_id(2, 2) and match_key in ('de:wb:r1:m1','de:wb:r1:m2','de:wb:r1:m3','de:wb:r1:m4');

update public.tournaments set published_at = pg_catalog.now(), is_public = true
where id = '10000000-0000-4000-8000-0000000b2001';

create function pg_temp.graph_ok(p_div integer) returns boolean language sql stable set search_path = '' as $$
  select (private.atomic_score_graph_v1(pg_temp.stage_id(p_div, 2)) ->> 'ok')::boolean $$;
-- Play one match through the CURRENT resolver: persist the score, ask atomic_score_resolve_v1 where
-- everybody goes, write the propagated team columns back. (The runner's rolled-back txn keeps it local.)
create function pg_temp.play(p_div integer, p_key text, p_a integer, p_b integer) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare r jsonb; x jsonb; mid uuid;
begin
  select m.id into mid from public.matches m where m.stage_id = pg_temp.stage_id(p_div, 2) and m.match_key = p_key;
  update public.matches set score_a = p_a, score_b = p_b, status = 'done' where public.matches.id = mid;
  r := private.atomic_score_resolve_v1(pg_temp.stage_id(p_div, 2), mid, p_a, p_b, null, 'done');
  if not coalesce((r ->> 'ok')::boolean, false) then return r; end if;
  for x in select value from pg_catalog.jsonb_array_elements(r -> 'rows') loop
    update public.matches set team_a_id = (x ->> 'new_a')::uuid, team_b_id = (x ->> 'new_b')::uuid
    where public.matches.id = (x ->> 'match_id')::uuid;
  end loop;
  return r;
end $$;
create function pg_temp.row_teams(p_div integer, p_key text) returns text language sql stable set search_path = '' as $$
  select coalesce('T' || (select t.team_no from public.teams t where t.id = m.team_a_id), '-') || ' v ' ||
         coalesce('T' || (select t.team_no from public.teams t where t.id = m.team_b_id), '-')
  from public.matches m where m.stage_id = pg_temp.stage_id(p_div, 2) and m.match_key = p_key $$;

-- ---- Single elimination: T1 forfeits se:r1:m1 (opponent T8 wins 13:0) --------------------------------
select ok(pg_temp.graph_ok(1), 'Q2/B/SE: with everybody seated (the removed team stays) the graph is valid -- no structure change');
select ok((pg_temp.play(1, 'se:r1:m1', 0, 13) ->> 'ok')::boolean,
  'Q2/B/SE: the forfeit is an ordinary 0:13 done score; the current resolver accepts it (no SQL change)');
select is(pg_temp.row_teams(1, 'se:r2:m1'), 'T8 v -', 'Q2/B/SE: the opponent (T8) is carried into round 2; T1 goes nowhere');
select ok((select court_no is not null and match_no is not null from public.matches
           where stage_id = pg_temp.stage_id(1, 2) and match_key = 'se:r1:m1'),
  'Q2/B/SE: the forfeited match keeps its court / time / match no. -- it stays on the printed schedule as a real match');

-- ---- Double elimination: T1 forfeits in the winners' bracket AND again in the losers' bracket -------
select ok(pg_temp.graph_ok(2), 'Q2/B/DE: everybody seated, graph valid');
select ok((pg_temp.play(2, 'de:wb:r1:m1', 0, 13) ->> 'ok')::boolean, 'Q2/B/DE: forfeit #1 (winners'' R1, 0:13) accepted');
select is(pg_temp.row_teams(2, 'de:lb:r1:m1'), 'T1 v -',
  'Q2/B/DE: the forfeiter DROPS to the losers'' bracket -- it is still a live team and turns up again');
select ok((pg_temp.play(2, 'de:wb:r1:m2', 13, 5) ->> 'ok')::boolean, 'Q2/B/DE: the other feeder of de:lb:r1:m1 is played normally (T4 beats T5)');
select is(pg_temp.row_teams(2, 'de:lb:r1:m1'), 'T1 v T5', 'Q2/B/DE: de:lb:r1:m1 is T1 v T5 -> forfeit #2 is required here');
select ok((pg_temp.play(2, 'de:lb:r1:m1', 0, 13) ->> 'ok')::boolean, 'Q2/B/DE: forfeit #2 (losers'' R1, 0:13) accepted');
select is(
  (select count(*)::integer from public.matches m
   where m.stage_id = pg_temp.stage_id(2, 2)
     and (m.team_a_id = pg_temp.team(2, 1) or m.team_b_id = pg_temp.team(2, 1))),
  2, 'Q2/B/DE: after two forfeits T1 is eliminated -- it appears in exactly 2 rows (wb r1, lb r1)');

-- ---- The same forfeit through the PUBLIC scoring RPC (what the product would call), not a direct update ----
create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config('request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text, true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;
grant execute on all functions in schema pg_temp to authenticated;
create function pg_temp.forfeit_payload(p_div integer, p_key text, p_a integer, p_b integer) returns jsonb
language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object('version', 1, 'target', pg_catalog.jsonb_build_object(
    'expected', pg_catalog.jsonb_build_object('id', m.id, 'tournament_id', m.tournament_id, 'division_id', m.division_id,
      'stage_id', m.stage_id, 'match_key', m.match_key, 'team_a_id', m.team_a_id, 'team_b_id', m.team_b_id,
      'score_a', m.score_a, 'score_b', m.score_b, 'end_scores', m.end_scores, 'status', m.status),
    'next', pg_catalog.jsonb_build_object('score_a', p_a, 'score_b', p_b, 'end_scores', null, 'status', 'done')))
  from public.matches m where m.stage_id = pg_temp.stage_id(p_div, 2) and m.match_key = p_key $$;
do $$ begin perform pg_catalog.set_config('s2a.payload', pg_temp.forfeit_payload(1, 'se:r1:m2', 0, 13)::text, false); end $$;
select pg_temp.begin_request('00000000-0000-4000-8000-0000000b2001');
set local role authenticated;
select is(
  public.correct_match_score_v1('10000000-0000-4000-8000-0000000b2001',
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-0000000b2001'),
    pg_catalog.current_setting('s2a.payload')::jsonb) ->> 'code',
  'applied', 'Q4/B via RPC: correct_match_score_v1 takes a pending -> done 0:13 (T4 forfeits to T5) with no code change');
reset role;
select is((select score_a || ':' || score_b || ' ' || status::text from public.matches
           where stage_id = pg_temp.stage_id(1, 2) and match_key = 'se:r1:m2'),
  '0:13 done', 'Q4/B via RPC: stored as an ordinary done 0:13 -- nothing records that it was a forfeit');
select is(pg_temp.row_teams(1, 'se:r2:m1'), 'T8 v T5', 'Q4/B via RPC: the resolver carried the winner T5 into se:r2:m1 side B');
select is((select count(*)::integer from public.matches
           where stage_id = pg_temp.stage_id(1, 2) and status = 'done' and (score_a = 0 or score_b = 0)),
  2, 'Q4/B: two forfeits so far (T1 direct, T4 via RPC) -- indistinguishable from real 13:0 results by schema alone');

-- ---- Does the "13:0" convention survive every scoring mode? (private.atomic_score_state_valid_v1) -----
select ok(private.atomic_score_state_valid_v1('timed', 13, null, 13, 0, null, 'done'),
  'Q4/B: timed / open mode: 13:0 done is a valid final score');
select ok(private.atomic_score_state_valid_v1('ends', 13, 4, 13, 0, null, 'done'),
  'Q4/B: ends mode: a bare 13:0 with NULL end_scores is valid too (final-score-only, 20260921083047_final_score_only.sql:4)');
select ok(not private.atomic_score_state_valid_v1('ends', 13, 4, 13, 0, '[[6,0],[6,0],[1,0]]'::jsonb, 'done'),
  'Q4/B: ends mode: but a forfeit with INVENTED end-by-end scores [[6,0],[6,0],[1,0]] is rejected (3 < ends_limit 4) -> only the bare final score works');

select * from finish();
rollback;
