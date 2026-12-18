-- Slice B: author before the migration. Run with scripts/pgtap-rollback-run.sh.
-- Scale fixtures deliberately repeat a pair with unique slots/keys to exercise
-- storage/RPC capacity independently of the draw algorithm. The bench uses a
-- complete 36-team round robin with each pair appearing exactly once.
begin;
select no_plan();

create function pg_temp.b_id(p_case text, p_part text)
returns uuid language sql immutable as $$
  select md5('prelaunch-b:' || p_case || ':' || p_part)::uuid;
$$;
create function pg_temp.b_request() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.b_id('owner','user')::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub',pg_temp.b_id('owner','user'),'role','authenticated')::text,true);
  perform set_config('private.schedule_revision_markers','',true);
end;
$$;
create function pg_temp.b_revision(p_case text) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id=pg_temp.b_id(p_case,'tournament');
$$;
create function pg_temp.b_payload(p_match uuid, p_a integer, p_b integer, p_status text default 'done')
returns jsonb language sql stable as $$
  select jsonb_build_object('version',1,'target',jsonb_build_object(
    'expected',jsonb_build_object('id',m.id,'tournament_id',m.tournament_id,
      'division_id',m.division_id,'stage_id',m.stage_id,'match_key',m.match_key,
      'team_a_id',m.team_a_id,'team_b_id',m.team_b_id,'score_a',m.score_a,
      'score_b',m.score_b,'end_scores',m.end_scores,'status',m.status),
    'next',jsonb_build_object('score_a',p_a,'score_b',p_b,'end_scores',null,'status',p_status)))
  from public.matches m where id=p_match;
$$;
create function pg_temp.b_score(p_case text, p_key text, p_a integer default 13, p_b integer default 7, p_stage_part text default 'stage')
returns jsonb language plpgsql as $$
declare response jsonb; payload jsonb; revision bigint;
begin
  perform pg_temp.b_request();
  select pg_temp.b_payload(id,p_a,p_b) into payload from public.matches
    where stage_id=pg_temp.b_id(p_case,p_stage_part) and match_key=p_key;
  revision := pg_temp.b_revision(p_case);
  set local role authenticated;
  response := public.correct_match_score_v1(pg_temp.b_id(p_case,'tournament'),revision,payload);
  reset role;
  return response;
end;
$$;
create function pg_temp.b_publish(p_case text) returns jsonb language plpgsql as $$
declare response jsonb; revision bigint;
begin
  perform pg_temp.b_request();
  revision := pg_temp.b_revision(p_case);
  set local role authenticated;
  response := public.publish_tournament(pg_temp.b_id(p_case,'tournament'),revision);
  reset role;
  return response;
end;
$$;
create function pg_temp.b_fixture(p_case text,p_format public.stage_format,p_count integer)
returns void language plpgsql as $$
begin
  insert into public.tournaments(id,owner_id,name,public_slug)
    values(pg_temp.b_id(p_case,'tournament'),pg_temp.b_id('owner','user'),p_case,'prelaunch-b-'||p_case);
  insert into public.divisions(id,tournament_id,name,division_order)
    values(pg_temp.b_id(p_case,'division'),pg_temp.b_id(p_case,'tournament'),'Open',1);
  insert into public.teams(id,tournament_id,division_id,name,team_no)
    select pg_temp.b_id(p_case,'team'||i),pg_temp.b_id(p_case,'tournament'),
      pg_temp.b_id(p_case,'division'),'Team '||i,i from generate_series(1,4) i;
  insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
    values(pg_temp.b_id(p_case,'stage'),pg_temp.b_id(p_case,'tournament'),pg_temp.b_id(p_case,'division'),
      1,'Scale',p_format,jsonb_build_object('format',p_format,'pointsToWin',13,
        'time',jsonb_build_object('mode','timed','minutes',30,'bufferMinutes',5)) ||
        case when p_format='round_robin' then '{"groupCount":1}'::jsonb
             when p_format='swiss' then '{"roundCount":3}'::jsonb
             when p_format='double_elim' then '{"placementScope":2,"grandFinal":"reset"}'::jsonb
             else '{"placementScope":2}'::jsonb end);
  insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
    select pg_temp.b_id(p_case,'tournament'),pg_temp.b_id(p_case,'division'),pg_temp.b_id(p_case,'stage'),
      pg_temp.b_id(p_case,'team'||i),case when p_format='round_robin' then 1 else null end,i
    from generate_series(1,4) i;
  insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,
    group_no,team_a_id,team_b_id,court_no,scheduled_at,match_no)
    select pg_temp.b_id(p_case,'match'||i),pg_temp.b_id(p_case,'tournament'),pg_temp.b_id(p_case,'division'),
      pg_temp.b_id(p_case,'stage'),case when p_format='swiss' then 'swiss:r1:m' else 'rr:g1:r1:m' end||i,
      1,case when p_format='round_robin' then 1 else null end,
      pg_temp.b_id(p_case,'team1'),pg_temp.b_id(p_case,'team2'),1,
      '2026-12-12 00:00:00+00'::timestamptz+i*interval '35 minutes',i
    from generate_series(1,p_count) i;
end;
$$;
create function pg_temp.b_generate(p_case text,p_count integer,p_division boolean default false)
returns jsonb language plpgsql as $$
declare matches jsonb; stage jsonb; payload jsonb; response jsonb; revision bigint;
begin
  select jsonb_agg(jsonb_build_object('match_key','rr:g1:r1:m'||i,'round_no',1,'group_no',1,
    'team_a_id',pg_temp.b_id(p_case,'team1'),'team_b_id',pg_temp.b_id(p_case,'team2'),
    'court_no',null,'scheduled_at',null,'exact_time',false,'conditional',false,'match_no',null) order by i)
    into matches from generate_series(1,p_count) i;
  stage := jsonb_build_object('stage_id',pg_temp.b_id(p_case,'stage'),'matches',matches,
    'replace_entries',false,'entries','[]'::jsonb);
  payload := case when p_division then jsonb_build_object('version',1,'division_ids',
    jsonb_build_array(pg_temp.b_id(p_case,'division')),'stages',jsonb_build_array(stage),'renumber','[]'::jsonb)
    else jsonb_build_object('version',1,'stages',jsonb_build_array(stage)) end;
  perform pg_temp.b_request();
  revision := pg_temp.b_revision(p_case);
  set local role authenticated;
  if p_division then
    response := public.persist_division_schedules_v1(pg_temp.b_id(p_case,'tournament'),revision,payload);
  else
    response := public.persist_tournament_schedule(pg_temp.b_id(p_case,'tournament'),revision,payload);
  end if;
  reset role;
  return response;
end;
$$;

insert into auth.users(id,email) values(pg_temp.b_id('owner','user'),'prelaunch-b@example.test');
select pg_temp.b_fixture('rr1200','round_robin',1200);
select is(pg_temp.b_publish('rr1200')->>'ok','true','1200-match round robin publishes');
-- RED on old SQL: graph rejects >1024 before checking the format.
select is(pg_temp.b_score('rr1200','rr:g1:r1:m1200')->>'code','applied','1200-match round robin scores');
select is((select count(*) from public.matches where stage_id=pg_temp.b_id('rr1200','stage') and status='done'),
  1::bigint,'only the target result changes');
select is(pg_temp.b_score('rr1200','rr:g1:r1:m1200',7,13)->>'code','applied','large round-robin score correction succeeds');

select pg_temp.b_fixture('sw1200','swiss',1200);
select is(pg_temp.b_publish('sw1200')->>'ok','true','1200-match Swiss stage publishes');
select is(pg_temp.b_score('sw1200','swiss:r1:m1200')->>'code','applied','Swiss also bypasses the elimination graph cap');

select pg_temp.b_fixture('at1024','round_robin',1024);
select is(pg_temp.b_publish('at1024')->>'ok','true','old boundary publishes');
select is(pg_temp.b_score('at1024','rr:g1:r1:m1024')->>'code','applied','old boundary still scores');
select pg_temp.b_fixture('at1025','round_robin',1025);
select is(pg_temp.b_publish('at1025')->>'ok','true','old boundary plus one publishes');
select is(pg_temp.b_score('at1025','rr:g1:r1:m1025')->>'code','applied','old boundary plus one now scores');

-- Exercise both generation entry points at their existing 20,000 limit.
select pg_temp.b_fixture('generate','round_robin',0);
select is(pg_temp.b_generate('generate',20001)->>'code','invalid_payload','whole-tournament generation rejects 20001');
select is(pg_temp.b_generate('generate',20001,true)->>'code','invalid_payload','division generation rejects 20001');
select is(pg_temp.b_generate('generate',20000)->>'ok','true','whole-tournament generation accepts 20000');
select is(pg_temp.b_generate('generate',20000,true)->>'ok','true','division generation accepts 20000');
-- Assign real, unique slots after generation so publication does not fail on
-- unplaced_matches. No resource checks are bypassed inside either RPC.
with numbered as (select id,row_number() over(order by match_key)::integer n
  from public.matches where stage_id=pg_temp.b_id('generate','stage'))
update public.matches m set court_no=1,scheduled_at='2026-12-12 00:00+00'::timestamptz+n*interval '35 minutes',match_no=n
  from numbered where m.id=numbered.id;
-- Division batching may accumulate >20,000 matches across stages. Adding
-- one separate division must not make either valid stage unpublishable.
insert into public.divisions(id,tournament_id,name,division_order)
values(pg_temp.b_id('generate','other-division'),pg_temp.b_id('generate','tournament'),'Other',2);
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.b_id('generate','other-team'||i),pg_temp.b_id('generate','tournament'),
  pg_temp.b_id('generate','other-division'),'Other '||i,i from generate_series(1,2) i;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
values(pg_temp.b_id('generate','other-stage'),pg_temp.b_id('generate','tournament'),
  pg_temp.b_id('generate','other-division'),1,'Other stage','round_robin',
  '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,
  team_a_id,team_b_id,court_no,scheduled_at,match_no)
values(pg_temp.b_id('generate','other-match'),pg_temp.b_id('generate','tournament'),
  pg_temp.b_id('generate','other-division'),pg_temp.b_id('generate','other-stage'),'rr:g1:r1:m1',1,1,
  pg_temp.b_id('generate','other-team1'),pg_temp.b_id('generate','other-team2'),2,'2026-12-12 00:00+00',20001);
select is((select count(*) from public.matches where tournament_id=pg_temp.b_id('generate','tournament')),
  20001::bigint,'two divisions together exceed a single generation batch');
select is(pg_temp.b_publish('generate')->>'ok','true','20000-match stage and sibling division both publish');
select is(pg_temp.b_score('generate','rr:g1:r1:m20000')->>'code','applied','generation limit 20000 is scorable');
select is(pg_temp.b_score('generate','rr:g1:r1:m1',13,7,'other-stage')->>'code','applied','sibling division also scores above tournament total20000');

select pg_temp.b_fixture('overlimit','round_robin',20001);
create temporary table b_before as select pg_temp.b_revision('overlimit') revision;
select is(pg_temp.b_publish('overlimit')->>'code','invalid_payload','publish and generation both reject 20001');
select is(pg_temp.b_revision('overlimit'),(select revision from b_before),'rejected publication preserves revision');
select ok((select published_at is null from public.tournaments where id=pg_temp.b_id('overlimit','tournament')),
  'over-limit rejection leaves tournament unpublished');

-- Literal four-team brackets reuse score_graph_scope_test.sql's key vocabulary
-- and de_band_placements_test.sql's winner/loser wiring. RPC assertions stay
-- independent of resolver implementation and processing order.
select pg_temp.b_fixture('single','single_elim',0);
select pg_temp.b_fixture('double','double_elim',0);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,court_no,scheduled_at,match_no)
select pg_temp.b_id(c,k),pg_temp.b_id(c,'tournament'),pg_temp.b_id(c,'division'),pg_temp.b_id(c,'stage'),k,r,
  case when a is not null then pg_temp.b_id(c,'team'||a) end,
  case when b is not null then pg_temp.b_id(c,'team'||b) end,
  case when a is not null then 1 end,
  case when a is not null then '2026-12-12 00:00+00'::timestamptz+slot*interval '1 hour' end,
  case when a is not null then slot end
from (values
  ('single','se:r1:m1',1,1,4,1),('single','se:r1:m2',1,2,3,2),('single','se:r2:m1',2,null,null,3),
  ('double','de:wb:r1:m1',1,1,4,1),('double','de:wb:r1:m2',1,2,3,2),
  ('double','de:wb:r2:m1',2,null,null,3),('double','de:lb:r1:m1',2,null,null,4),
  ('double','de:lb:r2:m1',3,null,null,5),('double','de:gf:1',4,null,null,6),('double','de:gf:2',5,null,null,7)
) v(c,k,r,a,b,slot);
select is(pg_temp.b_publish('single')->>'ok','true','single elimination publishes');
select is(pg_temp.b_score('single','se:r1:m1')->>'code','applied','single semifinal one scores');
select is(pg_temp.b_score('single','se:r1:m2')->>'code','applied','single semifinal two scores');
select is((select jsonb_build_array(team_a_id,team_b_id) from public.matches where stage_id=pg_temp.b_id('single','stage') and match_key='se:r2:m1'),
  jsonb_build_array(pg_temp.b_id('single','team1'),pg_temp.b_id('single','team2')),'single final receives the same winners');
select is(pg_temp.b_score('single','se:r2:m1')->>'code','applied','single final scores');
select is(pg_temp.b_score('single','se:r1:m1',7,13)->>'code','blocked_dependency','started downstream still blocks a correction');

select is(pg_temp.b_publish('double')->>'ok','true','double elimination publishes');
select is(pg_temp.b_score('double','de:wb:r1:m1')->>'code','applied','double semifinal one scores');
select is(pg_temp.b_score('double','de:wb:r1:m2')->>'code','applied','double semifinal two scores');
select is(pg_temp.b_score('double','de:wb:r2:m1')->>'code','applied','winners final scores');
select is(pg_temp.b_score('double','de:lb:r1:m1')->>'code','applied','losers first round scores despite lexical order');
select is(pg_temp.b_score('double','de:lb:r2:m1')->>'code','applied','losers final scores');
select is((select jsonb_build_array(team_a_id,team_b_id) from public.matches where stage_id=pg_temp.b_id('double','stage') and match_key='de:gf:1'),
  jsonb_build_array(pg_temp.b_id('double','team1'),pg_temp.b_id('double','team4')),'double final receives unchanged winner/loser propagation');
select is(pg_temp.b_score('double','de:gf:1')->>'code','applied','winners champion win voids reset');
select ok((select team_a_id is null and team_b_id is null from public.matches
  where stage_id=pg_temp.b_id('double','stage') and match_key='de:gf:2'),'unused reset keeps both slots null');
select is(pg_temp.b_score('double','de:gf:1',7,13)->>'code','applied','losers champion win activates reset');
select is((select jsonb_build_array(team_a_id,team_b_id) from public.matches where stage_id=pg_temp.b_id('double','stage') and match_key='de:gf:2'),
  jsonb_build_array(pg_temp.b_id('double','team4'),pg_temp.b_id('double','team1')),'reset has the same winner/loser slots');
select is(pg_temp.b_score('double','de:gf:2')->>'code','applied','reset final scores');
select * from finish();
rollback;
