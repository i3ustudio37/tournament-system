begin;
select no_plan();

create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config('request.jwt.claims', pg_catalog.jsonb_build_object(
    'sub', p_user_id::text, 'role', 'authenticated')::text, true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;

create function pg_temp.score_payload(p_match_id uuid, p_a integer, p_b integer, p_status text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'target', pg_catalog.jsonb_build_object(
      'expected', pg_catalog.jsonb_build_object(
        'id', match.id, 'tournament_id', match.tournament_id,
        'division_id', match.division_id, 'stage_id', match.stage_id,
        'match_key', match.match_key, 'team_a_id', match.team_a_id,
        'team_b_id', match.team_b_id, 'score_a', match.score_a,
        'score_b', match.score_b, 'end_scores', match.end_scores,
        'status', match.status),
      'next', pg_catalog.jsonb_build_object(
        'score_a', p_a, 'score_b', p_b, 'end_scores', null,
        'status', p_status)))
  from public.matches as match where match.id = p_match_id;
$$;
revoke execute on function pg_temp.score_payload(uuid,integer,integer,text) from public;
grant execute on function pg_temp.score_payload(uuid,integer,integer,text) to authenticated;

select ok(
  pg_catalog.has_function_privilege(
    'authenticated', 'public.correct_match_score_v1(uuid,bigint,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege(
    'anon', 'public.correct_match_score_v1(uuid,bigint,jsonb)', 'EXECUTE')
  and not pg_catalog.has_function_privilege(
    'service_role', 'public.correct_match_score_v1(uuid,bigint,jsonb)', 'EXECUTE')
  and not exists (
    select 1
    from pg_catalog.pg_proc as procedure
    cross join lateral pg_catalog.aclexplode(
      coalesce(
        procedure.proacl,
        pg_catalog.acldefault('f', procedure.proowner)
      )
    ) as privilege
    where procedure.oid =
      'public.correct_match_score_v1(uuid,bigint,jsonb)'::pg_catalog.regprocedure
      and privilege.grantee = 0
      and privilege.privilege_type = 'EXECUTE'
  ),
  'the v1 RPC exposes only authenticated EXECUTE'
);

select ok(
  procedure.provolatile = 'v'
  and procedure.prosecdef
  and (
    select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
    from pg_catalog.pg_options_to_table(
      coalesce(procedure.proconfig, array[]::text[]))
    where option_name = 'search_path'
  ),
  'the exact RPC is VOLATILE SECURITY DEFINER with one empty search_path'
)
from pg_catalog.pg_proc as procedure
where procedure.oid = 'public.correct_match_score_v1(uuid,bigint,jsonb)'::pg_catalog.regprocedure;

select ok(
  not pg_catalog.has_function_privilege(
    'authenticated', 'private.atomic_score_graph_v1(uuid)', 'EXECUTE')
  and not pg_catalog.has_function_privilege(
    'anon', 'private.atomic_score_graph_v1(uuid)', 'EXECUTE')
  and not pg_catalog.has_function_privilege(
    'service_role', 'private.atomic_score_graph_v1(uuid)', 'EXECUTE')
  and not pg_catalog.has_function_privilege(
    'authenticated', 'private.atomic_score_state_valid_v1(text,integer,integer,integer,integer,jsonb,public.match_status,boolean)', 'EXECUTE')
  and not pg_catalog.has_function_privilege(
    'authenticated', 'private.atomic_score_resolve_v1(uuid,uuid,integer,integer,jsonb,public.match_status)', 'EXECUTE')
  and not pg_catalog.has_function_privilege(
    'anon', 'private.atomic_score_resolve_v1(uuid,uuid,integer,integer,jsonb,public.match_status)', 'EXECUTE')
  and not pg_catalog.has_function_privilege(
    'service_role', 'private.atomic_score_resolve_v1(uuid,uuid,integer,integer,jsonb,public.match_status)', 'EXECUTE'),
  'private score validator, graph, and resolver helpers have no external EXECUTE'
);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000a001', 'atomic-owner@example.test'),
  ('00000000-0000-4000-8000-00000000a002', 'atomic-intruder@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-00000000a001', '00000000-0000-4000-8000-00000000a001', 'Atomic scores', 'atomic-scores'),
  ('10000000-0000-4000-8000-00000000a002', '00000000-0000-4000-8000-00000000a001', 'Bad graph', 'atomic-bad-graph');
insert into public.divisions (id,tournament_id,name,division_order) values
  ('20000000-0000-4000-8000-00000000a001','10000000-0000-4000-8000-00000000a001','Open',1),
  ('20000000-0000-4000-8000-00000000a002','10000000-0000-4000-8000-00000000a002','Open',1);
insert into public.teams (id,tournament_id,division_id,name,team_no) values
  ('60000000-0000-4000-8000-00000000a001','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','A',1),
  ('60000000-0000-4000-8000-00000000a002','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','B',2),
  ('60000000-0000-4000-8000-00000000a003','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','C',3),
  ('60000000-0000-4000-8000-00000000a004','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','D',4),
  ('60000000-0000-4000-8000-00000000a011','10000000-0000-4000-8000-00000000a002','20000000-0000-4000-8000-00000000a002','X',1),
  ('60000000-0000-4000-8000-00000000a012','10000000-0000-4000-8000-00000000a002','20000000-0000-4000-8000-00000000a002','Y',2);
insert into public.stages (id,tournament_id,division_id,stage_order,name,format,config) values
  ('50000000-0000-4000-8000-00000000a001','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001',1,'Round robin','round_robin',
   '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000a002','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001',2,'Final','single_elim',
   '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000a003','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001',3,'Ragged final','single_elim',
   '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000a004','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001',4,'Ends scores','round_robin',
   '{"format":"round_robin","pointsToWin":13,"time":{"mode":"ends","endsLimit":3,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000a012','10000000-0000-4000-8000-00000000a002','20000000-0000-4000-8000-00000000a002',1,'Malformed','single_elim',
   '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.matches (
  id,tournament_id,division_id,stage_id,match_key,round_no,
  team_a_id,team_b_id,court_no,scheduled_at,status
) values
  ('70000000-0000-4000-8000-00000000a001','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a001','rr:g1:r1:m1',1,
   '60000000-0000-4000-8000-00000000a001','60000000-0000-4000-8000-00000000a002',1,'2026-08-30 09:00+08','pending'),
  ('70000000-0000-4000-8000-00000000a002','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a002','se:r1:m1',1,
   '60000000-0000-4000-8000-00000000a001','60000000-0000-4000-8000-00000000a002',1,'2026-08-30 10:00+08','pending'),
  ('70000000-0000-4000-8000-00000000a003','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a002','se:r1:m2',1,
   '60000000-0000-4000-8000-00000000a003','60000000-0000-4000-8000-00000000a004',2,'2026-08-30 10:00+08','pending'),
  ('70000000-0000-4000-8000-00000000a004','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a002','se:r2:m1',2,
   null,null,1,'2026-08-30 11:00+08','pending'),
  ('70000000-0000-4000-8000-00000000a020','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a003','se:r1:m1',1,
   '60000000-0000-4000-8000-00000000a001','60000000-0000-4000-8000-00000000a002',3,'2026-08-30 12:00+08','pending'),
  ('70000000-0000-4000-8000-00000000a021','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a003','se:r1:m2',1,
   null,null,null,null,'pending'),
  ('70000000-0000-4000-8000-00000000a022','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a003','se:r1:m3',1,
   '60000000-0000-4000-8000-00000000a003',null,null,null,'pending'),
  ('70000000-0000-4000-8000-00000000a023','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a003','se:r1:m4',1,
   '60000000-0000-4000-8000-00000000a003','60000000-0000-4000-8000-00000000a004',4,'2026-08-30 12:00+08','pending'),
  ('70000000-0000-4000-8000-00000000a024','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a003','se:r2:m1',2,
   null,null,null,null,'pending'),
  ('70000000-0000-4000-8000-00000000a025','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a003','se:r2:m2',2,
   null,null,null,null,'pending'),
  ('70000000-0000-4000-8000-00000000a026','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a003','se:r3:m1',3,
   null,null,null,null,'pending'),
  ('70000000-0000-4000-8000-00000000a012','10000000-0000-4000-8000-00000000a002','20000000-0000-4000-8000-00000000a002','50000000-0000-4000-8000-00000000a012','se:r1:m1',1,
   '60000000-0000-4000-8000-00000000a011','60000000-0000-4000-8000-00000000a012',1,'2026-08-30 09:00+08','pending'),
  ('70000000-0000-4000-8000-00000000a013','10000000-0000-4000-8000-00000000a002','20000000-0000-4000-8000-00000000a002','50000000-0000-4000-8000-00000000a012','se:r2:m1',2,
   null,null,1,'2026-08-30 10:00+08','pending');

insert into public.matches (
  id,tournament_id,division_id,stage_id,match_key,round_no,
  team_a_id,team_b_id,court_no,scheduled_at,score_a,score_b,end_scores,status
) values
  ('70000000-0000-4000-8000-00000000a030','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a004','rr:g1:r1:m1',1,
   '60000000-0000-4000-8000-00000000a001','60000000-0000-4000-8000-00000000a002',5,'2026-08-30 13:00+08',null,null,null,'pending'),
  ('70000000-0000-4000-8000-00000000a031','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a004','rr:g1:r1:m2',1,
   '60000000-0000-4000-8000-00000000a003','60000000-0000-4000-8000-00000000a004',6,'2026-08-30 13:00+08',12,6,'[[6,0],[0,3],[0,3],[6,0]]','done');

-- S11a-2: scores can only be recorded once a tournament is published.
-- Publish both fixture tournaments without firing publication triggers.
set session_replication_role = replica;
update public.tournaments set published_at = pg_catalog.now(), is_public = true
where id in ('10000000-0000-4000-8000-00000000a001','10000000-0000-4000-8000-00000000a002');
set session_replication_role = origin;

-- Ends mode accepts the product's final-score-only state while retaining the
-- same playing/done tie semantics as every other scoring mode.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000a001',
    (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a001'),
    pg_temp.score_payload('70000000-0000-4000-8000-00000000a030',7,7,'done')) ->> 'code',
  'invalid_payload', 'ends final-score-only rejects a tied done state');
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000a001',
    (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a001'),
    pg_temp.score_payload('70000000-0000-4000-8000-00000000a030',7,7,'playing')) ->> 'code',
  'applied', 'ends final-score-only accepts a tied playing state');
reset role;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000a001',
    (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a001'),
    pg_temp.score_payload('70000000-0000-4000-8000-00000000a030',13,7,'done')) ->> 'code',
  'applied', 'ends final-score-only atomically applies a completed result');
reset role;
select is(
  (select pg_catalog.jsonb_build_object(
    'score_a', score_a, 'score_b', score_b,
    'end_scores', end_scores, 'status', status)
   from public.matches where id='70000000-0000-4000-8000-00000000a030'),
  '{"score_a":13,"score_b":7,"end_scores":null,"status":"done"}'::jsonb,
  'ends final-score-only commits totals, SQL NULL end scores, and done together');

-- A historical legacy array remains a valid expected state and can be
-- corrected through the same v1 payload to the new final-score-only shape.
select is(
  (select pg_catalog.jsonb_build_object(
    'score_a', score_a, 'score_b', score_b,
    'end_scores', end_scores, 'status', status)
   from public.matches where id='70000000-0000-4000-8000-00000000a031'),
  '{"score_a":12,"score_b":6,"end_scores":[[6,0],[0,3],[0,3],[6,0]],"status":"done"}'::jsonb,
  'the legacy ends row is present before correction');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000a001',
    (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a001'),
    pg_temp.score_payload('70000000-0000-4000-8000-00000000a031',13,6,'done')) ->> 'code',
  'applied', 'a valid legacy array expected state can be corrected to final-score-only');
reset role;
select is(
  (select pg_catalog.jsonb_build_object(
    'score_a', score_a, 'score_b', score_b,
    'end_scores', end_scores, 'status', status)
   from public.matches where id='70000000-0000-4000-8000-00000000a031'),
  '{"score_a":13,"score_b":6,"end_scores":null,"status":"done"}'::jsonb,
  'legacy ends correction commits SQL NULL end scores atomically');

-- Foreign and nonexistent tournament IDs are indistinguishable and mutate no state.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a002');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000a001', 0,
    pg_temp.score_payload('70000000-0000-4000-8000-00000000a001',13,7,'done')) ->> 'code',
  'not_owner', 'a non-owner gets the generic owner failure before locking');
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000afff', 0,
    pg_catalog.jsonb_set(
      pg_temp.score_payload('70000000-0000-4000-8000-00000000a001',13,7,'done'),
      '{target,expected,tournament_id}',
      '"10000000-0000-4000-8000-00000000afff"'::jsonb)),
  '{"ok": false, "code": "not_owner", "version": 1}'::jsonb,
  'a nonexistent tournament has the same closed owner response');
reset role;

-- A stored one-team/no-placement shape is a bye only when its absent side has
-- no graph source. An unresolved feed must not be promoted as a walkover.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000a001',
    (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a001'),
    pg_temp.score_payload('70000000-0000-4000-8000-00000000a020',13,7,'done')) ->> 'code',
  'applied', 'a ragged bracket correction is applied');
reset role;
select is((select team_a_id::text from public.matches where id='70000000-0000-4000-8000-00000000a024'),
  '60000000-0000-4000-8000-00000000a001', 'a graph-pruned bye receives the resolved side');
select is((select team_a_id::text from public.matches where id='70000000-0000-4000-8000-00000000a026'),
  '60000000-0000-4000-8000-00000000a001', 'the graph-pruned bye still advances its winner');
select is((select team_a_id::text from public.matches where id='70000000-0000-4000-8000-00000000a025'),
  '60000000-0000-4000-8000-00000000a003', 'a literal bye still resolves its downstream feed');
select is((select team_b_id::text from public.matches where id='70000000-0000-4000-8000-00000000a026'),
  null::text, 'a present team plus unresolved feed produces no winner and does not advance');

-- Closed payload and stale revision are negative +0 paths.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000a001',
    (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a001'),
    pg_temp.score_payload('70000000-0000-4000-8000-00000000a001',13,7,'done') || '{"extra":true}') ->> 'code',
  'invalid_payload', 'unknown root keys fail closed');
reset role;

-- Snapshot every current column through the authenticated owner seam. The
-- ordered array makes the complete match set deterministic while retaining
-- SQL NULL fields as JSON null and JSON values such as [] as their own values.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001');
set local role authenticated;
select is(current_user::text, 'authenticated',
  'the stale call executes as authenticated');
select is(auth.uid(), '00000000-0000-4000-8000-00000000a001'::uuid,
  'the stale call uses the synthetic owner identity');
select is(
  pg_catalog.current_setting('request.jwt.claims', true)::jsonb ->> 'role',
  'authenticated', 'the stale call carries an authenticated JWT role claim');
create temporary table stale_score_correction_before on commit drop as
select
  tournament_row.schedule_revision as revision,
  pg_catalog.to_jsonb(tournament_row) as tournament_snapshot,
  (
    select pg_catalog.jsonb_agg(
      pg_catalog.to_jsonb(match_row) order by match_row.id
    )
    from public.matches as match_row
    where match_row.tournament_id = tournament_row.id
  ) as matches_snapshot,
  (
    select pg_catalog.count(*)
    from public.matches as match_row
    where match_row.tournament_id = tournament_row.id
  ) as match_count
from public.tournaments as tournament_row
where tournament_row.id = '10000000-0000-4000-8000-00000000a001';
select cmp_ok((select revision from stale_score_correction_before), '>', 0::bigint,
  'the stale test derives a positive live schedule revision');
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000a001',
    (select revision - 1 from stale_score_correction_before),
    pg_temp.score_payload('70000000-0000-4000-8000-00000000a001',13,7,'done')),
  '{"version":1,"ok":false,"code":"stale_revision"}'::jsonb,
  'stale revision returns the exact closed response');
select is(
  (
    select pg_catalog.to_jsonb(tournament_row)
    from public.tournaments as tournament_row
    where tournament_row.id = '10000000-0000-4000-8000-00000000a001'
  ),
  (select tournament_snapshot from stale_score_correction_before),
  'stale revision leaves the complete tournament row unchanged');
select is(
  (
    select pg_catalog.jsonb_agg(
      pg_catalog.to_jsonb(match_row) order by match_row.id
    )
    from public.matches as match_row
    where match_row.tournament_id = '10000000-0000-4000-8000-00000000a001'
  ),
  (select matches_snapshot from stale_score_correction_before),
  'stale revision leaves every complete match row unchanged');
select is(
  (
    select pg_catalog.count(*)
    from public.matches as match_row
    where match_row.tournament_id = '10000000-0000-4000-8000-00000000a001'
  ),
  (select match_count from stale_score_correction_before),
  'stale revision leaves the tournament match count unchanged');
reset role;

-- Round-robin target-only success is one revision and one updated row.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000a001',
    (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a001'),
    pg_temp.score_payload('70000000-0000-4000-8000-00000000a001',13,7,'done')) ->> 'code',
  'applied', 'a valid round-robin score is applied');
reset role;
select is((select status::text from public.matches where id='70000000-0000-4000-8000-00000000a001'), 'done', 'target poststate is committed');

-- A first-round result and participant fill are one all-or-rollback revision.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001');
set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000a001',
    (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a001'),
    pg_temp.score_payload('70000000-0000-4000-8000-00000000a002',13,7,'done')) ->> 'updated_match_count',
  '2', 'target plus one downstream participant update commit together');
reset role;
select is((select team_a_id::text from public.matches where id='70000000-0000-4000-8000-00000000a004'),
  '60000000-0000-4000-8000-00000000a001', 'the DB-authoritative graph filled the final');

-- Complete the other semi, record the final, then prove a winner flip is blocked.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001'); set local role authenticated;
select lives_ok(pg_catalog.format(
  'select public.correct_match_score_v1(%L,(select schedule_revision from public.tournaments where id=%L),%L::jsonb)',
  '10000000-0000-4000-8000-00000000a001','10000000-0000-4000-8000-00000000a001',
  pg_temp.score_payload('70000000-0000-4000-8000-00000000a003',13,6,'done')::text),
  'the second semi resolves the other final slot'); reset role;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001'); set local role authenticated;
select lives_ok(pg_catalog.format(
  'select public.correct_match_score_v1(%L,(select schedule_revision from public.tournaments where id=%L),%L::jsonb)',
  '10000000-0000-4000-8000-00000000a001','10000000-0000-4000-8000-00000000a001',
  pg_temp.score_payload('70000000-0000-4000-8000-00000000a004',3,2,'playing')::text),
  'a final can carry a recorded playing state'); reset role;
-- OPS-SYN-03A: each rejection has a complete owner-visible before-image.
-- This invoker helper intentionally has no SECURITY DEFINER bypass.
create function pg_temp.blocked_snapshot()
returns jsonb language sql stable as $$
  select pg_catalog.jsonb_build_object(
    'tournament', pg_catalog.to_jsonb(t),
    'matches', (select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(m) order by m.id)
      from public.matches m where m.tournament_id=t.id),
    'count', (select pg_catalog.count(*) from public.matches m where m.tournament_id=t.id))
  from public.tournaments t where t.id='10000000-0000-4000-8000-00000000a001';
$$;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001');
set local role authenticated;
select is(current_user::text, 'authenticated', 'blocked playing executes as authenticated');
select is(auth.uid(), '00000000-0000-4000-8000-00000000a001'::uuid,
  'blocked playing uses synthetic owner identity');
select is(current_setting('request.jwt.claims',true)::jsonb ->> 'role',
  'authenticated', 'blocked playing has authenticated JWT role');
select is((select status::text from public.matches where id='70000000-0000-4000-8000-00000000a004'),
  'playing', 'blocked fixture is recorded playing, not completed');
select is((select jsonb_build_array(score_a,score_b) from public.matches where id='70000000-0000-4000-8000-00000000a004'),
  '[3,2]'::jsonb, 'playing fixture has both recorded scores');
create temporary table blocked_revision_before on commit drop as
select schedule_revision from public.tournaments
where id='10000000-0000-4000-8000-00000000a001';
create temporary table blocked_playing_before on commit drop as
select pg_temp.blocked_snapshot() as snapshot;
select is((select (snapshot ->> 'count')::bigint from blocked_playing_before),
  13::bigint, 'playing snapshot contains every tournament match across stages');
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000a001',
    (select schedule_revision from blocked_revision_before),
    pg_temp.score_payload('70000000-0000-4000-8000-00000000a002',7,13,'done')),
  '{"version":1,"ok":false,"code":"blocked_dependency","blocked":[{"stage_id":"50000000-0000-4000-8000-00000000a002","match_key":"se:r2:m1"}]}'::jsonb,
  'recorded playing returns exact closed blocked response with bounded final ref');
select is(pg_temp.blocked_snapshot(), (select snapshot from blocked_playing_before),
  'blocked playing preserves complete tournament and all match rows and count');
reset role;
select is((select score_a from public.matches where id='70000000-0000-4000-8000-00000000a002'),13,'blocked correction leaves target unchanged');
select is(
  (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a001'),
  (select schedule_revision from blocked_revision_before),
  'blocked correction leaves revision unchanged');

-- Finish the downstream through the real owner RPC, then take a NEW snapshot.
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001');
set local role authenticated;
select is(public.correct_match_score_v1(
  '10000000-0000-4000-8000-00000000a001',
  (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a001'),
  pg_temp.score_payload('70000000-0000-4000-8000-00000000a004',13,2,'done')) ->> 'code',
  'applied', 'the downstream final is completed through the real RPC');
reset role;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001');
set local role authenticated;
select is(current_user::text, 'authenticated', 'blocked done executes as authenticated');
select is(auth.uid(), '00000000-0000-4000-8000-00000000a001'::uuid,
  'blocked done uses synthetic owner identity');
select is(current_setting('request.jwt.claims',true)::jsonb ->> 'role',
  'authenticated', 'blocked done has authenticated JWT role');
select is((select status::text from public.matches where id='70000000-0000-4000-8000-00000000a004'),
  'done', 'blocked fixture is a completed downstream');
create temporary table blocked_done_before on commit drop as
select pg_temp.blocked_snapshot() as snapshot;
select is((select (snapshot ->> 'count')::bigint from blocked_done_before),
  13::bigint, 'done snapshot contains every tournament match across stages');
select is(public.correct_match_score_v1(
  '10000000-0000-4000-8000-00000000a001',
  (select (snapshot #>> '{tournament,schedule_revision}')::bigint from blocked_done_before),
  pg_temp.score_payload('70000000-0000-4000-8000-00000000a002',7,13,'done')),
  '{"version":1,"ok":false,"code":"blocked_dependency","blocked":[{"stage_id":"50000000-0000-4000-8000-00000000a002","match_key":"se:r2:m1"}]}'::jsonb,
  'completed downstream returns exact closed blocked response with bounded final ref');
select is(pg_temp.blocked_snapshot(), (select snapshot from blocked_done_before),
  'blocked done preserves complete tournament and all match rows and count');
reset role;

-- Placement scope 4 is part of the same authoritative score graph.  The
-- stable placement key consumes the two semi-final losers, and a recorded
-- placement result blocks an upstream pairing correction exactly like the
-- championship final does.
-- Fixture-only: published settings are locked; add this stage directly.
set local session_replication_role = replica;
insert into public.stages (id,tournament_id,division_id,stage_order,name,format,config) values
  ('50000000-0000-4000-8000-00000000a005','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001',5,'Placement final','single_elim',
   '{"format":"single_elim","placementScope":4,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
set local session_replication_role = origin;
insert into public.matches (
  id,tournament_id,division_id,stage_id,match_key,round_no,
  team_a_id,team_b_id,court_no,scheduled_at,status
) values
  ('70000000-0000-4000-8000-00000000a040','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a005','se:r1:m1',1,
   '60000000-0000-4000-8000-00000000a001','60000000-0000-4000-8000-00000000a002',1,'2026-08-30 14:00+08','pending'),
  ('70000000-0000-4000-8000-00000000a041','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a005','se:r1:m2',1,
   '60000000-0000-4000-8000-00000000a003','60000000-0000-4000-8000-00000000a004',2,'2026-08-30 14:00+08','pending'),
  ('70000000-0000-4000-8000-00000000a042','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a005','se:r2:m1',2,
   null,null,1,'2026-08-30 15:00+08','pending'),
  ('70000000-0000-4000-8000-00000000a043','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a005','pl:p3-4',2,
   null,null,2,'2026-08-30 15:00+08','pending');

select is(
  private.atomic_score_graph_v1('50000000-0000-4000-8000-00000000a005'),
  '{"ok":true,"feeds":{"se:r2:m1":{"a":{"from":"se:r1:m1","kind":"winner"},"b":{"from":"se:r1:m2","kind":"winner"}},"pl:p3-4":{"a":{"from":"se:r1:m1","kind":"loser"},"b":{"from":"se:r1:m2","kind":"loser"}}}}'::jsonb,
  'scope 4 reconstructs the exact placement key and loser feeds');

select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001'); set local role authenticated;
select is(public.correct_match_score_v1(
  '10000000-0000-4000-8000-00000000a001',
  (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a001'),
  pg_temp.score_payload('70000000-0000-4000-8000-00000000a040',13,7,'done')) ->> 'code',
  'applied', 'the first semi propagates its winner and loser atomically'); reset role;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001'); set local role authenticated;
select is(public.correct_match_score_v1(
  '10000000-0000-4000-8000-00000000a001',
  (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a001'),
  pg_temp.score_payload('70000000-0000-4000-8000-00000000a041',13,6,'done')) ->> 'code',
  'applied', 'the second semi completes championship and placement pairings'); reset role;
select is(
  (select pg_catalog.jsonb_build_array(team_a_id,team_b_id) from public.matches where id='70000000-0000-4000-8000-00000000a043'),
  '["60000000-0000-4000-8000-00000000a002","60000000-0000-4000-8000-00000000a004"]'::jsonb,
  'pl:p3-4 receives the two semi-final losers');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001'); set local role authenticated;
select is(public.correct_match_score_v1(
  '10000000-0000-4000-8000-00000000a001',
  (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a001'),
  pg_temp.score_payload('70000000-0000-4000-8000-00000000a043',3,2,'playing')) ->> 'code',
  'applied', 'the placement match can carry a recorded playing state'); reset role;
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001'); set local role authenticated;
select is(public.correct_match_score_v1(
  '10000000-0000-4000-8000-00000000a001',
  (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a001'),
  pg_temp.score_payload('70000000-0000-4000-8000-00000000a040',7,13,'done')),
  '{"version":1,"ok":false,"code":"blocked_dependency","blocked":[{"stage_id":"50000000-0000-4000-8000-00000000a005","match_key":"pl:p3-4"}]}'::jsonb,
  'a recorded placement dependency blocks an upstream winner flip'); reset role;

insert into public.matches (
  id,tournament_id,division_id,stage_id,match_key,round_no,status
) values (
  '70000000-0000-4000-8000-00000000a044','10000000-0000-4000-8000-00000000a001',
  '20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a005',
  'pl:p5-6',3,'pending');
select is(
  private.atomic_score_graph_v1('50000000-0000-4000-8000-00000000a005') -> 'ok',
  'false'::jsonb,
  'scope 4 rejects an extra placement key outside its exact generated set');
delete from public.matches where id='70000000-0000-4000-8000-00000000a044';

-- Simulate a legacy/corrupted row that predates the stage graph guard.  Normal
-- writes cannot create this mismatch anymore, but the atomic resolver must
-- still fail closed if such state is restored from an old backup.
set local session_replication_role = replica;
update public.stages
set config = pg_catalog.jsonb_set(config, '{placementScope}', '8'::jsonb)
where id='50000000-0000-4000-8000-00000000a005';
set local session_replication_role = origin;
select is(
  private.atomic_score_graph_v1('50000000-0000-4000-8000-00000000a005') -> 'ok',
  'false'::jsonb,
  'a placement scope larger than the bracket frontier fails closed');
set local session_replication_role = replica;
update public.stages
set config = pg_catalog.jsonb_set(config, '{placementScope}', '4'::jsonb)
where id='50000000-0000-4000-8000-00000000a005';
set local session_replication_role = origin;

-- A reset grand final still voids GF2 when the winners-bracket champion wins
-- game one; placement feeds resolve independently from losers-bracket losses.
-- Fixture-only: published settings are locked; add this stage directly.
set local session_replication_role = replica;
insert into public.stages (id,tournament_id,division_id,stage_order,name,format,config) values
  ('50000000-0000-4000-8000-00000000a006','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001',6,'Reset placement final','double_elim',
   '{"format":"double_elim","grandFinal":"reset","placementScope":4,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
set local session_replication_role = origin;
insert into public.matches (
  id,tournament_id,division_id,stage_id,match_key,round_no,
  team_a_id,team_b_id,court_no,scheduled_at,score_a,score_b,status,conditional
) values
  ('70000000-0000-4000-8000-00000000a050','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a006','de:wb:r1:m1',1,'60000000-0000-4000-8000-00000000a001','60000000-0000-4000-8000-00000000a002',1,'2026-08-30 16:00+08',13,7,'done',false),
  ('70000000-0000-4000-8000-00000000a051','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a006','de:wb:r1:m2',1,'60000000-0000-4000-8000-00000000a003','60000000-0000-4000-8000-00000000a004',2,'2026-08-30 16:00+08',13,7,'done',false),
  ('70000000-0000-4000-8000-00000000a052','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a006','de:wb:r2:m1',2,'60000000-0000-4000-8000-00000000a001','60000000-0000-4000-8000-00000000a003',1,'2026-08-30 17:00+08',13,7,'done',false),
  ('70000000-0000-4000-8000-00000000a053','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a006','de:lb:r1:m1',2,'60000000-0000-4000-8000-00000000a002','60000000-0000-4000-8000-00000000a004',2,'2026-08-30 17:00+08',13,7,'done',false),
  ('70000000-0000-4000-8000-00000000a054','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a006','de:lb:r2:m1',3,'60000000-0000-4000-8000-00000000a002','60000000-0000-4000-8000-00000000a003',1,'2026-08-30 18:00+08',13,7,'done',false),
  ('70000000-0000-4000-8000-00000000a055','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a006','de:gf:1',4,'60000000-0000-4000-8000-00000000a001','60000000-0000-4000-8000-00000000a002',1,'2026-08-30 19:00+08',null,null,'pending',false),
  ('70000000-0000-4000-8000-00000000a056','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a006','de:gf:2',5,null,null,1,'2026-08-30 20:00+08',null,null,'pending',true),
  ('70000000-0000-4000-8000-00000000a057','10000000-0000-4000-8000-00000000a001','20000000-0000-4000-8000-00000000a001','50000000-0000-4000-8000-00000000a006','pl:p3-4',4,null,null,2,'2026-08-30 19:00+08',null,null,'pending',false);

select is(
  (select pg_catalog.jsonb_build_object('gf2', pg_catalog.jsonb_build_array(value -> 'new_a', value -> 'new_b'))
   from pg_catalog.jsonb_array_elements(private.atomic_score_resolve_v1(
     '50000000-0000-4000-8000-00000000a006','70000000-0000-4000-8000-00000000a055',13,7,null,'done') -> 'rows') as item(value)
   where value ->> 'match_key' = 'de:gf:2'),
  '{"gf2":[null,null]}'::jsonb,
  'generic resolution keeps an unnecessary reset GF2 void');
select is(
  (select pg_catalog.jsonb_build_array(value -> 'new_a', value -> 'new_b')
   from pg_catalog.jsonb_array_elements(private.atomic_score_resolve_v1(
     '50000000-0000-4000-8000-00000000a006','70000000-0000-4000-8000-00000000a055',13,7,null,'done') -> 'rows') as item(value)
   where value ->> 'match_key' = 'pl:p3-4'),
  '["60000000-0000-4000-8000-00000000a003","60000000-0000-4000-8000-00000000a004"]'::jsonb,
  'generic resolution fills placement slots from losers-bracket losses');

select ok(
  procedure.provolatile = 's' and procedure.prosecdef
  and (select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
       from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[]))
       where option_name = 'search_path'),
  'the replaced graph helper remains STABLE SECURITY DEFINER with empty search_path')
from pg_catalog.pg_proc as procedure
where procedure.oid = 'private.atomic_score_graph_v1(uuid)'::pg_catalog.regprocedure;

-- Missing generated rows and malicious components fail before DML under 5s.
set local statement_timeout = '5s';
select pg_temp.begin_request('00000000-0000-4000-8000-00000000a001'); set local role authenticated;
select is(
  public.correct_match_score_v1(
    '10000000-0000-4000-8000-00000000a002',
    (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000a002'),
    pg_temp.score_payload('70000000-0000-4000-8000-00000000a012',13,7,'done')) ->> 'code',
  'unsupported_graph', 'a missing generated key fails closed within the cost bound'); reset role;

select * from finish();
rollback;
