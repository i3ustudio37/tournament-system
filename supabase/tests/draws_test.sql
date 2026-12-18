-- R10a acceptance (1)-(5b), plus §3.3a privileges. Run only via:
-- scripts/pgtap-rollback-run.sh \
--   $P supabase/migrations/20261110090000_draws_extra_ends.sql \
--   supabase/test-fixtures/draws_cases.sql supabase/tests/draws_test.sql
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.d(n integer) returns uuid language sql immutable as $$
  select ('f3100000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.request() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',pg_temp.d(1)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.d(1),'role','authenticated')::text,true);
  perform set_config('private.schedule_revision_markers','',true);
end;
$$;
create function pg_temp.payload(p_id uuid,p_a integer,p_b integer,p_ends jsonb default null)
returns jsonb language sql stable as $$
  select jsonb_build_object('version',1,'target',jsonb_build_object(
    'expected',jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,
      'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,
      'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status,'actual_started_at',actual_started_at),
    'next',jsonb_build_object('score_a',p_a,'score_b',p_b,'end_scores',p_ends,'status','done')))
  from public.matches where id=p_id;
$$;
create function pg_temp.correct(n integer,p_ends jsonb default null) returns jsonb language plpgsql as $$
begin
  perform pg_temp.request();
  return public.correct_match_score_v2(pg_temp.d(10),pg_temp.payload(pg_temp.d(1000+n),2,2,p_ends));
end;
$$;

-- New private helpers expose no EXECUTE to any API role or PUBLIC.
select ok(not has_function_privilege(role_name,signature,'EXECUTE'),role_name||' cannot execute '||signature)
from (values ('anon'),('authenticated'),('service_role')) roles(role_name)
cross join (values
 ('private.guard_match_draw_v1()'),
 ('private.stage_allows_draws_v1(text,jsonb)'),
 ('private.atomic_score_state_valid_v2(text,integer,integer,integer,integer,jsonb,public.match_status,boolean,boolean)'),
 ('private.score_rank_block_v2(uuid,integer,uuid[],jsonb,text,integer,boolean)'),
 -- G4 (20261124090000_manual_group_ranking.sql): the moved M43 body and its helpers.
 ('private.score_rank_block_auto_v1(uuid,integer,uuid[],jsonb,text,integer,boolean)'),
 ('private.score_stage_results_v1(uuid)'),
 ('private.stage_manual_ranking_group_v1(text,jsonb,integer)'),
 ('private.stage_manual_ranking_canonical_v1(jsonb)')) f(signature);
select ok(not exists(select 1 from aclexplode(p.proacl) acl where acl.grantee=0 and acl.privilege_type='EXECUTE')
  and coalesce('search_path=""'=any(p.proconfig),false)
  and p.prosecdef=(p.proname in ('guard_match_draw_v1','score_rank_block_v2','score_rank_block_auto_v1','score_stage_results_v1')),
  p.proname||' retains security attributes and an empty search_path')
from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
where ns.nspname='private' and p.proname in
 ('guard_match_draw_v1','stage_allows_draws_v1','atomic_score_state_valid_v2','score_rank_block_v2',
  'score_rank_block_auto_v1','score_stage_results_v1','stage_manual_ranking_group_v1','stage_manual_ranking_canonical_v1');

insert into auth.users(id,email) values(pg_temp.d(1),'draws-owner@example.test');
insert into public.tournaments(id,owner_id,name,public_slug) values
 (pg_temp.d(10),pg_temp.d(1),'Draw scoring','r10a-scoring'),
 (pg_temp.d(20),pg_temp.d(1),'Draw settings','r10a-settings'),
 (pg_temp.d(30),pg_temp.d(1),'Prior draw stage','r10a-chain');

-- (1)-(3): each scoring format has its own division/stage.
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.d(200+n),pg_temp.d(10),'Scoring '||n,n from generate_series(1,5) n;
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.d(400+n*10+t),pg_temp.d(10),pg_temp.d(200+n),'Team '||t,t
from generate_series(1,5) n cross join generate_series(1,2) t;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.d(300+n),pg_temp.d(10),pg_temp.d(200+n),1,'Scoring '||n,
 (case n when 4 then 'swiss' when 5 then 'single_elim' else 'round_robin' end)::public.stage_format,
 jsonb_build_object('format',case n when 4 then 'swiss' when 5 then 'single_elim' else 'round_robin' end,
   'pointsToWin',13,'groupCount',1,'advanceCount',null,'allowDraws',n<>3,
   'time',case when n=2 then '{"mode":"ends","endsLimit":4,"minutesPerEnd":5,"bufferMinutes":5}'::jsonb
     else '{"mode":"timed","minutes":30,"bufferMinutes":5}'::jsonb end)
from generate_series(1,5) n;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.d(10),pg_temp.d(200+n),pg_temp.d(300+n),pg_temp.d(400+n*10+t),1,t
from generate_series(1,5) n cross join generate_series(1,2) t;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,
 team_a_id,team_b_id,court_no,status)
select pg_temp.d(1000+n),pg_temp.d(10),pg_temp.d(200+n),pg_temp.d(300+n),
 case n when 4 then 'sw:r1:m1' when 5 then 'se:r1:m1' else 'rr:g1:r1:m1' end,
 1,1,pg_temp.d(400+n*10+1),pg_temp.d(400+n*10+2),1,'pending'
from generate_series(1,5) n;

-- A complete real RR table from the shared ranking fixture for (4).
insert into public.divisions(id,tournament_id,name,division_order) values(pg_temp.d(220),pg_temp.d(10),'Ranking',6);
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.d(500+t),pg_temp.d(10),pg_temp.d(220),chr(64+t),t from generate_series(1,4) t;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
 (pg_temp.d(320),pg_temp.d(10),pg_temp.d(220),1,'Ranking','round_robin',
 '{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":2,"allowDraws":true,"tiebreakRule":"h2h-diff-v1","time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
 (pg_temp.d(321),pg_temp.d(10),pg_temp.d(220),2,'Final','single_elim',
 '{"format":"single_elim","pointsToWin":13,"placementScope":2,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.d(10),pg_temp.d(220),pg_temp.d(320),pg_temp.d(500+t),1,t from generate_series(1,4) t;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values
 (pg_temp.d(10),pg_temp.d(220),pg_temp.d(321),pg_temp.d(503),null,1),
 (pg_temp.d(10),pg_temp.d(220),pg_temp.d(321),pg_temp.d(504),null,2);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,
 team_a_id,team_b_id,score_a,score_b,court_no,status)
select pg_temp.d(1100+n),pg_temp.d(10),pg_temp.d(220),pg_temp.d(320),'rr:g1:r'||n||':m1',n,1,
 a,b,sa,sb,1,'done'
from (select ord::integer n,
 (m->>'teamAId')::uuid a, (m->>'teamBId')::uuid b,
 (m->>'scoreA')::integer sa, (m->>'scoreB')::integer sb
 from jsonb_array_elements((select data->'matches' from draws_cases where kind='ranking' order by label limit 1))
 with ordinality item(m,ord)) r;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,court_no,status)
values(pg_temp.d(1200),pg_temp.d(10),pg_temp.d(220),pg_temp.d(321),'se:r1:m1',1,pg_temp.d(503),pg_temp.d(504),1,'pending');

-- Cross-group comparison uses controlled ranking lines to isolate average points.
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
 (pg_temp.d(330),pg_temp.d(10),pg_temp.d(220),3,'Cross group','round_robin',
 '{"format":"round_robin","pointsToWin":13,"groupCount":2,"advanceCount":3,"allowDraws":true,"crossGroupRule":"stats-v1","time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');

-- Cross-group cases compare only same-rank contenders, one seat at a time.
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
 (pg_temp.d(331),pg_temp.d(10),pg_temp.d(220),4,'Cross order','round_robin',
 '{"format":"round_robin","pointsToWin":13,"groupCount":2,"advanceCount":1,"allowDraws":true,"crossGroupRule":"stats-v1","time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');

-- Each ranking JSON input gets its own complete stage; expected values never
-- appear in fixture SQL or in the implementation under test.
create temporary table draws_ranking_fixtures as
select pg_temp.d(4000 + row_number() over (order by label)::integer) stage_id,
  100 + row_number() over (order by label)::integer stage_order, label, data
from draws_cases where kind='ranking';
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select stage_id,pg_temp.d(10),pg_temp.d(220),stage_order,label,'round_robin',
 jsonb_build_object('format','round_robin','pointsToWin',13,'groupCount',1,'allowDraws',coalesce((data->>'allowDraws')::boolean,true),
 'advanceCount',null,'tiebreakRule',data->>'rule','time','{"mode":"timed","minutes":30,"bufferMinutes":5}'::jsonb)
from draws_ranking_fixtures;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.d(10),pg_temp.d(220),f.stage_id,team_id::uuid,1,ord::integer
from draws_ranking_fixtures f cross join lateral jsonb_array_elements_text(f.data->'teams') with ordinality team(team_id,ord);
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,group_no,
 team_a_id,team_b_id,score_a,score_b,court_no,status)
select pg_temp.d(10),pg_temp.d(220),f.stage_id,'rr:g1:r'||ord||':m1',ord::integer,1,
 (m->>'teamAId')::uuid,(m->>'teamBId')::uuid,(m->>'scoreA')::integer,(m->>'scoreB')::integer,1,'done'
from draws_ranking_fixtures f cross join lateral jsonb_array_elements(f.data->'matches') with ordinality item(m,ord);

-- Cross-group cases also get their stored rule/capability before publication.
create temporary table draws_cross_fixtures as
select pg_temp.d(5000 + row_number() over (order by label)::integer) stage_id,
  200 + row_number() over (order by label)::integer stage_order,label,data
from draws_cases where kind='crossGroup';
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select stage_id,pg_temp.d(10),pg_temp.d(220),stage_order,label,'round_robin',
 jsonb_build_object('format','round_robin','pointsToWin',13,'groupCount',2,'advanceCount',1,
   'crossGroupRule','stats-v1','tiebreakRule',data->>'rule',
   'allowDraws',coalesce((data->>'allowDraws')::boolean,true),
   'time','{"mode":"timed","minutes":30,"bufferMinutes":5}'::jsonb)
from draws_cross_fixtures;

-- Optional recorded results use the same nested teamIds as the TS cases.
insert into public.stage_tie_resolutions(tournament_id,stage_id,scope,group_no,team_ids,team_set,method,created_by)
select pg_temp.d(10),f.stage_id,f.scope,f.group_no,
 array(select value::uuid from jsonb_array_elements_text(r->'teamIds')),
 array(select value::uuid from jsonb_array_elements_text(r->'teamIds') order by value),
 r->>'method',pg_temp.d(1)
from (
 -- G4 (P2-3): a one-table stage's record is stored with group_no null, as
 -- record_tie_resolution_v1 writes it (20261009090000:1206-1207).
 select stage_id,data,'group'::text scope,null::integer group_no from draws_ranking_fixtures
 union all select stage_id,data,'cross_group',null from draws_cross_fixtures
) f cross join lateral jsonb_array_elements(coalesce(f.data->'resolutions','[]'::jsonb)) r;

set local session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id=pg_temp.d(10);
set local session_replication_role=origin;

set local role authenticated;
select is(pg_temp.correct(1)->>'ok','true','(1) timed final-only draw accepted by correct_match_score_v2');
select is(pg_temp.correct(2)->>'ok','true','(1) ends final-only draw accepted by correct_match_score_v2');
reset role;
select ok(status='done' and score_a=2 and score_b=2 and end_scores is null,
 '(1) final-only draw is stored done with null end_scores: '||stage_id)
from public.matches where id in (pg_temp.d(1001),pg_temp.d(1002));
select ok(not private.atomic_score_state_valid_v2('ends',13,4,2,2,'[[2,0],[0,2]]','done',false,true),
 '(2) legacy array draw before endsLimit rejected');
select ok(private.atomic_score_state_valid_v2('ends',13,4,2,2,'[[1,0],[0,1],[1,0],[0,1]]','done',false,true),
 '(2) legacy array draw at endsLimit accepted');
set local role authenticated;
select is(pg_temp.correct(2,'[[2,0],[0,2]]')->>'code','invalid_payload','(2) RPC rejects short legacy array draw');
select is(pg_temp.correct(n)->>'code','invalid_payload','(3) RPC rejects draw in format case '||n)
from generate_series(3,5) n;
reset role;
select throws_ok(format('update public.matches set status=''done'',score_a=2,score_b=2 where id=%L',pg_temp.d(1000+n)),
 '23514','matches_no_draw','(3) direct UPDATE guard rejects format case '||n) from generate_series(3,5) n;
select throws_ok(format('insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,score_a,score_b,status) values(%L,%L,%L,''guard-insert'',1,2,2,''done'')',
 pg_temp.d(10),pg_temp.d(203),pg_temp.d(303)), '23514','matches_no_draw','(3) direct INSERT guard rejects disallowed RR');
select ok(not private.stage_allows_draws_v1('swiss','{"allowDraws":true}')
 and not private.stage_allows_draws_v1('round_robin','{}')
 and private.stage_allows_draws_v1('round_robin','{"allowDraws":true,"time":{"mode":"open"}}'),
 'stored draw capability depends only on RR + allowDraws, including a later time-mode change');

create temporary table draw_ranking as select private.score_stage_ranking_v1(pg_temp.d(320),null,null,null,null,null) r;
select is((select r->>'ok' from draw_ranking),'true','(4) draw leaves full stage ranking complete');
select is(
 (select jsonb_agg((jsonb_build_object('teamId',line->'team_id','rank',line->'rank',
   'won',line->'won') || case when coalesce((f.data->>'allowDraws')::boolean,true)
     then jsonb_build_object('drawn',line->'drawn','points',line->'points') else '{}'::jsonb end) order by (line->>'rank')::integer,line->>'team_id')
  from jsonb_array_elements(private.score_stage_ranking_v1(f.stage_id,null,null,null,null,null)->'ranking') line),
 f.data->'expected','(4) shared ranking: '||f.label)
from draws_ranking_fixtures f order by f.label;
select is(private.atomic_score_stage_plan_v1(pg_temp.d(320),null,null,null,null,null,'{}',true)
 #> '{outcomes,rr:g1:r1:m1}', '{"winner":null,"loser":null,"draw":true}'::jsonb,
 '(4) a valid draw outcome has no winner or loser');
select is(private.score_qualifiers_v1(pg_temp.d(320),(select r->'ranking' from draw_ranking))->>'ok','true',
 '(4) draws do not block automatic qualification');
select is(private.atomic_score_resolve_v1(pg_temp.d(320),pg_temp.d(1101),3,3,null,'done')->>'ok','true',
 '(4) submitted advancement remains resolvable when a source draw changes');

create function pg_temp.draw_rank_case(data jsonb) returns jsonb language plpgsql as $$
begin
 delete from public.stage_tie_resolutions where stage_id=pg_temp.d(320);
 insert into public.stage_tie_resolutions(tournament_id,stage_id,scope,group_no,team_ids,team_set,method,created_by)
 select pg_temp.d(10),pg_temp.d(320),'group',null,  -- G4 (P2-3): one table -> null
   array(select value::uuid from jsonb_array_elements_text(r->'teamIds')),
   array(select value::uuid from jsonb_array_elements_text(r->'teamIds') order by value),
   r->>'method',pg_temp.d(1)
 from jsonb_array_elements(coalesce(data->'resolutions','[]'::jsonb)) r;
 return private.score_rank_block_v2(pg_temp.d(320),1,
   array(select value::uuid from jsonb_array_elements_text(data->'ids')),data->'results',
   data->>'rule',(data->>'step')::integer,coalesce((data->>'allowDraws')::boolean,true));
end;
$$;
select is(pg_temp.draw_rank_case(data),data->'expected','(4) shared rank block: '||label)
from draws_cases where kind='rankBlock' order by label;

create function pg_temp.draw_cross_order(stage_id uuid,data jsonb) returns jsonb language plpgsql as $$
declare remaining jsonb := data->'rows'; result jsonb := '[]'; selected jsonb; answer jsonb;
begin
 while jsonb_array_length(remaining)>0 loop
   answer := private.score_qualifiers_v1(stage_id,remaining);
   if answer->>'ok' is distinct from 'true' then return null; end if;
   selected := answer#>'{qualified,0,team_id}';
   result := result || jsonb_build_array(selected);
   select coalesce(jsonb_agg(r),'[]'::jsonb) into remaining
   from jsonb_array_elements(remaining) r where r->'team_id' is distinct from selected;
 end loop;
 return result;
end;
$$;
select is(pg_temp.draw_cross_order(stage_id,data),data->'expected','(4) shared cross group: '||label)
from draws_cross_fixtures order by label;

-- (5)/(5b) One SQL case table exercises BOTH independent config validators.
create temporary table draw_config_cases(label text,fmt text,cfg jsonb,valid boolean);
insert into draw_config_cases values
 ('RR timed draw + extraEnds 1','round_robin','{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":null,"allowDraws":true,"time":{"mode":"timed","minutes":30,"bufferMinutes":5,"extraEnds":1}}',true),
 ('RR ends draw','round_robin','{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":null,"allowDraws":true,"time":{"mode":"ends","endsLimit":4,"minutesPerEnd":5,"bufferMinutes":5}}',true),
 ('Swiss allowDraws','swiss','{"format":"swiss","pointsToWin":13,"roundCount":1,"advanceCount":null,"allowDraws":true,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}',false),
 ('Elimination allowDraws','single_elim','{"format":"single_elim","pointsToWin":13,"placementScope":2,"advanceCount":null,"allowDraws":true,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}',false),
 ('extraEnds 3','round_robin','{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5,"extraEnds":3}}',false),
 ('ends extraEnds','round_robin','{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":null,"time":{"mode":"ends","endsLimit":4,"minutesPerEnd":5,"bufferMinutes":5,"extraEnds":1}}',false),
 ('RR open draw','round_robin','{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":null,"allowDraws":true,"time":{"mode":"open","minutes":30,"bufferMinutes":5}}',false),
 ('RR open false','round_robin','{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":null,"allowDraws":false,"time":{"mode":"open","minutes":30,"bufferMinutes":5}}',true),
 ('RR nonboolean draw','round_robin','{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":null,"allowDraws":"true","time":{"mode":"timed","minutes":30,"bufferMinutes":5}}',false);
insert into draw_config_cases
select 'extraEnds '||n,'round_robin',jsonb_set(cfg,'{time,extraEnds}',to_jsonb(n)),true
from draw_config_cases cross join (values (0),(2)) x(n) where label='RR timed draw + extraEnds 1';
insert into draw_config_cases select 'Swiss false draw key',fmt,jsonb_set(cfg,'{allowDraws}','false'),false
from draw_config_cases where label='Swiss allowDraws';
insert into draw_config_cases select 'open extraEnds',fmt,jsonb_set(cfg,'{time,mode}','"open"'),false
from draw_config_cases where label='RR timed draw + extraEnds 1';
insert into draw_config_cases select 'fraction extraEnds',fmt,jsonb_set(cfg,'{time,extraEnds}','1.5'),false
from draw_config_cases where label='RR timed draw + extraEnds 1';
select is(private.stage_structure_change_config_valid_v1(fmt,cfg,true,4),valid,'(5b) structure validator: '||label)
from draw_config_cases;

insert into public.divisions(id,tournament_id,name,division_order) values(pg_temp.d(21),pg_temp.d(20),'Settings',1);
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.d(600+n),pg_temp.d(20),pg_temp.d(21),'Config team '||n,n from generate_series(1,4) n;
create function pg_temp.replace_config(p_format text,p_cfg jsonb) returns jsonb language plpgsql as $$
begin
 perform pg_temp.request();
 return public.replace_division_stage_plan_v1(pg_temp.d(20),pg_temp.d(21),
   (select schedule_revision from public.tournaments where id=pg_temp.d(20)),
   jsonb_build_object('version',1,'stages',jsonb_build_array(jsonb_build_object(
     'existing_stage_id',(select id from public.stages where division_id=pg_temp.d(21) limit 1),
     'name','Configured','format',p_format,'config',p_cfg))));
end;
$$;
grant select on draw_config_cases to authenticated;
set local role authenticated;
select is(case when valid then pg_temp.replace_config(fmt,cfg)->>'ok' else pg_temp.replace_config(fmt,cfg)->>'code' end,
 case when valid then 'true' else 'invalid_payload' end,'(5) stage-plan RPC: '||label) from draw_config_cases;
select is(pg_temp.replace_config(fmt,cfg)->>'ok','true','(5) persist the timed draw/extraEnds config')
from draw_config_cases where label='RR timed draw + extraEnds 1';
reset role;
select is((select config from public.stages where division_id=pg_temp.d(21)),
 (select cfg from draw_config_cases where label='RR timed draw + extraEnds 1'),
 '(5) stored config preserves allowDraws=true and time.extraEnds=1 exactly');

-- Separate tournament: stage 1's new keys are revalidated when changing stage 2.
insert into public.divisions(id,tournament_id,name,division_order) values(pg_temp.d(31),pg_temp.d(30),'Chain',1);
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.d(700+n),pg_temp.d(30),pg_temp.d(31),'Chain '||n,n from generate_series(1,4) n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
 (pg_temp.d(32),pg_temp.d(30),pg_temp.d(31),1,'Prior RR','round_robin',
 '{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":2,"allowDraws":true,"time":{"mode":"timed","minutes":30,"bufferMinutes":5,"extraEnds":1}}'),
 (pg_temp.d(33),pg_temp.d(30),pg_temp.d(31),2,'Last','single_elim',
 '{"format":"single_elim","pointsToWin":13,"placementScope":2,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
select pg_temp.request();
set local role authenticated;
select is(public.change_stage_structure(pg_temp.d(30),pg_temp.d(31),pg_temp.d(33),
 (select schedule_revision from public.tournaments where id=pg_temp.d(30)),
 '{"format":"round_robin","config":{"format":"round_robin","pointsToWin":13,"groupCount":1,"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}}')->>'ok',
 'true','(5b) changing stage 2 revalidates prior allowDraws RR stage with extraEnds');
reset role;

select * from finish();
rollback;
