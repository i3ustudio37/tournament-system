begin;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('16305001-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

-- Each request has an isolated stage and revision. Case (h) also has a scored
-- second stage in the same division. Keep all constraints and triggers enabled.
insert into auth.users(id, email) values (pg_temp.id(1), 's5c-score-lock@example.test');
insert into public.tournaments(id, owner_id, name, public_slug)
select pg_temp.id(20+n), pg_temp.id(1), 'S5c ' || n, 's5c-score-lock-' || n
from generate_series(1,21) n;
insert into public.divisions(id, tournament_id, name, division_order)
select pg_temp.id(100+n), pg_temp.id(20+n), 'Open', 1 from generate_series(1,21) n;
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.id(200+n), pg_temp.id(20+n), pg_temp.id(100+n), 1, 'Round robin', 'round_robin',
  '{"format":"round_robin","groupCount":1,"pointsToWin":13,"advanceCount":null,"time":{"mode":"open","minutes":30,"bufferMinutes":0}}'::jsonb
  || case when n=11 then '{}'::jsonb else '{"tiebreakRule":"rr-v1:pr;end=lot"}'::jsonb end
from generate_series(1,21) n;
insert into public.stages(id, tournament_id, division_id, stage_order, name, format, config)
values (pg_temp.id(308), pg_temp.id(28), pg_temp.id(108), 2, 'Other stage', 'round_robin', '{}');
insert into public.teams(id, tournament_id, division_id, name, team_no)
select pg_temp.id(400+n), pg_temp.id(39), pg_temp.id(119), 'Team ' || n, n
from generate_series(1,2) n;
insert into public.matches(tournament_id, division_id, stage_id, match_key, round_no, status, score_a, score_b)
select pg_temp.id(20+n), pg_temp.id(100+n), pg_temp.id(case when n=8 then 308 else 200+n end), 'fixture', 1,
  (case n when 4 then 'playing' when 5 then 'done' else 'pending' end)::public.match_status,
  case n when 2 then null when 3 then 0 when 4 then null when 5 then 13 else 1 end,
  case n when 2 then 1 when 5 then 7 end
from unnest(array[1,2,3,4,5,6,8,9,10,11,12,13,14,15,17,18,19]) n;
insert into public.matches(tournament_id, division_id, stage_id, match_key, round_no, status, end_scores)
values (pg_temp.id(40), pg_temp.id(120), pg_temp.id(220), 'ends-only', 1, 'pending', '[[1,0]]');
insert into public.matches(tournament_id, division_id, stage_id, match_key, round_no, status, actual_started_at)
values (pg_temp.id(41), pg_temp.id(121), pg_temp.id(221), 'started', 1, 'playing', now());
select throws_ok($$insert into public.matches(
    tournament_id, division_id, stage_id, match_key, round_no, status, actual_started_at)
  values (pg_temp.id(41), pg_temp.id(121), pg_temp.id(221), 'invalid-start', 2, 'pending', now())$$,
  '23514', 'new row for relation "matches" violates check constraint "matches_actual_started_requires_start"',
  'pending cannot carry actual_started_at');
update public.tournaments set is_public=true, published_at=now()
where id in (pg_temp.id(35), pg_temp.id(36), pg_temp.id(37));

create function pg_temp.stage_state(n integer) returns jsonb language sql stable as $$
  select jsonb_build_array(s.config, t.schedule_revision)
  from public.stages s join public.tournaments t on t.id=s.tournament_id
  where s.id=pg_temp.id(200+n);
$$;
create temporary table before_write as
select n, pg_temp.stage_state(n) as state from generate_series(1,21) n;

-- This must be the first stage UPDATE, before the trigger is planned as postgres.
-- The stack does not grant service_role these table permissions. Supply only
-- the tested column privileges for this fixture's rolled-back transaction.
grant select (id, config), update (config) on public.stages to service_role;
set local role service_role;
select throws_ok($$update public.stages set config=jsonb_set(config,'{tiebreakRule}','"rr-v1:pd;end=lot"')
  where id=pg_temp.id(213)$$, '55000', 'stage_has_scores', '(p) service_role cannot change a scored stage rule');
reset role;
select throws_ok($$update public.stages set config=jsonb_set(config,'{tiebreakRule}','"rr-v1:pd;end=lot"')
  where id=pg_temp.id(206)$$, '55000', 'stage_has_scores', '(f) postgres cannot change a scored stage rule');
select throws_ok($$update public.stages set config=config-'tiebreakRule' where id=pg_temp.id(212)$$,
  '55000', 'stage_has_scores', '(o) cannot remove the key on a scored round robin without bye scores');
select throws_ok($$update public.stages set config=jsonb_set(config,'{tiebreakRule}','null')
  where id=pg_temp.id(214)$$, '22023', 'invalid stage ranking rule', '(o2) JSON null is rejected by the ranking guard');
select lives_ok($$update public.stages set config=config || '{"pointsToWin":15}' where id=pg_temp.id(218)$$,
  '(m) another config key can change on a scored stage');

create function pg_temp.owner_update(n integer, rule text default null, rename text default null)
returns jsonb language plpgsql volatile as $$
declare
  stage public.stages%rowtype;
  revision bigint;
begin
  perform set_config('private.schedule_revision_markers','',true);
  select * into strict stage from public.stages where id=pg_temp.id(200+n);
  select schedule_revision into strict revision from public.tournaments where id=stage.tournament_id;
  return public.update_stage_v1(stage.tournament_id,stage.division_id,stage.id,revision,
    coalesce(rename,stage.name),stage.format::text,
    case when rule is null then stage.config else jsonb_set(stage.config,'{tiebreakRule}',to_jsonb(rule)) end);
end;
$$;

create function pg_temp.rebuild(clear_first boolean) returns text language plpgsql volatile as $$
declare
  stage public.stages%rowtype;
  revision bigint;
  plan jsonb;
begin
  perform set_config('private.schedule_revision_markers','',true);
  select * into strict stage from public.stages where id=pg_temp.id(219);
  select schedule_revision into strict revision from public.tournaments where id=stage.tournament_id;
  plan := jsonb_build_object('version',1,'stages',jsonb_build_array(jsonb_build_object(
    'existing_stage_id',stage.id,'name',stage.name,'format',stage.format,
    'config',jsonb_set(stage.config,'{tiebreakRule}','"rr-v1:pd;end=lot"'))));
  if clear_first then
    return public.clear_and_replace_division_stage_plan_v1(stage.tournament_id,stage.division_id,revision,plan)->>'code';
  end if;
  return public.replace_division_stage_plan_v1(stage.tournament_id,stage.division_id,revision,plan)->>'code';
end;
$$;

set local "request.jwt.claim.sub" = '16305001-0000-4000-8000-000000000001';
set local role authenticated;
select throws_ok(format('select pg_temp.owner_update(%s,%L)', n, 'rr-v1:pd;end=lot'),
  '55000','stage_has_scores',label)
from (values
  (1,'(a) score_a only'), (2,'(b) score_b only'), (3,'(c) score_a is zero'),
  (4,'(d) playing with empty scores'), (5,'(e) done with final scores'), (11,'(n) add missing key'),
  (21,'playing with an actual start')
) cases(n,label);
select lives_ok($$select pg_temp.owner_update(20,'rr-v1:pr;end=lot','Ends renamed')$$,
  'pending with end scores allows rename with the same rule');
select is((select name from public.stages where id=pg_temp.id(220)), 'Ends renamed',
  'rename persisted rather than returning an RPC rejection');
select throws_ok($$select pg_temp.owner_update(20,'rr-v1:pd;end=lot')$$,
  '55000','stage_has_scores','pending with only end scores locks the rule');
select is(pg_temp.owner_update(7,'rr-v1:pd;end=lot')->>'ok','true','(g) scoreless stage can change rule');
select is(pg_temp.owner_update(8,'rr-v1:pd;end=lot')->>'ok','true','(h) scores in another stage do not lock the target');
select is(pg_temp.owner_update(9,null,'Renamed')->>'ok','true','(i) scored stage can be renamed');
select is(pg_temp.owner_update(10,'rr-v1:pr;end=lot')->>'ok','true','(j) full update can resubmit the same rule');
select throws_ok($$select pg_temp.owner_update(15,'rr-v1:pd;end=lot')$$,
  '55000','tournament_published','(k) published scored stage retains the published error');
select is(pg_temp.owner_update(16,'rr-v1:pd;end=lot')->>'ok','true','(k) published scoreless stage can change rule');
select is(pg_temp.owner_update(17,null,'Renamed')->>'ok','true','(k) published scored stage can be renamed');
select is(pg_temp.rebuild(false),'existing_matches','(q) replace refuses existing matches');
select is(pg_temp.rebuild(true),'event_started','(q) clear-and-replace refuses a scored event');
reset role;

select is(pg_temp.stage_state(before_write.n), state, label || ' config and revision are unchanged')
from before_write join (values
  (1,'(a)'), (2,'(b)'), (3,'(c)'), (4,'(d)'), (5,'(e)'), (6,'(f)'),
  (11,'(n)'), (12,'(o)'), (13,'(p)'), (14,'(o2)'), (15,'(k)'), (19,'(q)'), (21,'actual start')
) cases(n,label) using (n);

select ok(to_regprocedure(signature) is not null, '(l) exists: ' || signature)
from (values ('private.stage_has_scores_v1(uuid)'), ('private.guard_stage_tiebreak_score_lock_v1()')) funcs(signature);
select ok(coalesce((select p.proowner='postgres'::regrole and p.proacl='{postgres=X/postgres}'::aclitem[]
  and p.prosecdef and p.proconfig=array['search_path=""']
  from pg_proc p where p.oid=to_regprocedure(signature)),false), '(l) owner, ACL and definer settings: ' || signature)
from (values ('private.stage_has_scores_v1(uuid)'), ('private.guard_stage_tiebreak_score_lock_v1()')) funcs(signature);
select ok(coalesce(not has_function_privilege(role_name, to_regprocedure(signature), 'EXECUTE'), false),
  '(l) no execute for ' || role_name || ' on ' || signature)
from (values ('private.stage_has_scores_v1(uuid)'), ('private.guard_stage_tiebreak_score_lock_v1()')) funcs(signature)
cross join (values ('anon'), ('authenticated'), ('service_role')) roles(role_name);
select ok(exists (select 1 from pg_proc p where p.oid=to_regprocedure(signature)
    and md5(p.prosrc)=source_md5 and p.provolatile=volatility::"char"),
  '(l) source and volatility: ' || signature)
from (values
  ('private.stage_has_scores_v1(uuid)', '8b03a328bfa9aa07d5ee54b780fb6b7d', 's'),
  ('private.guard_stage_tiebreak_score_lock_v1()', 'df2f14071dec97b515ff4a5eaf45bf6d', 'v')
) funcs(signature,source_md5,volatility);
select ok(coalesce((select t.tgenabled='O' and t.tgtype=19 and t.tgqual is null
    and t.tgfoid=to_regprocedure('private.guard_stage_tiebreak_score_lock_v1()')
  from pg_trigger t where t.tgrelid='public.stages'::regclass and t.tgname='stages_tiebreak_score_lock'),false),
  '(l) enabled BEFORE ROW UPDATE trigger calls the correct function');

select * from finish();
rollback;
