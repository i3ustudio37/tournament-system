-- <runner> supabase/test-fixtures/tiebreak_order_rank_cases.sql supabase/tests/tiebreak_order_146_rank_test.sql
begin;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('14601000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.team(stage uuid, label text) returns uuid language sql immutable strict as $$
  select md5(stage::text || label)::uuid;
$$;

insert into auth.users(id, email) values (pg_temp.id(1), 'order-rank@example.test');
insert into public.tournaments(id, owner_id, name, public_slug)
values (pg_temp.id(2), pg_temp.id(1), 'Order ranking', 'order-ranking-146');

create temporary table cases as
select label, data, row_number() over (order by label)::integer as n,
  data#>>'{config,format}' as format
from tiebreak_order_rank_cases;

insert into public.divisions(id, tournament_id, name, division_order)
select pg_temp.id(100 + n), pg_temp.id(2), label, n from cases;

insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.id(200 + n), pg_temp.id(2), pg_temp.id(100 + n), 1, label, format::public.stage_format,
  '{"advanceCount":null,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'::jsonb || (data->'config') ||
  case when format = 'swiss' then jsonb_build_object('roundCount',
    (select max((m->>'roundNo')::integer) from jsonb_array_elements(data->'matches') as m))
  else '{"groupCount":1}'::jsonb end
from cases;

insert into public.teams(id, tournament_id, division_id, name, team_no)
select pg_temp.team(pg_temp.id(200 + n), entry->>'teamId'), pg_temp.id(2), pg_temp.id(100 + n), entry->>'teamId', pos
from cases cross join lateral jsonb_array_elements(data->'entries') with ordinality as listed(entry,pos);

insert into public.stage_entries(tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select pg_temp.id(2), pg_temp.id(100 + n), pg_temp.id(200 + n), pg_temp.team(pg_temp.id(200 + n), entry->>'teamId'),
  (entry->>'groupNo')::integer, pos
from cases cross join lateral jsonb_array_elements(data->'entries') with ordinality as listed(entry,pos);

insert into public.matches(tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, score_a, score_b, court_no, status)
select pg_temp.id(2), pg_temp.id(100 + n), pg_temp.id(200 + n), m->>'matchKey', (m->>'roundNo')::integer,
  (m->>'groupNo')::integer, pg_temp.team(pg_temp.id(200 + n), m->>'teamAId'),
  pg_temp.team(pg_temp.id(200 + n), m->>'teamBId'), (m->>'scoreA')::integer, (m->>'scoreB')::integer,
  case when m->>'teamBId' is not null then 1 end,
  (case when m->>'teamBId' is null then 'pending' else m->>'status' end)::public.match_status
from cases cross join lateral jsonb_array_elements(data->'matches') as m;

insert into public.stage_tie_resolutions(tournament_id, stage_id, scope, group_no, team_ids, team_set, method, created_by)
select pg_temp.id(2), pg_temp.id(200 + n), 'group', null,
  array(select pg_temp.team(pg_temp.id(200 + n), id) from jsonb_array_elements_text(r->'teamIds') as id),
  array(select pg_temp.team(pg_temp.id(200 + n), id) from jsonb_array_elements_text(r->'teamIds') as id order by 1),
  r->>'method', pg_temp.id(1)
from cases cross join lateral jsonb_array_elements(data->'tieResolutions') as r;

select is(
  (select jsonb_agg(jsonb_build_object('teamId', t.name, 'rank', r->'rank') order by t.name)
   from jsonb_array_elements(private.score_stage_ranking_v1(pg_temp.id(200+n),null,null,null,null,null)->'ranking') as r
   join public.teams t on t.id = (r->>'team_id')::uuid),
  data->'expected', label)
from cases order by n;

-- The 0:0 match gives both teams infinite ratios and exercises every
-- criterion without a split.
with fixture as (
  select array[pg_temp.id(11),pg_temp.id(12)] as ids,
    jsonb_build_array(jsonb_build_object('a',pg_temp.id(11),'b',pg_temp.id(12),'sa',0,'sb',0,'draw',true)) as results
)
select is(private.score_rank_block_auto_v1(pg_temp.id(999), null, ids, results, rule, 0, draws),
  jsonb_build_array(to_jsonb(ids)), label)
from fixture cross join (values
  ('rr-v1:rpr;end=playoff', true, 'C3+ related ratio with zero conceded'),
  ('rr-v1:pr;end=playoff', true, 'C3+ whole-table ratio with zero conceded'),
  ('swiss-v3:pr;end=playoff', false, 'C3+ Swiss ratio with zero conceded'),
  ('rr-v1:rpt.rpr.rpd.rpf.pr.pd.pf;end=lot', true, 'C3+ all seven criteria exhausted')
) checks(rule, draws, label);

-- TS provisional order: A and B each won their only completed game.
-- They have not met each other, so neither full-field difference nor the
-- pre-existing playoff may separate them. C and D are tied for third.
insert into public.divisions(id,tournament_id,name,division_order)
values (pg_temp.id(501),pg_temp.id(2),'Provisional',100);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
values (pg_temp.id(502),pg_temp.id(2),pg_temp.id(501),1,'Provisional','round_robin',
  '{"format":"round_robin","groupCount":2,"pointsToWin":13,"advanceCount":null,
    "time":{"mode":"open","bufferMinutes":0},"tiebreakRule":"rr-v1:rpt.pd;end=playoff"}');
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.id(510+n),pg_temp.id(2),pg_temp.id(501),chr(64+n),n from generate_series(1,4) as n;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
select pg_temp.id(2),pg_temp.id(501),pg_temp.id(502),pg_temp.id(510+n),1,n from generate_series(1,4) as n;
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,group_no,
  team_a_id,team_b_id,score_a,score_b,court_no,status)
select pg_temp.id(2),pg_temp.id(501),pg_temp.id(502),key,round_no,1,
  pg_temp.id(a),pg_temp.id(b),sa,sb,1,status::public.match_status
from (values
  ('rr:g1:r1:m1',1,511,513,13,2,'done'),
  ('rr:g1:r1:m2',1,512,514,13,8,'done'),
  ('rr:g1:r2:m1',2,511,512,null,null,'pending'),
  ('rr:g1:r2:m2',2,513,514,null,null,'pending')
) matches(key,round_no,a,b,sa,sb,status);
insert into public.stage_tie_resolutions(tournament_id,stage_id,scope,group_no,team_ids,team_set,method,created_by)
values (pg_temp.id(2),pg_temp.id(502),'group',1,
  array[pg_temp.id(512),pg_temp.id(511)],array[pg_temp.id(511),pg_temp.id(512)],'playoff',pg_temp.id(1));

select is(private.score_rank_block_auto_v1(pg_temp.id(502), 1,
    array[pg_temp.id(511),pg_temp.id(512),pg_temp.id(513),pg_temp.id(514)],
    private.score_stage_results_v1(pg_temp.id(502)), 'rr-v1:rpt.pd;end=playoff', 0, false),
  jsonb_build_array(jsonb_build_array(pg_temp.id(511),pg_temp.id(512)),jsonb_build_array(pg_temp.id(513),pg_temp.id(514))),
  'C3+ provisional ranking bypasses remaining criteria and recorded playoff');

-- A has the larger margin (13:6 versus 4:1). B has the greater ratio.
create temporary table qualifier_cases as
select * from (values
  (1,'rr-v1:rpr;end=lot',512),
  (2,'rr-v1:pr.rpt;end=playoff',512),
  (3,'rr-v1:rpt.rpd;end=lot',511),
  (4,'rr-v1:;end=lot',511),
  (5,'h2h-ratio-v1',512),
  (6,'ratio-v1',512),
  (7,'h2h-diff-v1',511),
  (8,'diff-v1',511)
) as rules(n, rule, expected);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.id(600+n),pg_temp.id(2),pg_temp.id(501),n+1,rule,'round_robin',
  '{"format":"round_robin","groupCount":2,"pointsToWin":13,"advanceCount":1,
    "crossGroupRule":"stats-v1","time":{"mode":"open","bufferMinutes":0}}'::jsonb ||
  jsonb_build_object('tiebreakRule',rule)
from qualifier_cases;
select is((private.score_qualifiers_v1(pg_temp.id(600+n),jsonb_build_array(
    jsonb_build_object('team_id',pg_temp.id(511),'group',1,'rank',1,'won',1,'played',1,'pf',13,'pa',6),
    jsonb_build_object('team_id',pg_temp.id(512),'group',2,'rank',1,'won',1,'played',1,'pf',4,'pa',1)
  ))#>>'{qualified,0,team_id}')::uuid, pg_temp.id(expected), 'C6 cross-group ratio / ' || rule)
from qualifier_cases order by n;

set local session_replication_role = replica;
update public.tournaments set published_at = now(), is_public = true where id = pg_temp.id(2);
set local session_replication_role = origin;
select set_config('request.jwt.claim.sub', pg_temp.id(1)::text, true);
select set_config('request.jwt.claims', jsonb_build_object('sub',pg_temp.id(1),'role','authenticated')::text, true);
set local role authenticated;
select set_config('private.schedule_revision_markers', '', true);
select is(public.set_stage_group_manual_ranking_v1(pg_temp.id(2),
    (select schedule_revision from public.tournaments where id = pg_temp.id(2)),pg_temp.id(502),1,
    array[pg_temp.id(511),pg_temp.id(512),pg_temp.id(513),pg_temp.id(514)],
    jsonb_build_array(jsonb_build_array(pg_temp.id(511),pg_temp.id(512)),jsonb_build_array(pg_temp.id(513),pg_temp.id(514))))->>'status',
  'ok', 'C3+ manual ranking RPC accepts the TS provisional basis');
reset role;

select * from finish();
rollback;
