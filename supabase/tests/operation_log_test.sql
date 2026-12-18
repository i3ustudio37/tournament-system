begin;
select no_plan();
create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('f3700000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.tid(t integer) returns uuid language sql immutable as $$ select pg_temp.id(100+t); $$;
create function pg_temp.did(t integer) returns uuid language sql immutable as $$ select pg_temp.id(200+t); $$;
create function pg_temp.mid(t integer,k integer) returns uuid language sql immutable as $$ select pg_temp.id(1000+t*100+k); $$;
create function pg_temp.team(t integer,k integer,s integer) returns uuid language sql immutable as $$ select pg_temp.id(10000+t*1000+k*10+s); $$;
create function pg_temp.request(u integer default 1) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',coalesce(pg_temp.id(u)::text,''),true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.id(u),'role','authenticated')::text,true);
  perform set_config('private.schedule_revision_markers','',true);
end;
$$;
create function pg_temp.payload(t integer,k integer,c integer) returns jsonb language sql immutable as $$
  select jsonb_build_array(jsonb_build_object('match_id',pg_temp.mid(t,k),'court_no',c));
$$;
create function pg_temp.rev(t integer) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id=pg_temp.tid(t);
$$;
insert into auth.users(id,email) values (pg_temp.id(1),'s12-owner-a@example.test'),(pg_temp.id(2),'s12-owner-b@example.test');
insert into public.tournaments(id,owner_id,name,public_slug)
select pg_temp.tid(t),pg_temp.id(case when t=2 then 2 else 1 end),'Calls '||t,'s12-log-'||t from generate_series(1,1)t;
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.did(t),pg_temp.tid(t),'Open',1 from generate_series(1,1)t;
insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute,breaks)
select pg_temp.id(400+t),pg_temp.tid(t),(now() at time zone 'Asia/Taipei')::date+30,1,480,1320,'[]' from generate_series(1,1)t;
insert into public.division_days(tournament_id,division_id,event_day_id)
select pg_temp.tid(t),pg_temp.did(t),pg_temp.id(400+t) from generate_series(1,1)t;
insert into public.courts(id,tournament_id,court_no,name)
select pg_temp.id(600+t*10+c),pg_temp.tid(t),c,c||' 號場' from generate_series(1,1)t cross join generate_series(1,8)c;
insert into public.division_courts(tournament_id,division_id,court_id,court_no)
select pg_temp.tid(t),pg_temp.did(t),pg_temp.id(600+t*10+c),c from generate_series(1,1)t cross join generate_series(1,6)c;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.id(300+t),pg_temp.tid(t),pg_temp.did(t),1,'Round robin','round_robin',
 '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'
from generate_series(1,1)t;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.team(t,k,s),pg_temp.tid(t),pg_temp.did(t),'Team '||k||'-'||s,k*10+s
from generate_series(1,1)t cross join generate_series(1,6)k cross join generate_series(1,2)s;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.tid(t),pg_temp.did(t),pg_temp.id(300+t),pg_temp.team(t,k,s),1,k*10+s
from generate_series(1,1)t cross join generate_series(1,6)k cross join generate_series(1,2)s;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,court_no,scheduled_at,exact_time,status)
select pg_temp.mid(t,k),pg_temp.tid(t),pg_temp.did(t),pg_temp.id(300+t),'rr:g1:r1:m'||k,1,1,pg_temp.team(t,k,1),pg_temp.team(t,k,2),k,
 (((now() at time zone 'Asia/Taipei')::date+30)::timestamp+interval '10 hours') at time zone 'Asia/Taipei',true,'pending'
from generate_series(1,1)t cross join generate_series(1,6)k;
-- New successor stages are fixture preparation, with all pending collectors flushed.
set constraints all deferred;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.id(310+n),pg_temp.tid(1),pg_temp.did(1),n+1,'Final '||n,'single_elim',
 '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'
from generate_series(1,2)n;
set constraints all immediate;
set local session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id in (select pg_temp.tid(t) from generate_series(1,1)t);
set local session_replication_role=origin;


create function pg_temp.expected(k integer) returns jsonb language sql stable as $$
 select jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status,'actual_started_at',actual_started_at)
 from public.matches where id=pg_temp.mid(1,k);
$$;
create function pg_temp.score(k integer,a integer,b integer) returns jsonb language sql stable as $$
 select jsonb_build_object('version',1,'target',jsonb_build_object('expected',pg_temp.expected(k),'next',jsonb_build_object('score_a',a,'score_b',b,'end_scores',null,'status','done')));
$$;
create function pg_temp.actions() returns text[] language sql stable as $$
 select coalesce(array_agg(action order by id),'{}') from public.operation_log where tournament_id=pg_temp.tid(1);
$$;
select pg_temp.request();
set constraints all deferred;
select is(public.call_matches_v1(pg_temp.tid(1),pg_temp.rev(1),pg_temp.payload(1,1,4)||pg_temp.payload(1,2,5))->>'code','applied','call real RPC batch');
set constraints all immediate;
select is(pg_temp.actions(),array['call','call'],'batch call relocation produces only calls');
select ok(bool_and(actor=pg_temp.id(1) and court_no in (4,5)),'call actor and courts') from public.operation_log where tournament_id=pg_temp.tid(1);
select pg_temp.request();
set constraints all deferred;
select is(public.move_match_call_v1(pg_temp.tid(1),pg_temp.rev(1),pg_temp.mid(1,1),6)->>'code','applied','move real RPC');
set constraints all immediate;
select is(pg_temp.actions(),array['call','call','move_court'],'call then move same transaction consumes marker');
select is((select detail from public.operation_log where action='move_court' and tournament_id=pg_temp.tid(1)),jsonb_build_object('from_court',4,'to_court',6),'move detail');
select pg_temp.request();
set constraints all deferred;
select is(public.cancel_match_call_v1(pg_temp.tid(1),pg_temp.rev(1),pg_temp.mid(1,2))->>'code','applied','cancel real RPC');
set constraints all immediate;
select is((select count(*) from public.operation_log where action='cancel_call' and tournament_id=pg_temp.tid(1)),1::bigint,'cancel once');
select pg_temp.request();
set constraints all deferred;
select is(public.set_match_start_v2(pg_temp.tid(1),jsonb_build_object('version',1,'action','start','expected',pg_temp.expected(1)))->>'code','applied','start real RPC');
set constraints all immediate;
select is((select count(*) from public.operation_log where action='cancel_call' and tournament_id=pg_temp.tid(1)),1::bigint,'start cascade does not cancel');
select pg_temp.request();
set constraints all deferred;
select is(public.set_match_start_v2(pg_temp.tid(1),jsonb_build_object('version',1,'action','undo','expected',pg_temp.expected(1)))->>'code','applied','undo real RPC');
set constraints all immediate;
select is((select count(*) from public.operation_log where action='undo_start' and tournament_id=pg_temp.tid(1)),1::bigint,'undo once');
select pg_temp.request();
set constraints all deferred;
select is(public.correct_match_score_v2(pg_temp.tid(1),pg_temp.score(1,13,9))->>'code','applied','score real RPC');
set constraints all immediate;
select is((select count(*) from public.operation_log where action='score' and tournament_id=pg_temp.tid(1)),1::bigint,'score once');
select pg_temp.request();
set constraints all deferred;
select is(public.correct_match_score_v2(pg_temp.tid(1),pg_temp.score(1,13,8))->>'code','applied','correct real RPC');
set constraints all immediate;
select is((select count(*) from public.operation_log where action='correct' and tournament_id=pg_temp.tid(1)),1::bigint,'correct once');
select pg_temp.request();
set constraints all deferred;
select is(public.forfeit_match_v1(pg_temp.tid(1),pg_temp.score(2,0,13),'a')->>'code','applied','forfeit real wrapper');
set constraints all immediate;
select is((select count(*) from public.operation_log where action='forfeit' and tournament_id=pg_temp.tid(1)),1::bigint,'forfeit once');
select pg_temp.request();
set constraints all deferred;
select is(public.correct_match_score_v2(pg_temp.tid(1),pg_temp.score(3,0,13))->>'code','applied','legacy forfeit real v2');
set constraints all immediate;
select is((select count(*) from public.operation_log where action='score' and tournament_id=pg_temp.tid(1)),2::bigint,'legacy is score');
select is(public.forfeit_match_v1(pg_temp.tid(1),pg_temp.score(4,13,0),'a')->>'code','invalid_payload','side mismatch rejected');
select pg_temp.request();
set constraints all deferred;
select is(public.set_court_disabled_v1(pg_temp.tid(1),pg_temp.rev(1),8,true)->>'code','ok','disable real RPC');
set constraints all immediate;
select pg_temp.request();
set constraints all deferred;
select is(public.set_court_disabled_v1(pg_temp.tid(1),pg_temp.rev(1),8,false)->>'code','ok','enable real RPC');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where action like 'court_%' and tournament_id=pg_temp.tid(1)),array['court_disable','court_enable'],'court actions once each');
select pg_temp.request();
set constraints all deferred;
select ok((public.post_announcement_v1(pg_temp.tid(1),'午餐在 B 棟一樓領取，請各隊派一人。',gen_random_uuid())->>'ok')::boolean,'announcement real RPC');
set constraints all immediate;
select pg_temp.request();
set constraints all deferred;
select ok((public.delete_announcement_v1(pg_temp.tid(1),(select id from public.announcements where tournament_id=pg_temp.tid(1) limit 1))->>'ok')::boolean,'delete announcement real RPC');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where action like 'announce%' and tournament_id=pg_temp.tid(1)),array['announce','announce_delete'],'announcement actions once each');


create function pg_temp.entries(k integer default 1) returns jsonb language sql stable as $$
 select jsonb_agg(jsonb_build_object('team_id',pg_temp.team(1,k,s),'group_no',null,'seed_in_stage',s)) from generate_series(1,2)s;
$$;
select pg_temp.request();
set constraints all deferred;
select ok((public.apply_advancement_v1(pg_temp.tid(1),pg_temp.id(311),pg_temp.rev(1),pg_temp.entries(),'[]',null)->>'ok')::boolean,'null snapshot apply RPC succeeds');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where stage_id=pg_temp.id(311)),array['advance'],'null snapshot produces exactly one advance');
select ok(actor=pg_temp.id(1) and detail->>'team_count'='2' and detail->>'stage_name'='Final 1','advance actor target and count') from public.operation_log where stage_id=pg_temp.id(311);
select pg_temp.request();
set constraints all deferred;
select ok((public.apply_advancement_v1(pg_temp.tid(1),pg_temp.id(311),pg_temp.rev(1),pg_temp.entries(2),'[]',null)->>'ok')::boolean,'changed roster reapply RPC succeeds');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where stage_id=pg_temp.id(311)),array['advance','advance'],'delete then insert is advance only');
select pg_temp.request();
set constraints all deferred;
select ok((public.apply_advancement_v1(pg_temp.tid(1),pg_temp.id(312),pg_temp.rev(1),pg_temp.entries(2),'[]',null)->>'ok')::boolean,'prepare downstream apply');
set constraints all immediate;
select pg_temp.request();
set constraints all deferred;
select ok((public.set_match_start_v2(pg_temp.tid(1),jsonb_build_object('version',1,'action','start','expected',pg_temp.expected(4)))->>'ok')::boolean,'start before withdrawal');
set constraints all immediate;
select pg_temp.request();
set constraints all deferred;
select ok((public.withdraw_advancement_v1(pg_temp.tid(1),pg_temp.id(311),pg_temp.rev(1))->>'ok')::boolean,'withdraw without current draw RPC succeeds');
set constraints all immediate;
select is((select count(*) from public.operation_log where action='withdraw_advance' and tournament_id=pg_temp.tid(1)),1::bigint,'start marker does not suppress withdrawal; two stages produce one log');
select is((select stage_id from public.operation_log where action='withdraw_advance' and tournament_id=pg_temp.tid(1)),pg_temp.id(311),'withdraw chooses minimum stage_order');
select pg_temp.request();
set constraints all deferred;
select ok((public.apply_advancement_v1(pg_temp.tid(1),pg_temp.id(311),pg_temp.rev(1),pg_temp.entries(),'[]',null)->>'ok')::boolean,'apply after withdrawal');
set constraints all immediate;

set constraints all deferred;
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
create function pg_temp.adv_team_id(p_number integer)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select ('60000000-0000-4000-8000-' || pg_catalog.lpad(pg_catalog.to_hex(p_number), 12, '0'))::uuid
$$;

create function pg_temp.advancement_snapshot(
  p_offset integer,
  p_with_fill boolean,
  p_swap_seed_one boolean
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  with qualified(group_no, rank_no, team_id) as (
    values
      (1, 1, pg_temp.adv_team_id(p_offset + 1)),
      (1, 2, pg_temp.adv_team_id(p_offset + 2)),
      (2, 1, pg_temp.adv_team_id(p_offset + 4)),
      (2, 2, pg_temp.adv_team_id(p_offset + 5)),
      (3, 1, pg_temp.adv_team_id(p_offset + 7)),
      (3, 2, pg_temp.adv_team_id(p_offset + 8))
  ),
  fillers(group_no, rank_no, team_id, fill_order) as (
    select 1, 3, pg_temp.adv_team_id(p_offset + 3), 1 where p_with_fill
    union all
    select 2, 3, pg_temp.adv_team_id(p_offset + 6), 2 where p_with_fill
  ),
  candidates(group_no, rank_no, team_id, source, fill_order) as (
    select q.group_no, q.rank_no, q.team_id, 'qualified'::text, null::integer
    from qualified as q
    union all
    select f.group_no, f.rank_no, f.team_id, 'fill'::text, f.fill_order
    from fillers as f
  ),
  seeds(seed_no, team_id) as (
    select 1, pg_temp.adv_team_id(p_offset + case when p_swap_seed_one then 7 else 1 end)
    union all select 2, pg_temp.adv_team_id(p_offset + 4)
    union all select 3, pg_temp.adv_team_id(p_offset + case when p_swap_seed_one then 1 else 7 end)
    union all select 4, pg_temp.adv_team_id(p_offset + 2)
    union all select 5, pg_temp.adv_team_id(p_offset + 5)
    union all select 6, pg_temp.adv_team_id(p_offset + 8)
    union all select 7, pg_temp.adv_team_id(p_offset + 3) where p_with_fill
    union all select 8, pg_temp.adv_team_id(p_offset + 6) where p_with_fill
  )
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'kind', 'advancement',
    'method', case when p_with_fill then 'fill-best-next' else 'draw-v1' end,
    'pairingRule', 'draw-v1',
    'byeRule', case when p_with_fill then 'fill-best-next' else 'draw' end,
    'sourceGroupCount', 3,
    'inputTeamIds', (
      select pg_catalog.jsonb_agg(candidate.team_id order by candidate.team_id)
      from candidates as candidate
    ),
    'qualified', (
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'teamId', q.team_id, 'group', q.group_no, 'rank', q.rank_no
      ) order by q.group_no, q.rank_no)
      from qualified as q
    ),
    'fillers', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'teamId', f.team_id, 'group', f.group_no, 'rank', f.rank_no, 'order', f.fill_order
      ) order by f.fill_order)
      from fillers as f
    ), '[]'::jsonb),
    'seeds', (
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'seed', seed.seed_no,
        'teamId', seed.team_id,
        'group', candidate.group_no,
        'rank', candidate.rank_no,
        'source', candidate.source
      ) order by seed.seed_no)
      from seeds as seed
      join candidates as candidate on candidate.team_id = seed.team_id
    ),
    'byeTeamIds', case when p_with_fill then '[]'::jsonb else pg_catalog.jsonb_build_array(
      (select seed.team_id from seeds as seed where seed.seed_no = 1),
      (select seed.team_id from seeds as seed where seed.seed_no = 2)
    ) end,
    'firstRound', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'matchKey', 'se:r1:m1',
        'teamAId', (select seed.team_id from seeds as seed where seed.seed_no = 1),
        'teamBId', case when p_with_fill
          then (select seed.team_id from seeds as seed where seed.seed_no = 8)
          else null end
      ),
      pg_catalog.jsonb_build_object(
        'matchKey', 'se:r1:m2',
        'teamAId', (select seed.team_id from seeds as seed where seed.seed_no = 4),
        'teamBId', (select seed.team_id from seeds as seed where seed.seed_no = 5)
      ),
      pg_catalog.jsonb_build_object(
        'matchKey', 'se:r1:m3',
        'teamAId', (select seed.team_id from seeds as seed where seed.seed_no = 2),
        'teamBId', case when p_with_fill
          then (select seed.team_id from seeds as seed where seed.seed_no = 7)
          else null end
      ),
      pg_catalog.jsonb_build_object(
        'matchKey', 'se:r1:m4',
        'teamAId', (select seed.team_id from seeds as seed where seed.seed_no = 3),
        'teamBId', (select seed.team_id from seeds as seed where seed.seed_no = 6)
      )
    )
  )
$$;

create function pg_temp.advancement_entries(p_snapshot jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', seed.value -> 'teamId',
    'group_no', null,
    'seed_in_stage', (seed.value ->> 'seed')::integer
  ) order by (seed.value ->> 'seed')::integer), '[]'::jsonb)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'seeds') as seed(value)
$$;

create function pg_temp.advancement_fills(
  p_tournament_id uuid,
  p_stage_id uuid,
  p_snapshot jsonb
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'match_id', match.id,
    'team_a_id', first_round.value -> 'teamAId',
    'team_b_id', first_round.value -> 'teamBId'
  ) order by match.match_key), '[]'::jsonb)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'firstRound') as first_round(value)
  join public.matches as match
    on match.tournament_id = p_tournament_id
   and match.stage_id = p_stage_id
   and match.match_key = first_round.value ->> 'matchKey'
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 's12c-owner@example.test'),
  ('00000000-0000-4000-8000-000000000002', 's12c-intruder@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'Advancement draw', 's12c-advancement-draw'),
  ('10000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'Advancement fill', 's12c-advancement-fill');
insert into public.divisions (id, tournament_id, name, division_order) values
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'Main', 1),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 'Main', 1);
-- Teams first: fill-best-next validates the source group size from the roster.
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.adv_team_id(team_no),
       case when team_no < 10 then '10000000-0000-4000-8000-000000000001'::uuid
            else '10000000-0000-4000-8000-000000000002'::uuid end,
       case when team_no < 10 then '20000000-0000-4000-8000-000000000001'::uuid
            else '20000000-0000-4000-8000-000000000002'::uuid end,
       'Team ' || team_no::text, team_no
from pg_catalog.generate_series(1, 19) as team_no
where team_no not in (10);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 1, 'Groups', 'round_robin',
    '{"format":"round_robin","groupCount":3,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":6,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 2, 'Final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"draw-v1","byeRule":"draw"}'),
  ('50000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 1, 'Groups', 'round_robin',
    '{"format":"round_robin","groupCount":3,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":6,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 2, 'Final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"draw-v1","byeRule":"fill-best-next"}');


insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select case when team_no < 10 then '10000000-0000-4000-8000-000000000001'::uuid
            else '10000000-0000-4000-8000-000000000002'::uuid end,
       case when team_no < 10 then '20000000-0000-4000-8000-000000000001'::uuid
            else '20000000-0000-4000-8000-000000000002'::uuid end,
       case when team_no < 10 then '50000000-0000-4000-8000-000000000001'::uuid
            else '50000000-0000-4000-8000-000000000003'::uuid end,
       pg_temp.adv_team_id(team_no),
       (((case when team_no < 10 then team_no else team_no - 10 end) - 1) / 3) + 1,
       case when team_no < 10 then team_no else team_no - 10 end
from pg_catalog.generate_series(1, 19) as team_no
where team_no not in (10);


insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,match_no)
select '10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000002','se:r1:m'||n,1,n from generate_series(1,4)n;
set constraints all immediate;
set local session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id='10000000-0000-4000-8000-000000000001';
set local session_replication_role=origin;
create function pg_temp.draw_request() returns void language plpgsql as $$
begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 perform set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
 perform set_config('private.schedule_revision_markers','',true);
end; $$;
create function pg_temp.draw_apply(sw boolean, redraw boolean default false) returns jsonb language plpgsql as $$
declare snap jsonb:=pg_temp.advancement_snapshot(0,false,sw); rev bigint;
begin
 select schedule_revision into rev from public.tournaments where id='10000000-0000-4000-8000-000000000001';
 if redraw then return public.redraw_advancement_v1('10000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000002',rev,'重新抽籤',pg_temp.advancement_entries(snap),pg_temp.advancement_fills('10000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000002',snap),snap); end if;
 return public.apply_advancement_v1('10000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000002',rev,pg_temp.advancement_entries(snap),pg_temp.advancement_fills('10000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000002',snap),snap);
end; $$;
select pg_temp.draw_request();
set constraints all deferred;
select ok((pg_temp.draw_apply(false)->>'ok')::boolean,'snapshot advancement real RPC');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where tournament_id='10000000-0000-4000-8000-000000000001'),array['advance'],'snapshot apply one advance');
select pg_temp.draw_request();
set constraints all deferred;
select ok((pg_temp.draw_apply(true)->>'ok')::boolean,'snapshot changed roster real RPC');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where tournament_id='10000000-0000-4000-8000-000000000001'),array['advance','advance'],'snapshot reapply no false withdrawal');
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
set local session_replication_role=replica;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('50000000-0000-4000-8000-000000000099','10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',3,'Downstream','single_elim','{"format":"single_elim","pointsToWin":13,"placementScope":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage) values('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000099',pg_temp.adv_team_id(1),1);
set local session_replication_role=origin;
select pg_temp.draw_request();
set constraints all deferred;
select ok((pg_temp.draw_apply(false,true)->>'ok')::boolean,'redraw advancement real RPC');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where tournament_id='10000000-0000-4000-8000-000000000001'),array['advance','advance','redraw'],'redraw single action');
select is((select count(*) from public.stage_entries where stage_id='50000000-0000-4000-8000-000000000099'),1::bigint,'redraw leaves unrelated downstream entries without extra log');
select ok(detail->>'reason'='重新抽籤' and actor='00000000-0000-4000-8000-000000000001'::uuid and stage_id='50000000-0000-4000-8000-000000000002'::uuid,'redraw reason actor target') from public.operation_log where action='redraw';
select pg_temp.draw_request();
set constraints all deferred;
select ok((public.withdraw_advancement_v1('10000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000002',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-000000000001'))->>'ok')::boolean,'withdraw current draw real RPC');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where tournament_id='10000000-0000-4000-8000-000000000001'),array['advance','advance','redraw','withdraw_advance'],'current draw withdrawal one log');
select pg_temp.request();
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
set constraints all deferred;
create function pg_temp.rb_id(n integer) returns uuid language sql immutable as $$
 select ('f3600000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.rb_request(n integer default 1) returns void language plpgsql as $$
begin
 perform set_config('request.jwt.claim.sub',pg_temp.rb_id(n)::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.rb_id(n),'role','authenticated')::text,true);
 perform set_config('private.schedule_revision_markers','',true);
end; $$;
create function pg_temp.rb_payload(k text default 'se:r1:m1',a integer default 1,b integer default 13) returns jsonb language sql stable as $$
 select jsonb_build_object('version',1,'preview',true,'target',jsonb_build_object(
 'expected',jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,
 'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,
 'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status,'actual_started_at',actual_started_at),
 'next',jsonb_build_object('score_a',a,'score_b',b,'end_scores',null,'status','done')))
 from public.matches where tournament_id=pg_temp.rb_id(10) and match_key=k;
$$;
create function pg_temp.rb_run(p jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.rb_request(); return public.rollback_correct_match_score_v1(pg_temp.rb_id(10),p); end; $$;
insert into auth.users(id,email) values(pg_temp.rb_id(1),'m36-owner@example.test'),(pg_temp.rb_id(2),'m36-other@example.test');
insert into public.tournaments(id,owner_id,name,public_slug) values(pg_temp.rb_id(10),pg_temp.rb_id(1),'Rollback','m36-rollback');
insert into public.courts(tournament_id,court_no) select pg_temp.rb_id(10),n from generate_series(1,4)n;
insert into public.divisions(id,tournament_id,name,division_order) values(pg_temp.rb_id(20),pg_temp.rb_id(10),'Open',1);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
 values(pg_temp.rb_id(30),pg_temp.rb_id(10),pg_temp.rb_id(20),1,'Final','single_elim',
 '{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.teams(id,tournament_id,division_id,name,team_no)
 select pg_temp.rb_id(100+n),pg_temp.rb_id(10),pg_temp.rb_id(20),'Team '||n,n from generate_series(1,8)n;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage)
 select pg_temp.rb_id(10),pg_temp.rb_id(20),pg_temp.rb_id(30),pg_temp.rb_id(100+n),n from generate_series(1,8)n;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,
 score_a,score_b,status,court_no,scheduled_at)
 select pg_temp.rb_id(200+n),pg_temp.rb_id(10),pg_temp.rb_id(20),pg_temp.rb_id(30),'se:r1:m'||n,1,n,
 pg_temp.rb_id(99+n*2),pg_temp.rb_id(100+n*2),13,1,'done',n,'2026-11-11 09:00+08' from generate_series(1,4)n;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,
 score_a,score_b,status,court_no,scheduled_at) values
 (pg_temp.rb_id(205),pg_temp.rb_id(10),pg_temp.rb_id(20),pg_temp.rb_id(30),'se:r2:m1',2,5,pg_temp.rb_id(101),pg_temp.rb_id(103),13,2,'done',1,'2026-11-11 10:00+08'),
 (pg_temp.rb_id(206),pg_temp.rb_id(10),pg_temp.rb_id(20),pg_temp.rb_id(30),'se:r2:m2',2,6,pg_temp.rb_id(105),pg_temp.rb_id(107),null,null,'pending',2,'2026-11-11 10:00+08'),
 (pg_temp.rb_id(207),pg_temp.rb_id(10),pg_temp.rb_id(20),pg_temp.rb_id(30),'se:r3:m1',3,7,pg_temp.rb_id(101),null,null,null,'pending',1,'2026-11-11 11:00+08');
set local session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id=pg_temp.rb_id(10);
set local session_replication_role=origin;
create temporary table before_state as select
 (select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id=pg_temp.rb_id(10)) matches,
 (select schedule_revision from public.tournaments where id=pg_temp.rb_id(10)) revision;
create temporary table preview as select pg_temp.rb_run(pg_temp.rb_payload()) p;
select is((select p->>'code' from preview),'preview','(d) main eight-team preview succeeds');
select is((select jsonb_array_length(p->'voids') from preview),1,'(d) only R2 first match voided');
select is((select p#>>'{voids,0,match_id}' from preview),pg_temp.rb_id(205)::text,'(d) preview selects R2 first match');
select is((select p#>'{moved,0,changed}' from preview),'["a"]'::jsonb,'(d) final only changes a; unchanged null b allowed');
select ok((select not (p#>'{moved,0}' ? 'next_a') from preview),'moved rows omit next slots');
select is((select schedule_revision from public.tournaments where id=pg_temp.rb_id(10)),(select revision from before_state),'preview leaves revision unchanged');
select is((select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id=pg_temp.rb_id(10)),(select matches from before_state),'preview leaves all matches unchanged');
select is((select count(*) from public.match_score_voids),0::bigint,'preview leaves no audit');
select is(pg_temp.rb_run(pg_temp.rb_payload()||jsonb_build_object('preview',false,'confirm','[]'::jsonb,'expected_revision',(select p->'revision' from preview)))->>'code','stale_cascade','missing confirmation stale');
select is(pg_temp.rb_run(pg_temp.rb_payload()||jsonb_build_object('preview',false,'confirm',jsonb_build_array(pg_temp.rb_id(205),pg_temp.rb_id(206)),'expected_revision',(select p->'revision' from preview)))->>'code','stale_cascade','extra confirmation stale');
select is(pg_temp.rb_run(pg_temp.rb_payload()||jsonb_build_object('preview',false,'confirm',jsonb_build_array(pg_temp.rb_id(206)),'expected_revision',(select p->'revision' from preview)))->>'code','stale_cascade','different confirmation stale');
select is(pg_temp.rb_run(pg_temp.rb_payload()||jsonb_build_object('preview',false,'confirm',jsonb_build_array(pg_temp.rb_id(205)),'expected_revision',0))->>'code','stale_cascade','old revision same void set stale');
select is((select count(*) from public.match_score_voids),0::bigint,'all stale paths leave no audit');
set constraints all deferred;
-- Exact main scenario apply.

create temporary table applied as select pg_temp.rb_run(pg_temp.rb_payload()||jsonb_build_object('preview',false,
 'confirm',jsonb_build_array(pg_temp.rb_id(205)),'expected_revision',(select p->'revision' from preview))) p;

set constraints all immediate;
select is((select p->>'code' from applied),'applied','rollback real RPC succeeds');
select is((select array_agg(action order by id) from public.operation_log where tournament_id=pg_temp.rb_id(10)),array['correct','void'],'rollback exactly correct and void; no undo cancel or move');
select ok(actor=pg_temp.rb_id(1) and match_id=pg_temp.rb_id(205) and detail->>'score_a'='13','void actor target score snapshot') from public.operation_log where tournament_id=pg_temp.rb_id(10) and action='void';
select pg_temp.rb_request();
set constraints all deferred;
select is(public.set_match_start_v2(pg_temp.rb_id(10),jsonb_build_object('version',1,'action','start','expected',(select jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status,'actual_started_at',actual_started_at) from public.matches where id=pg_temp.rb_id(205))))->>'code','applied','start after void RPC');
set constraints all immediate;
select pg_temp.rb_request();
set constraints all deferred;
select is(public.set_match_start_v2(pg_temp.rb_id(10),jsonb_build_object('version',1,'action','undo','expected',(select jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status,'actual_started_at',actual_started_at) from public.matches where id=pg_temp.rb_id(205))))->>'code','applied','undo after void RPC');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where tournament_id=pg_temp.rb_id(10)),array['correct','void','start','undo_start'],'void marker consumed for later start undo');
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
set constraints all deferred;
create function pg_temp.valid_swiss_rows(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid,
  p_round integer
)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'tournament_id', p_tournament_id,
      'division_id', p_division_id,
      'stage_id', p_stage_id,
      'match_key', 'swiss:r' || p_round::text || ':m1',
      'round_no', p_round,
      'group_no', null,
      'team_a_id', '60000000-0000-4000-8000-00000000d001',
      'team_b_id', '60000000-0000-4000-8000-00000000d002',
      'court_no', 1,
      'scheduled_at', '2026-09-25T10:00:00+08:00',
      'exact_time', true,
      'conditional', false,
      'match_no', 3
    ),
    pg_catalog.jsonb_build_object(
      'tournament_id', p_tournament_id,
      'division_id', p_division_id,
      'stage_id', p_stage_id,
      'match_key', 'swiss:r' || p_round::text || ':m2',
      'round_no', p_round,
      'group_no', null,
      'team_a_id', '60000000-0000-4000-8000-00000000d003',
      'team_b_id', '60000000-0000-4000-8000-00000000d004',
      'court_no', 2,
      'scheduled_at', '2026-09-25T10:00:00+08:00',
      'exact_time', true,
      'conditional', false,
      'match_no', 4
    )
  );
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000d001', 'swiss-owner@example.test'),
  ('00000000-0000-4000-8000-00000000d002', 'swiss-intruder@example.test');

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-00000000d001', '00000000-0000-4000-8000-00000000d001', 'Swiss CAS', 'swiss-cas'),
  ('10000000-0000-4000-8000-00000000d002', '00000000-0000-4000-8000-00000000d001', 'Swiss other tournament', 'swiss-other');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('20000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', 'Target', 1),
  ('20000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-00000000d001', 'Sibling', 2),
  ('20000000-0000-4000-8000-00000000d003', '10000000-0000-4000-8000-00000000d002', 'Foreign', 1);

insert into public.courts (id, tournament_id, court_no) values
  ('80000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', 1),
  ('80000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-00000000d001', 2);

insert into public.event_days (
  id, tournament_id, day_date, day_order, start_minute, end_minute
) values (
  '90000000-0000-4000-8000-00000000d001',
  '10000000-0000-4000-8000-00000000d001',
  '2026-09-25', 1, 540, 630
);

insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  ('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '80000000-0000-4000-8000-00000000d001', 1),
  ('10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '80000000-0000-4000-8000-00000000d002', 2);

insert into public.division_days (tournament_id, division_id, event_day_id)
values (
  '10000000-0000-4000-8000-00000000d001',
  '20000000-0000-4000-8000-00000000d001',
  '90000000-0000-4000-8000-00000000d001'
);

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 1, 'Swiss target', 'swiss', '{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 2, 'Round robin', 'round_robin', '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000d003', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d002', 1, 'Sibling Swiss', 'swiss', '{"format":"swiss","roundCount":3}'),
  ('50000000-0000-4000-8000-00000000d004', '10000000-0000-4000-8000-00000000d002', '20000000-0000-4000-8000-00000000d003', 1, 'Foreign Swiss', 'swiss', '{"format":"swiss","roundCount":3}');

insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('60000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'A', 1),
  ('60000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'B', 2),
  ('60000000-0000-4000-8000-00000000d003', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'C', 3),
  ('60000000-0000-4000-8000-00000000d004', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', 'D', 4);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, score_a, score_b, court_no, scheduled_at, status, match_no
) values
  ('70000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 'swiss:r1:m1', 1,
   '60000000-0000-4000-8000-00000000d001', '60000000-0000-4000-8000-00000000d004', 13, 5, 1, '2026-09-25T09:00:00+08:00', 'done', 1),
  ('70000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-00000000d001', '20000000-0000-4000-8000-00000000d001', '50000000-0000-4000-8000-00000000d001', 'swiss:r1:m2', 1,
   '60000000-0000-4000-8000-00000000d002', '60000000-0000-4000-8000-00000000d003', 13, 8, 2, '2026-09-25T09:00:00+08:00', 'done', 2);


set constraints all immediate;
set local session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id='10000000-0000-4000-8000-00000000d001';
set local session_replication_role=origin;
create function pg_temp.sw_request() returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-00000000d001',true);
 perform set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-00000000d001","role":"authenticated"}',true);
 perform set_config('private.schedule_revision_markers','',true);
end; $$;
select pg_temp.sw_request();
set constraints all deferred;
select ok((public.persist_swiss_round_v1('10000000-0000-4000-8000-00000000d001','20000000-0000-4000-8000-00000000d001','50000000-0000-4000-8000-00000000d001',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000d001'),pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001','20000000-0000-4000-8000-00000000d001','50000000-0000-4000-8000-00000000d001',2))->>'ok')::boolean,'Swiss legacy insert real RPC succeeds');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where tournament_id='10000000-0000-4000-8000-00000000d001'),array['swiss_draw'],'Swiss one round one log');
select ok(detail->>'match_count'='2' and detail->>'round_no'='2' and actor='00000000-0000-4000-8000-00000000d001'::uuid,'Swiss match count round actor') from public.operation_log where action='swiss_draw';
select pg_temp.request();

-- Reserved Swiss path and deferred failure injection, prepared without emitting history.
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
set local session_replication_role=replica;
update public.matches set status='done',score_a=13,score_b=8 where stage_id='50000000-0000-4000-8000-00000000d001' and round_no=2;
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,match_no,court_no,scheduled_at,exact_time,conditional)
select '10000000-0000-4000-8000-00000000d001','20000000-0000-4000-8000-00000000d001','50000000-0000-4000-8000-00000000d001','swiss:r3:m'||n,3,n+4,n,'2026-09-25T10:00:00+08:00',true,false from generate_series(1,2)n;
set local session_replication_role=origin;
select pg_temp.sw_request();
set constraints all deferred;
select ok((public.persist_swiss_round_v1('10000000-0000-4000-8000-00000000d001','20000000-0000-4000-8000-00000000d001','50000000-0000-4000-8000-00000000d001',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000d001'),(select jsonb_agg(jsonb_set(value,'{match_no}',to_jsonb((value->>'match_no')::int+2))) from jsonb_array_elements(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001','20000000-0000-4000-8000-00000000d001','50000000-0000-4000-8000-00000000d001',3))))->>'ok')::boolean,'Swiss reserved path real RPC succeeds');
set constraints all immediate;
select is((select count(*) from public.operation_log where action='swiss_draw' and tournament_id='10000000-0000-4000-8000-00000000d001'),2::bigint,'reserved path adds exactly one round');
select ok(detail->>'match_count'='2','reserved path counts both teams only') from public.operation_log where action='swiss_draw' and detail->>'round_no'='3';
-- Re-run the legacy path under failure injection by restoring only own fixture rows.
set local session_replication_role=replica;
delete from public.matches where stage_id='50000000-0000-4000-8000-00000000d001' and round_no>=2;
set local session_replication_role=origin;
alter table public.operation_log add constraint swiss_fail check(false) not valid;
select pg_temp.sw_request();
set constraints all deferred;
select ok((public.persist_swiss_round_v1('10000000-0000-4000-8000-00000000d001','20000000-0000-4000-8000-00000000d001','50000000-0000-4000-8000-00000000d001',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000d001'),pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001','20000000-0000-4000-8000-00000000d001','50000000-0000-4000-8000-00000000d001',2))->>'ok')::boolean,'failed Swiss log still pairs round');
select lives_ok('set constraints all immediate','Swiss deferred failure swallowed');
alter table public.operation_log drop constraint swiss_fail;
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
set constraints all deferred;
create function pg_temp.ao_team(p_number integer)
returns uuid language sql immutable set search_path = '' as $$
  select ('a0140000-0000-4000-8000-' || pg_catalog.lpad(pg_catalog.to_hex(p_number), 12, '0'))::uuid
$$;

-- An advancement snapshot exactly as planNextStageDraw writes it.
-- p_seeds: [{t: team number, g, r, s: 'qualified'|'fill', o: fill order}] in
-- seed order; p_order: the bracket's seed order (1,4,2,3 / 1,8,4,5,2,7,3,6).
create function pg_temp.ao_snapshot(
  p_group_count integer, p_bye_rule text, p_method text, p_seeds jsonb, p_order integer[]
)
returns jsonb language sql immutable set search_path = '' as $$
  with seed as (
    select listed.ord::integer as seed_no,
           pg_temp.ao_team((listed.v ->> 't')::integer) as team_id,
           (listed.v ->> 'g')::integer as g,
           (listed.v ->> 'r')::integer as r,
           listed.v ->> 's' as source,
           (listed.v ->> 'o')::integer as fill_order
    from pg_catalog.jsonb_array_elements(p_seeds) with ordinality as listed(v, ord)
  ),
  slot as (
    select k, p_order[2 * k - 1] as sa, p_order[2 * k] as sb
    from pg_catalog.generate_series(1, pg_catalog.cardinality(p_order) / 2) as k
  ),
  paired as (
    select slot.k, a.team_id as team_a, b.team_id as team_b
    from slot
    left join seed as a on a.seed_no = slot.sa
    left join seed as b on b.seed_no = slot.sb
  )
  select pg_catalog.jsonb_build_object(
    'version', 1, 'kind', 'advancement', 'method', p_method, 'pairingRule', 'draw-v1',
    'byeRule', p_bye_rule, 'sourceGroupCount', p_group_count,
    'inputTeamIds', (select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(team_id) order by team_id) from seed),
    'qualified', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'teamId', team_id, 'group', g, 'rank', r) order by g, r)
      from seed where source = 'qualified'),
    'fillers', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'teamId', team_id, 'group', g, 'rank', r, 'order', fill_order) order by fill_order)
      from seed where source = 'fill'), '[]'::jsonb),
    'seeds', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'seed', seed_no, 'teamId', team_id, 'group', g, 'rank', r, 'source', source) order by seed_no)
      from seed),
    'byeTeamIds', coalesce((select pg_catalog.jsonb_agg(
        pg_catalog.to_jsonb(coalesce(team_a, team_b)) order by k)
      from paired where team_a is null or team_b is null), '[]'::jsonb),
    'firstRound', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'matchKey', 'se:r1:m' || k, 'teamAId', team_a, 'teamBId', team_b) order by k)
      from paired)
  )
$$;

-- The plan's "快照替換": replace one team id, keep every seat.
--   inputTeamIds: replaced, then re-sorted by uuid; qualified/seeds: teamId
--   replaced, group/rank kept; byeTeamIds and firstRound: replaced in place;
--   fillers: unchanged.
create function pg_temp.ao_swap(p_snapshot jsonb, p_from uuid, p_to uuid)
returns jsonb language sql immutable set search_path = '' as $$
  select p_snapshot || pg_catalog.jsonb_build_object(
    'inputTeamIds', (
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(id) order by id)
      from (
        select case when (item.value #>> '{}')::uuid = p_from then p_to
                    else (item.value #>> '{}')::uuid end as id
        from pg_catalog.jsonb_array_elements(p_snapshot -> 'inputTeamIds') as item(value)
      ) as ids
    ),
    'qualified', (
      select pg_catalog.jsonb_agg(case when (item.value ->> 'teamId')::uuid = p_from
          then item.value || pg_catalog.jsonb_build_object('teamId', p_to)
          else item.value end order by item.ord)
      from pg_catalog.jsonb_array_elements(p_snapshot -> 'qualified') with ordinality as item(value, ord)
    ),
    'seeds', (
      select pg_catalog.jsonb_agg(case when (item.value ->> 'teamId')::uuid = p_from
          then item.value || pg_catalog.jsonb_build_object('teamId', p_to)
          else item.value end order by item.ord)
      from pg_catalog.jsonb_array_elements(p_snapshot -> 'seeds') with ordinality as item(value, ord)
    ),
    'byeTeamIds', coalesce((
      select pg_catalog.jsonb_agg(case when (item.value #>> '{}')::uuid = p_from
          then pg_catalog.to_jsonb(p_to) else item.value end order by item.ord)
      from pg_catalog.jsonb_array_elements(p_snapshot -> 'byeTeamIds') with ordinality as item(value, ord)
    ), '[]'::jsonb),
    'firstRound', (
      select pg_catalog.jsonb_agg(item.value || pg_catalog.jsonb_build_object(
          'teamAId', case when (item.value ->> 'teamAId')::uuid = p_from
            then pg_catalog.to_jsonb(p_to) else item.value -> 'teamAId' end,
          'teamBId', case when (item.value ->> 'teamBId')::uuid = p_from
            then pg_catalog.to_jsonb(p_to) else item.value -> 'teamBId' end
        ) order by item.ord)
      from pg_catalog.jsonb_array_elements(p_snapshot -> 'firstRound') with ordinality as item(value, ord)
    )
  )
$$;

create function pg_temp.ao_entries(p_snapshot jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', seed.value -> 'teamId',
    'group_no', null,
    'seed_in_stage', (seed.value ->> 'seed')::integer
  ) order by (seed.value ->> 'seed')::integer), '[]'::jsonb)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'seeds') as seed(value)
$$;

create function pg_temp.ao_fills(p_tournament_id uuid, p_stage_id uuid, p_snapshot jsonb)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'match_id', match.id,
    'team_a_id', first_round.value -> 'teamAId',
    'team_b_id', first_round.value -> 'teamBId'
  ) order by match.match_key), '[]'::jsonb)
  from pg_catalog.jsonb_array_elements(p_snapshot -> 'firstRound') as first_round(value)
  join public.matches as match
    on match.tournament_id = p_tournament_id
   and match.stage_id = p_stage_id
   and match.match_key = first_round.value ->> 'matchKey'
$$;

-- Crossover roster (TD): seeds in order; fills m1 = 1 v 4, m2 = 2 v 3.
create function pg_temp.ao_plain_entries(p_teams integer[])
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', pg_temp.ao_team(item.team_no), 'group_no', null, 'seed_in_stage', item.position
  ) order by item.position)
  from pg_catalog.unnest(p_teams) with ordinality as item(team_no, position)
$$;
create function pg_temp.ao_plain_fills(p_tournament_id uuid, p_stage_id uuid, p_teams integer[])
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'match_id', match.id,
    'team_a_id', pg_temp.ao_team(case match.match_key when 'se:r1:m1' then p_teams[1] else p_teams[2] end),
    'team_b_id', pg_temp.ao_team(case match.match_key when 'se:r1:m1' then p_teams[4] else p_teams[3] end)
  ) order by match.match_key)
  from public.matches as match
  where match.tournament_id = p_tournament_id and match.stage_id = p_stage_id and match.round_no = 1
$$;

create function pg_temp.ao_rev(p_tournament_id uuid)
returns bigint language sql stable set search_path = '' as $$
  select tournament.schedule_revision from public.tournaments as tournament
  where tournament.id = p_tournament_id
$$;

-- Every row an override call could touch, for "nothing was written" checks.
create function pg_temp.ao_state(p_tournament_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'revision', (select tournament.schedule_revision from public.tournaments as tournament
      where tournament.id = p_tournament_id),
    'entries', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry) order by entry.stage_id, entry.team_id)
      from public.stage_entries as entry where entry.tournament_id = p_tournament_id), '[]'::jsonb),
    'matches', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match) order by match.id)
      from public.matches as match where match.tournament_id = p_tournament_id), '[]'::jsonb),
    'draws', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(draw) order by draw.stage_id, draw.version)
      from public.stage_draws as draw where draw.tournament_id = p_tournament_id), '[]'::jsonb),
    'draw_audits', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(audit) order by audit.id)
      from public.stage_draw_audits as audit where audit.tournament_id = p_tournament_id), '[]'::jsonb),
    'overrides', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(o) order by o.id)
      from public.stage_advancement_overrides as o where o.tournament_id = p_tournament_id), '[]'::jsonb),
    'override_audits', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) order by a.id)
      from public.stage_advancement_override_audits as a where a.tournament_id = p_tournament_id), '[]'::jsonb)
  )
$$;

-- Owner-side call: entries and fills derived from the snapshot.
create function pg_temp.ao_record(
  p_tournament_id uuid, p_target uuid, p_revision bigint, p_team integer, p_kind text,
  p_reason text, p_replacement integer, p_snapshot jsonb
)
returns jsonb language sql volatile set search_path = '' as $$
  select public.override_advancement_v1(
    p_tournament_id, p_revision, p_target, pg_temp.ao_team(p_team), p_kind, p_reason,
    pg_temp.ao_team(p_replacement), pg_temp.ao_entries(p_snapshot),
    pg_temp.ao_fills(p_tournament_id, p_target, p_snapshot), p_snapshot
  )
$$;
create function pg_temp.ao_revert(
  p_tournament_id uuid, p_target uuid, p_revision bigint, p_team integer,
  p_reason text, p_snapshot jsonb
)
returns jsonb language sql volatile set search_path = '' as $$
  select public.revert_advancement_override_v1(
    p_tournament_id, p_revision, p_target, pg_temp.ao_team(p_team), p_reason,
    pg_temp.ao_entries(p_snapshot), pg_temp.ao_fills(p_tournament_id, p_target, p_snapshot),
    p_snapshot
  )
$$;

grant execute on all functions in schema pg_temp to authenticated;

create temporary table ao_saved(label text primary key, value jsonb not null);
grant select, insert on ao_saved to authenticated;

-- Fixtures --------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000a1401', 'm14-owner@example.test'),
  ('00000000-0000-4000-8000-0000000a1402', 'm14-intruder@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-0000000a1401', '00000000-0000-4000-8000-0000000a1401', 'M14 A', 'm14-ovr-a'),
  ('10000000-0000-4000-8000-0000000a1402', '00000000-0000-4000-8000-0000000a1401', 'M14 B', 'm14-ovr-b'),
  ('10000000-0000-4000-8000-0000000a1403', '00000000-0000-4000-8000-0000000a1401', 'M14 C', 'm14-ovr-c'),
  ('10000000-0000-4000-8000-0000000a1404', '00000000-0000-4000-8000-0000000a1401', 'M14 D', 'm14-ovr-d');
insert into public.divisions (id, tournament_id, name, division_order)
select ('20000000-0000-4000-8000-0000000a140' || n::text)::uuid,
       ('10000000-0000-4000-8000-0000000a140' || n::text)::uuid, 'Main', 1
from pg_catalog.generate_series(1, 4) as n;
-- Team number n: tournament (n / 10) + 1, group ((n % 10) - 1) / 3 + 1.
-- 7 (TA) and 37 (TD) are division teams outside the source stage; 38 is a
-- fourth group-1 entrant of TD's source stage.
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.ao_team(n),
       ('10000000-0000-4000-8000-0000000a140' || (n / 10 + 1)::text)::uuid,
       ('20000000-0000-4000-8000-0000000a140' || (n / 10 + 1)::text)::uuid,
       'Team ' || n::text, n % 10
from pg_catalog.unnest(array[1,2,3,4,5,6,7, 11,12,13,14,15,16,17,18,19,
  21,22,23,24,25,26,27,28,29, 31,32,33,34,35,36,37,38]) as n;
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-0000000a1411', '10000000-0000-4000-8000-0000000a1401', '20000000-0000-4000-8000-0000000a1401', 1, 'Groups', 'round_robin',
    '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":4,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000a1412', '10000000-0000-4000-8000-0000000a1401', '20000000-0000-4000-8000-0000000a1401', 2, 'Final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"draw-v1"}'),
  ('50000000-0000-4000-8000-0000000a1421', '10000000-0000-4000-8000-0000000a1402', '20000000-0000-4000-8000-0000000a1402', 1, 'Groups', 'round_robin',
    '{"format":"round_robin","groupCount":3,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":6,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000a1422', '10000000-0000-4000-8000-0000000a1402', '20000000-0000-4000-8000-0000000a1402', 2, 'Final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"draw-v1","byeRule":"draw"}'),
  ('50000000-0000-4000-8000-0000000a1431', '10000000-0000-4000-8000-0000000a1403', '20000000-0000-4000-8000-0000000a1403', 1, 'Groups', 'round_robin',
    '{"format":"round_robin","groupCount":3,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":6,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000a1432', '10000000-0000-4000-8000-0000000a1403', '20000000-0000-4000-8000-0000000a1403', 2, 'Final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"draw-v1","byeRule":"fill-best-next"}'),
  ('50000000-0000-4000-8000-0000000a1441', '10000000-0000-4000-8000-0000000a1404', '20000000-0000-4000-8000-0000000a1404', 1, 'Groups', 'round_robin',
    '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":4,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-0000000a1442', '10000000-0000-4000-8000-0000000a1404', '20000000-0000-4000-8000-0000000a1404', 2, 'Final', 'single_elim',
    '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"crossover-v1"}');
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select ('10000000-0000-4000-8000-0000000a140' || (n / 10 + 1)::text)::uuid,
       ('20000000-0000-4000-8000-0000000a140' || (n / 10 + 1)::text)::uuid,
       ('50000000-0000-4000-8000-0000000a14' || (n / 10 + 1)::text || '1')::uuid,
       pg_temp.ao_team(n), case when n = 38 then 1 else ((n % 10) - 1) / 3 + 1 end, n % 10
from pg_catalog.unnest(array[1,2,3,4,5,6, 11,12,13,14,15,16,17,18,19,
  21,22,23,24,25,26,27,28,29, 31,32,33,34,35,36,38]) as n;
insert into public.matches (tournament_id, division_id, stage_id, match_key, round_no)
select ('10000000-0000-4000-8000-0000000a140' || t::text)::uuid,
       ('20000000-0000-4000-8000-0000000a140' || t::text)::uuid,
       ('50000000-0000-4000-8000-0000000a14' || t::text || '2')::uuid,
       keys.match_key, keys.round_no
from pg_catalog.generate_series(1, 4) as t
cross join lateral (
  select 'se:r1:m' || m as match_key, 1 as round_no
  from pg_catalog.generate_series(1, case when t in (1, 4) then 2 else 4 end) as m
  union all
  select 'se:r2:m' || m, 2
  from pg_catalog.generate_series(1, case when t in (1, 4) then 1 else 2 end) as m
) as keys;
update public.tournaments set is_public = true, published_at = pg_catalog.now()
where id = '10000000-0000-4000-8000-0000000a1401';

insert into ao_saved values
  ('a_base', pg_temp.ao_snapshot(2, null, 'draw-v1',
    '[{"t":1,"g":1,"r":1,"s":"qualified"},{"t":4,"g":2,"r":1,"s":"qualified"},
      {"t":2,"g":1,"r":2,"s":"qualified"},{"t":5,"g":2,"r":2,"s":"qualified"}]',
    array[1,4,2,3])),
  ('b_base', pg_temp.ao_snapshot(3, 'draw', 'draw-v1',
    '[{"t":11,"g":1,"r":1,"s":"qualified"},{"t":14,"g":2,"r":1,"s":"qualified"},
      {"t":17,"g":3,"r":1,"s":"qualified"},{"t":12,"g":1,"r":2,"s":"qualified"},
      {"t":15,"g":2,"r":2,"s":"qualified"},{"t":18,"g":3,"r":2,"s":"qualified"}]',
    array[1,8,4,5,2,7,3,6])),
  ('c_base', pg_temp.ao_snapshot(3, 'fill-best-next', 'fill-best-next',
    '[{"t":21,"g":1,"r":1,"s":"qualified"},{"t":24,"g":2,"r":1,"s":"qualified"},
      {"t":27,"g":3,"r":1,"s":"qualified"},{"t":22,"g":1,"r":2,"s":"qualified"},
      {"t":25,"g":2,"r":2,"s":"qualified"},{"t":28,"g":3,"r":2,"s":"qualified"},
      {"t":23,"g":1,"r":3,"s":"fill","o":1},{"t":26,"g":2,"r":3,"s":"fill","o":2}]',
    array[1,8,4,5,2,7,3,6]));
insert into ao_saved
select 'a_1', pg_temp.ao_swap(value, pg_temp.ao_team(2), pg_temp.ao_team(3)) from ao_saved where label = 'a_base';
insert into ao_saved
select 'a_2', pg_temp.ao_swap(value, pg_temp.ao_team(5), pg_temp.ao_team(6)) from ao_saved where label = 'a_1';
insert into ao_saved
select 'b_1', pg_temp.ao_swap(value, pg_temp.ao_team(11), pg_temp.ao_team(13)) from ao_saved where label = 'b_base';
insert into ao_saved
select 'c_1', pg_temp.ao_swap(value, pg_temp.ao_team(28), pg_temp.ao_team(29)) from ao_saved where label = 'c_base';


set constraints all immediate;
create function pg_temp.ao_request() returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-0000000a1401',true);
 perform set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000a1401","role":"authenticated"}',true);
 perform set_config('private.schedule_revision_markers','',true);
end; $$;
select pg_temp.ao_request();
set constraints all deferred;
select ok((public.apply_advancement_v1('10000000-0000-4000-8000-0000000a1401','50000000-0000-4000-8000-0000000a1412',pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),pg_temp.ao_entries((select value from ao_saved where label='a_base')),pg_temp.ao_fills('10000000-0000-4000-8000-0000000a1401','50000000-0000-4000-8000-0000000a1412',(select value from ao_saved where label='a_base')),(select value from ao_saved where label='a_base'))->>'ok')::boolean,'override fixture base apply');
set constraints all immediate;
select pg_temp.ao_request();
set constraints all deferred;
select ok((pg_temp.ao_record('10000000-0000-4000-8000-0000000a1401','50000000-0000-4000-8000-0000000a1412',pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),2,'disqualified','reason',3,(select value from ao_saved where label='a_1'))->>'ok')::boolean,'override real RPC');
set constraints all immediate;
select is((select count(*) from public.operation_log where action='override' and tournament_id='10000000-0000-4000-8000-0000000a1401'),1::bigint,'override one log');
select ok(detail->>'kind'='disqualified' and detail->>'team_name'='Team 2' and actor='00000000-0000-4000-8000-0000000a1401'::uuid,'override kind name actor') from public.operation_log where action='override';
select pg_temp.ao_request();
set constraints all deferred;
select ok((pg_temp.ao_revert('10000000-0000-4000-8000-0000000a1401','50000000-0000-4000-8000-0000000a1412',pg_temp.ao_rev('10000000-0000-4000-8000-0000000a1401'),2,'revert',(select value from ao_saved where label='a_base'))->>'ok')::boolean,'revert override real RPC');
set constraints all immediate;
select is((select count(*) from public.operation_log where action='override_revert' and tournament_id='10000000-0000-4000-8000-0000000a1401'),1::bigint,'revert one log');
select pg_temp.request();
set constraints all deferred;
select is(public.apply_match_calls_v1(pg_temp.tid(1),pg_temp.rev(1),pg_temp.payload(1,6,3),'[]')->>'code','applied','apply calls real RPC');
set constraints all immediate;

select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
set constraints all deferred;
insert into auth.users (id,email) values ('00000001-0000-4000-8000-00000000fa01','score-advance@example.test');
insert into public.tournaments (id,owner_id,name,public_slug) values ('00000002-0000-4000-8000-00000000fa01','00000001-0000-4000-8000-00000000fa01','Score advancement','score-advancement');
insert into public.divisions (id,tournament_id,name,division_order) values ('00000003-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','Open',1);
insert into public.teams (id,tournament_id,division_id,name,team_no) values ('00000010-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','A',1);
insert into public.teams (id,tournament_id,division_id,name,team_no) values ('00000011-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','B',2);
insert into public.teams (id,tournament_id,division_id,name,team_no) values ('00000012-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','C',3);
insert into public.teams (id,tournament_id,division_id,name,team_no) values ('00000013-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','D',4);
insert into public.teams (id,tournament_id,division_id,name,team_no) values ('00000014-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','E',5);
insert into public.teams (id,tournament_id,division_id,name,team_no) values ('00000015-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','F',6);
insert into public.stages (id,tournament_id,division_id,stage_order,name,format,config) values ('00000004-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01',1,'分組','round_robin','{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":2,"advanceCount":2,"tiebreakRule":"h2h-ratio-v1"}');
insert into public.stages (id,tournament_id,division_id,stage_order,name,format,config) values ('00000005-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01',2,'決賽','single_elim','{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"placementScope":2}');
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000010-0000-4000-8000-00000000fa01',1,1);
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01',1,2);
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000012-0000-4000-8000-00000000fa01',1,3);
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000013-0000-4000-8000-00000000fa01',2,4);
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01',2,5);
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000015-0000-4000-8000-00000000fa01',2,6);
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','00000010-0000-4000-8000-00000000fa01',null,1);
insert into public.stage_entries (tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','00000013-0000-4000-8000-00000000fa01',null,2);
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000020-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g1:r1:m1',1,1,'00000010-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000021-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g1:r2:m1',2,1,'00000011-0000-4000-8000-00000000fa01','00000012-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000022-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g1:r3:m1',3,1,'00000010-0000-4000-8000-00000000fa01','00000012-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000023-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g2:r1:m1',1,2,'00000013-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000024-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g2:r2:m1',2,2,'00000014-0000-4000-8000-00000000fa01','00000015-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000025-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g2:r3:m1',3,2,'00000013-0000-4000-8000-00000000fa01','00000015-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no) values ('00000030-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r1:m1',1,'00000010-0000-4000-8000-00000000fa01','00000013-0000-4000-8000-00000000fa01','pending',1);
set session_replication_role = replica;
update public.tournaments set published_at=now(),is_public=true where id='00000002-0000-4000-8000-00000000fa01';
set session_replication_role = origin;

set constraints all immediate;
select set_config('request.jwt.claim.sub','00000001-0000-4000-8000-00000000fa01',true);
select set_config('request.jwt.claims','{"sub":"00000001-0000-4000-8000-00000000fa01","role":"authenticated"}',true);
select set_config('private.schedule_revision_markers','',true);
set constraints all deferred;
select is(public.correct_match_score_v2('00000002-0000-4000-8000-00000000fa01',(select jsonb_build_object('version',1,'target',jsonb_build_object('expected',jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status,'actual_started_at',actual_started_at),'next',jsonb_build_object('score_a',7,'score_b',13,'end_scores',null,'status','done'))) from public.matches where id='00000020-0000-4000-8000-00000000fa01'))->>'code','applied','linked correction real v2');
set constraints all immediate;
select is((select team_a_id from public.matches where id='00000030-0000-4000-8000-00000000fa01'),'00000011-0000-4000-8000-00000000fa01'::uuid,'linked correction changes qualifier');
select is((select array_agg(action order by id) from public.operation_log where tournament_id='00000002-0000-4000-8000-00000000fa01'),array['correct'],'linked correction no advancement or court noise');

-- Advance to a Swiss first round: bye is not a paired match or a draw.
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
set constraints all deferred;
set local session_replication_role=replica;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values(pg_temp.id(313),pg_temp.tid(1),pg_temp.did(1),4,'Swiss successor','swiss','{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no) values(pg_temp.id(9901),pg_temp.tid(1),pg_temp.did(1),pg_temp.id(313),'swiss:r1:m1',1,101),(pg_temp.id(9902),pg_temp.tid(1),pg_temp.did(1),pg_temp.id(313),'swiss:r1:m2',1,102);
set constraints all immediate;
set local session_replication_role=origin;
select pg_temp.request();
create temporary table swiss_first_base as select max(id) id from public.operation_log;
set constraints all deferred;
select ok((public.apply_advancement_v1(pg_temp.tid(1),pg_temp.id(313),pg_temp.rev(1),(select jsonb_agg(jsonb_build_object('team_id',pg_temp.team(1,2,n),'group_no',null,'seed_in_stage',n)) from generate_series(1,2)n),jsonb_build_array(jsonb_build_object('match_id',pg_temp.id(9901),'team_a_id',pg_temp.team(1,2,1),'team_b_id',pg_temp.team(1,2,2))),null)->>'ok')::boolean,'advance into Swiss round one real RPC');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where id>(select id from swiss_first_base)),array['advance'],'Swiss round one advance only no draw');
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
set constraints all deferred;
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id) values(pg_temp.tid(1),pg_temp.did(1),pg_temp.id(313),'swiss:r2:m2',2,pg_temp.team(1,2,1),null);
set constraints all immediate;
select is((select count(*) from public.operation_log where stage_id=pg_temp.id(313) and action='swiss_draw'),0::bigint,'Swiss bye alone emits no draw');

-- §5.1 one uninterrupted sequence across RPC requests in this same transaction.
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
set constraints all deferred;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage)
select pg_temp.tid(1),pg_temp.did(1),pg_temp.id(312),pg_temp.team(1,1,n),n from generate_series(1,2)n;
set constraints all immediate;
set local session_replication_role=replica;
update public.matches set status='done',score_a=13,score_b=8 where stage_id='50000000-0000-4000-8000-00000000d001' and round_no=2;
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,match_no,court_no,scheduled_at,exact_time,conditional)
select '10000000-0000-4000-8000-00000000d001','20000000-0000-4000-8000-00000000d001','50000000-0000-4000-8000-00000000d001','swiss:r3:m'||n,3,n+4,n,'2026-09-25T10:00:00+08:00',true,false from generate_series(1,2)n;
set local session_replication_role=origin;
create temporary table sequence_base as select max(id) id from public.operation_log;
select pg_temp.request();
set constraints all deferred;
select ok((public.correct_match_score_v2(pg_temp.tid(1),pg_temp.score(4,13,7))->>'ok')::boolean,'long sequence 1 RPC score');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where id>(select id from sequence_base)),array['score'],'long sequence 1 exactly one score');
select pg_temp.draw_request();
set constraints all deferred;
select ok((pg_temp.draw_apply(false)->>'ok')::boolean,'long sequence 2 RPC advance');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where id>(select id from sequence_base)),array['score','advance'],'long sequence 2 exactly one advance');
select pg_temp.draw_request();
set constraints all deferred;
select ok((pg_temp.draw_apply(true)->>'ok')::boolean,'long sequence 3 RPC advance');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where id>(select id from sequence_base)),array['score','advance','advance'],'long sequence 3 exactly one advance');
select pg_temp.request();
set constraints all deferred;
select ok((public.withdraw_advancement_v1(pg_temp.tid(1),pg_temp.id(311),pg_temp.rev(1))->>'ok')::boolean,'long sequence 4 RPC withdraw_advance');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where id>(select id from sequence_base)),array['score','advance','advance','withdraw_advance'],'long sequence 4 exactly one withdraw_advance');
select pg_temp.request();
set constraints all deferred;
select ok((public.apply_advancement_v1(pg_temp.tid(1),pg_temp.id(311),pg_temp.rev(1),pg_temp.entries(),'[]',null)->>'ok')::boolean,'long sequence 5 RPC advance');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where id>(select id from sequence_base)),array['score','advance','advance','withdraw_advance','advance'],'long sequence 5 exactly one advance');
select pg_temp.draw_request();
set constraints all deferred;
select ok((pg_temp.draw_apply(false,true)->>'ok')::boolean,'long sequence 6 RPC redraw');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where id>(select id from sequence_base)),array['score','advance','advance','withdraw_advance','advance','redraw'],'long sequence 6 exactly one redraw');
select pg_temp.sw_request();
set constraints all deferred;
select ok((public.persist_swiss_round_v1('10000000-0000-4000-8000-00000000d001','20000000-0000-4000-8000-00000000d001','50000000-0000-4000-8000-00000000d001',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000d001'),(select jsonb_agg(jsonb_set(value,'{match_no}',to_jsonb((value->>'match_no')::int+2))) from jsonb_array_elements(pg_temp.valid_swiss_rows('10000000-0000-4000-8000-00000000d001','20000000-0000-4000-8000-00000000d001','50000000-0000-4000-8000-00000000d001',3))))->>'ok')::boolean,'long sequence 7 RPC swiss_draw');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where id>(select id from sequence_base)),array['score','advance','advance','withdraw_advance','advance','redraw','swiss_draw'],'long sequence 7 exactly one swiss_draw');
select ok(stage_id=pg_temp.id(311),'long sequence withdrawal minimum stage') from public.operation_log where id>(select id from sequence_base) and action='withdraw_advance';
select ok(detail->>'match_count'='2','long sequence reserved Swiss count') from public.operation_log where id>(select id from sequence_base) and action='swiss_draw';
select pg_temp.request();
set constraints all deferred;
update public.matches set court_no=null where id=pg_temp.mid(1,3);
set constraints all immediate;
select ok(detail->'to_court'='null'::jsonb and match_id=pg_temp.mid(1,3),'cleared court logs null destination') from public.operation_log where id=(select max(id) from public.operation_log);
-- Writer is a restricted extension seam for S11, preserving the structured contract.
select private.log_operation_v1(pg_temp.tid(1),'withdraw',pg_temp.did(1),null,null,pg_temp.team(1,1,1),null,null,'{"team_name":"晚晴隊","count":2}');
select private.log_operation_v1(pg_temp.tid(1),'reinstate',pg_temp.did(1),null,null,pg_temp.team(1,1,1),null,null,'{"team_name":"晚晴隊"}');
select is((select array_agg(action order by id) from public.operation_log where action in ('withdraw','reinstate') and tournament_id=pg_temp.tid(1)),array['withdraw','reinstate'],'S11 extension actions persisted');
select private.log_operation_v1(pg_temp.tid(1),'announce',null,null,null,null,null,null,jsonb_build_object('body',repeat('長',5000),'secret','not allowed'));
select ok(length(detail->>'body')=200 and not(detail?'secret'),'writer truncates long strings and excludes non-whitelist keys') from public.operation_log where id=(select max(id) from public.operation_log);
select is(public.forfeit_match_v1(pg_temp.tid(1),pg_temp.score(5,0,13)||'{"extra":true}','a')->>'ok','false','v2 rejection remains rejection');
select is((select count(*) from public.operation_log where match_id=pg_temp.mid(1,5)),0::bigint,'v2 rejection writes no log');
select ok(not exists(select 1 from pg_publication_tables where schemaname='public' and tablename='operation_log'),'operation log excluded from publications');
select is((select count(*) from pg_constraint where conrelid='public.operation_log'::regclass and contype='f'),1::bigint,'only tournament FK');
select ok(prosecdef and pg_get_userbyid(proowner)='postgres' and 'search_path=""'=any(proconfig),proname||' definer empty path postgres') from pg_proc where pronamespace in ('private'::regnamespace,'public'::regnamespace) and (proname like 'operation_log_%' or proname in ('forfeit_match_v1','log_operation_v1'));
select ok(not has_function_privilege(role_name,p.oid,'EXECUTE'),role_name||' cannot execute '||proname) from pg_proc p cross join (values('anon'),('authenticated'),('service_role'))r(role_name) where pronamespace='private'::regnamespace and (proname like 'operation_log_%' or proname='log_operation_v1');
select ok(has_function_privilege('authenticated','public.forfeit_match_v1(uuid,jsonb,text)','EXECUTE') and not has_function_privilege('anon','public.forfeit_match_v1(uuid,jsonb,text)','EXECUTE') and not has_function_privilege('service_role','public.forfeit_match_v1(uuid,jsonb,text)','EXECUTE'),'forfeit authenticated-only execute');
select pg_temp.request(2);
select private.log_operation_v1(pg_temp.tid(1),'reinstate',null,null,null,null,null,null,'{}');
select is((select count(*) from public.operation_log where actor=pg_temp.id(2)),0::bigint,'writer refuses foreign tournament');
set local role authenticated;
select is((select count(*) from public.operation_log where tournament_id=pg_temp.tid(1)),0::bigint,'nonowner RLS sees zero');
reset role;
select pg_temp.request();
set local role authenticated;
select ok((select count(*)>0 from public.operation_log where tournament_id=pg_temp.tid(1)),'owner RLS sees log');
select throws_ok($$insert into public.operation_log(tournament_id,action) values(null,'score')$$,'42501',null,'owner insert denied');
select throws_ok($$update public.operation_log set action='score'$$,'42501',null,'owner update denied');
select throws_ok($$delete from public.operation_log$$,'42501',null,'owner delete denied');
select throws_ok($$truncate public.operation_log$$,'42501',null,'owner truncate denied');
reset role;
set local role service_role;
select throws_ok($$insert into public.operation_log(tournament_id,action) values(null,'score')$$,'42501',null,'service insert denied');
select throws_ok($$update public.operation_log set action='score'$$,'42501',null,'service update denied');
select throws_ok($$delete from public.operation_log$$,'42501',null,'service delete denied');
select throws_ok($$truncate public.operation_log$$,'42501',null,'service truncate denied');
reset role;
set local role anon;
select throws_ok($$select * from public.operation_log$$,'42501',null,'anon select denied');
reset role;
select throws_ok($$update public.operation_log set action='score'$$,'42501',null,'postgres update guarded');
select throws_ok($$delete from public.operation_log$$,'42501',null,'postgres delete guarded');
select throws_ok($$truncate public.operation_log$$,'42501',null,'postgres truncate guarded');
select pg_temp.request();
set constraints all deferred;
select is(public.cancel_match_call_v1(pg_temp.tid(1),pg_temp.rev(1),pg_temp.mid(1,6))->>'code','applied','clear call before failure injection');
set constraints all immediate;
set local role anon;
select ok(public.get_public_board_v1('s12-log-1')::text !~ '(operation_log|actor|forfeit_match)', 'public board result excludes operation history');
select ok(coalesce((select jsonb_agg(to_jsonb(a))::text from public.public_announcements_v1(pg_temp.tid(1)) a),'[]') !~ '(operation_log|actor|action)', 'public announcements exclude history fields');
reset role;
select ok(bool_and(actor is not null and created_at is not null and jsonb_typeof(detail)='object'),'all action rows have actor timestamp structured detail') from public.operation_log;
select ok(bool_and(match_id is not null and stage_id is not null and division_id is not null),'match actions retain match stage division target') from public.operation_log where action in ('call','cancel_call','start','undo_start','score','forfeit','correct','void','move_court');
select ok(bool_and(court_no=8),'court disable enable target') from public.operation_log where action in ('court_disable','court_enable');
select ok(bool_and(detail->>'body'='午餐在 B 棟一樓領取，請各隊派一人。'),'announcement and deletion retain body') from public.operation_log where action in ('announce','announce_delete') and tournament_id=pg_temp.tid(1) and detail->>'body' not like '長%';
select ok(bool_and(detail->>'team_a_name' is not null and detail->>'team_b_name' is not null and detail->>'score_a' is not null and detail->>'score_b' is not null),'score forfeit correction snapshots') from public.operation_log where action in ('score','forfeit','correct');
select ok(bool_and(detail->>'stage_name' is not null and detail->>'division_name' is not null),'advancement and Swiss stage division snapshots') from public.operation_log where action in ('advance','withdraw_advance','redraw','swiss_draw');
select ok(bool_and(team_id is not null and detail->>'team_name' is not null),'override revert and extension team targets') from public.operation_log where action in ('override','override_revert','withdraw','reinstate');
-- M40: real score -> reopen -> rescore, independent of earlier fixture counts.
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,court_no,scheduled_at,exact_time,status)
select pg_temp.mid(1,7),tournament_id,division_id,stage_id,'rr:g1:r2:m7',2,1,team_a_id,team_b_id,1,scheduled_at,true,'pending'
from public.matches where id=pg_temp.mid(1,6);
select pg_temp.request();
set constraints all deferred;
select is(public.correct_match_score_v2(pg_temp.tid(1),pg_temp.score(7,13,5))->>'code','applied','M40 score 13:5');
set constraints all immediate;
select pg_temp.request();
set constraints all deferred;
select is(public.correct_match_score_v2(pg_temp.tid(1),jsonb_set(pg_temp.score(7,13,5),'{target,next,status}','"playing"'))->>'code','applied','M40 reopen real RPC');
set constraints all immediate;
select is((select detail->'score_a' from public.operation_log where match_id=pg_temp.mid(1,7) and action='undo_score'),'13'::jsonb,'undo detail retains score A');
select is((select detail->'score_b' from public.operation_log where match_id=pg_temp.mid(1,7) and action='undo_score'),'5'::jsonb,'undo detail retains score B');
select ok((select detail->'old_score_a'=detail->'score_a' and detail->'old_score_b'=detail->'score_b' from public.operation_log where match_id=pg_temp.mid(1,7) and action='undo_score'),'undo old and current scores match');
select pg_temp.request();
set constraints all deferred;
select is(public.correct_match_score_v2(pg_temp.tid(1),pg_temp.score(7,13,7))->>'code','applied','M40 rescore real RPC');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where match_id=pg_temp.mid(1,7)),array['score','undo_score','score'],'score reopen rescore has no spurious correct');
select is((select count(*) from public.operation_log where match_id=pg_temp.mid(1,7) and action='correct'),0::bigint,'reopen never correct');
-- Failure injection is scoped to this rolled-back transaction.
alter table public.operation_log add constraint s12_fail check(false) not valid;
select pg_temp.request();
set constraints all deferred;
select is(public.correct_match_score_v2(pg_temp.tid(1),pg_temp.score(5,13,4))->>'code','applied','failed log does not block score');
set constraints all immediate;
select pg_temp.request();
set constraints all deferred;
select is(public.call_matches_v1(pg_temp.tid(1),pg_temp.rev(1),pg_temp.payload(1,6,3))->>'code','applied','failed log does not block call');
set constraints all immediate;
select pg_temp.request();
set constraints all deferred;
select ok((public.apply_advancement_v1(pg_temp.tid(1),pg_temp.id(311),pg_temp.rev(1),pg_temp.entries(3),'[]',null)->>'ok')::boolean,'failed deferred log does not block advance');
select lives_ok('set constraints all immediate','deferred log failure swallowed');
alter table public.operation_log drop constraint s12_fail;
select pg_temp.request();
set constraints all deferred;
select ok((public.cancel_tournament(pg_temp.tid(1),pg_temp.rev(1),'Calls 1')->>'ok')::boolean,'cancel tournament RPC succeeds');
set constraints all immediate;
select is((select count(*) from public.operation_log where action='withdraw_advance' and tournament_id=pg_temp.tid(1)),2::bigint,'cancel tournament produces no false withdrawal');
select is(nullif(current_setting('private.operation_log_advancement',true),''),null,'cancel flush clears collector');
select pg_temp.draw_request();
create temporary table cancel_follow_base as select max(id) id from public.operation_log;
set constraints all deferred;
select ok((pg_temp.draw_apply(true)->>'ok')::boolean,'other tournament apply after cancellation');
set constraints all immediate;
select is((select array_agg(action order by id) from public.operation_log where id>(select id from cancel_follow_base)),array['advance'],'cancel marker does not suppress other tournament advance');
select pg_temp.request();
select private.log_operation_v1(pg_temp.tid(1),'announce',null,null,null,null,null,null,'{"body":"unpublished"}');
select is((select count(*) from public.operation_log where detail->>'body'='unpublished'),0::bigint,'unpublished writer excluded');
create temporary table unpublished_base as select count(*) n from public.operation_log;
select pg_temp.request();
set constraints all deferred;
select is(public.correct_match_score_v2(pg_temp.tid(1),pg_temp.score(1,13,6))->>'code','invalid_payload','unpublished cancelled match correction rejected');
set constraints all immediate;
select pg_temp.request();
set constraints all deferred;
select is(public.post_announcement_v1(pg_temp.tid(1),'未發布測試',gen_random_uuid())->>'ok','false','unpublished announcement rejected');
set constraints all immediate;
select is((select count(*) from public.operation_log),(select n from unpublished_base),'unpublished real actions produce no history');
select lives_ok(format('delete from public.tournaments where id=%L',pg_temp.tid(1)),'tournament deletion cascades without guard failure');
select is((select count(*) from public.operation_log where tournament_id=pg_temp.tid(1)),0::bigint,'tournament delete removes logs');
select pg_temp.draw_request();
set constraints all deferred;
select ok((public.cancel_tournament('10000000-0000-4000-8000-000000000001',(select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-000000000001'),'Advancement draw')->>'ok')::boolean,'cancel before owner deletion per existing publication guard');
set constraints all immediate;
select ok(exists(select 1 from public.operation_log where tournament_id='10000000-0000-4000-8000-000000000001'),'owner cascade has tournament history before deletion');
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
insert into auth.users(id,email) values(pg_temp.id(99),'s12-cascade@example.test');
insert into public.tournaments(id,owner_id,name,public_slug) values(pg_temp.id(98),pg_temp.id(99),'Cascade history','s12-cascade-history');
set local session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id=pg_temp.id(98);
set local session_replication_role=origin;
select pg_temp.request(99);
select private.log_operation_v1(pg_temp.id(98),'court_disable',null,null,null,null,null,1,'{}');
select is((select count(*) from public.operation_log where tournament_id=pg_temp.id(98)),1::bigint,'dedicated owner has tournament with log');
set constraints all deferred;
select ok((public.cancel_tournament(pg_temp.id(98),(select schedule_revision from public.tournaments where id=pg_temp.id(98)),'Cascade history')->>'ok')::boolean,'cancel owner fixture before deletion');
set constraints all immediate;
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
select lives_ok(format('delete from auth.users where id=%L',pg_temp.id(99)),'owner account with history deletion succeeds');
select ok(not exists(select 1 from public.tournaments where id=pg_temp.id(98)) and not exists(select 1 from public.operation_log where tournament_id=pg_temp.id(98)),'owner account cascades tournament and operation history');
select * from finish();
rollback;
