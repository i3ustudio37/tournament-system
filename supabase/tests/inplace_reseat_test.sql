begin;
select no_plan();
-- M48 in-place reseat (plan docs/result-unwind-u2-plan.md §3.1, §5 item 1).
-- Run through supabase/tests/inplace_reseat.sh (M48 applied to the local DB).
-- Cases are numbered as in the plan: 1 A path, 2 B path successes, 3 B path
-- refusals, 4 generic-check refusals, 5 side effects, 6 unstarted receiving
-- stage (M30 behaviour), 7 dry run codes, 8 the revision-bound save,
-- 9 confirm_stage_group_v1 after advancement.
-- Each correction goes through pg_temp.run: dry run at the current revision,
-- then correct_match_score_at_revision_v1 at the dry run's revision, in that
-- order, keeping the state before, after the dry run and after the save.
-- ======================================================================
-- Helpers (all pg_temp; the runner's transaction is always rolled back)
-- ======================================================================
-- Case c, object n -> uuid. Owner is u(0,1), a signed-in stranger u(0,2).
create function pg_temp.u(c integer, n integer) returns uuid language sql immutable as $$
 select ('f48'||lpad(c::text,5,'0')||'-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid; $$;
create function pg_temp.t(c integer) returns uuid language sql immutable as $$ select pg_temp.u(c,1); $$;
create function pg_temp.tm(c integer, i integer) returns uuid language sql immutable as $$
 select case when i is null then null else pg_temp.u(c,100+i) end; $$;
create function pg_temp.request(n integer default 1) returns void language plpgsql as $$
begin
 perform set_config('request.jwt.claim.sub',case when n=0 then '' else pg_temp.u(0,n)::text end,true);
 perform set_config('request.jwt.claims',case when n=0 then '{}' else jsonb_build_object('sub',pg_temp.u(0,n),'role','authenticated')::text end,true);
 perform set_config('private.schedule_revision_markers','',true);
end; $$;
create function pg_temp.rev(c integer) returns bigint language sql stable as $$
 select schedule_revision from public.tournaments where id=pg_temp.t(c); $$;
create function pg_temp.expected(mid uuid) returns jsonb language sql stable as $$
 select jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,
 'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,
 'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status,'actual_started_at',actual_started_at)
 from public.matches where id=mid; $$;
create function pg_temp.payload(mid uuid,a integer,b integer,ends jsonb default null,st text default 'done') returns jsonb
language sql stable as $$
 select jsonb_build_object('version',1,'target',jsonb_build_object('expected',pg_temp.expected(mid),
  'next',jsonb_build_object('score_a',a,'score_b',b,'end_scores',ends,'status',st))); $$;
-- The two new RPCs as the authenticated owner (or user n), claims set by the caller.
create function pg_temp.call_preview(tid uuid,payload jsonb,rev bigint) returns jsonb language plpgsql as $$
declare r jsonb; begin
 set local role authenticated; r:=public.preview_score_advancement_v1(tid,payload,rev); reset role;
 raise notice 'preview: %',r; return r; end; $$;
create function pg_temp.call_save(tid uuid,payload jsonb,rev bigint) returns jsonb language plpgsql as $$
declare r jsonb; begin
 set local role authenticated; r:=public.correct_match_score_at_revision_v1(tid,payload,rev); reset role;
 raise notice 'save: %',r; return r; end; $$;
create function pg_temp.call_v2(tid uuid,payload jsonb) returns jsonb language plpgsql as $$
declare r jsonb; begin
 set local role authenticated; r:=public.correct_match_score_v2(tid,payload); reset role;
 raise notice 'v2: %',r; return r; end; $$;

-- Fixture builders. Everything is written with triggers off and while the
-- tournament is unpublished; pg_temp.publish(c) publishes it.
create function pg_temp.mk(c integer,nteams integer) returns void language plpgsql as $$
begin
 set local session_replication_role=replica;
 insert into public.tournaments(id,owner_id,name,public_slug) values(pg_temp.t(c),pg_temp.u(0,1),'M48 case '||c,'m48-case-'||c);
 insert into public.divisions(id,tournament_id,name,division_order) values(pg_temp.u(c,2),pg_temp.t(c),'Open',1);
 insert into public.teams(id,tournament_id,division_id,name,team_no)
  select pg_temp.tm(c,i),pg_temp.t(c),pg_temp.u(c,2),'T'||i,i from generate_series(1,nteams) i;
 set local session_replication_role=origin;
end; $$;
create function pg_temp.stage(c integer,n integer,ord integer,fmt text,cfg jsonb) returns void language plpgsql as $$
begin
 set local session_replication_role=replica;
 insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
  values(pg_temp.u(c,n),pg_temp.t(c),pg_temp.u(c,2),ord,'S'||ord,fmt::public.stage_format,
   jsonb_build_object('format',fmt,'pointsToWin',13,'time',jsonb_build_object('mode','timed','minutes',30,'bufferMinutes',5))||cfg);
 set local session_replication_role=origin;
end; $$;
create function pg_temp.ent(c integer,sn integer,i integer,grp integer,seed integer) returns void language plpgsql as $$
begin
 set local session_replication_role=replica;
 insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
  values(pg_temp.t(c),pg_temp.u(c,2),pg_temp.u(c,sn),pg_temp.tm(c,i),grp,seed);
 set local session_replication_role=origin;
end; $$;
-- One match: id u(c,n), match_no n. st 'done' needs both scores.
create function pg_temp.m(c integer,n integer,sn integer,k text,rnd integer,grp integer,a integer,b integer,
 sa integer default null,sb integer default null,st text default 'pending',court integer default 1) returns void language plpgsql as $$
begin
 set local session_replication_role=replica;
 insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no,actual_started_at)
  values(pg_temp.u(c,n),pg_temp.t(c),pg_temp.u(c,2),pg_temp.u(c,sn),k,rnd,n,grp,pg_temp.tm(c,a),pg_temp.tm(c,b),sa,sb,st::public.match_status,court,
   case when st='pending' then null else '2026-11-20 10:00+08'::timestamptz end);
 set local session_replication_role=origin;
end; $$;
-- Set a result directly (fixture only).
create function pg_temp.res(c integer,n integer,sa integer,sb integer,st text default 'done') returns void language plpgsql as $$
begin
 set local session_replication_role=replica;
 update public.matches set score_a=sa,score_b=sb,status=st::public.match_status,
  actual_started_at=case when st='pending' then null else coalesce(actual_started_at,'2026-11-20 10:00+08') end
 where id=pg_temp.u(c,n);
 set local session_replication_role=origin;
end; $$;
-- Fill every derived slot of a stage from its results (fixture only).
create function pg_temp.fill(c integer,sn integer) returns void language plpgsql as $$
declare r jsonb; begin
 set local session_replication_role=replica;
 for r in select value from jsonb_array_elements(private.atomic_score_stage_plan_v1(pg_temp.u(c,sn),null,null,null,null,null,'{}',true)->'rows') loop
  update public.matches set team_a_id=(r->>'new_a')::uuid,team_b_id=(r->>'new_b')::uuid
   where id=(r->>'match_id')::uuid and tournament_id=pg_temp.t(c)
   and (team_a_id is distinct from (r->>'new_a')::uuid or team_b_id is distinct from (r->>'new_b')::uuid);
 end loop;
 set local session_replication_role=origin;
end; $$;
-- All pairs of a round-robin group; team p beats team q (p listed first) 13-7
-- unless overridden later with pg_temp.res. Ids u(c,base+k).
create function pg_temp.rr(c integer,sn integer,base integer,grp integer,teams integer[],st text default 'done') returns void language plpgsql as $$
declare k integer:=0; i integer; j integer; begin
 for i in 1..cardinality(teams) loop for j in i+1..cardinality(teams) loop
  k:=k+1;
  perform pg_temp.m(c,base+k,sn,'rr:g'||grp||':r'||k||':m1',k,grp,teams[i],teams[j],
   case when st='done' then 13 end,case when st='done' then 7 end,st);
 end loop; end loop; end; $$;
create function pg_temp.publish(c integer) returns void language plpgsql as $$
begin
 set local session_replication_role=replica;
 update public.tournaments set published_at=now(),is_public=true where id=pg_temp.t(c);
 set local session_replication_role=origin;
end; $$;
create function pg_temp.draw(c integer,sn integer,snap jsonb) returns void language plpgsql as $$
begin
 set local session_replication_role=replica;
 insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,created_by)
  values(pg_temp.t(c),pg_temp.u(c,2),pg_temp.u(c,sn),1,snap,pg_temp.u(0,1));
 set local session_replication_role=origin;
end; $$;
-- A draw-v1 advancement snapshot. q: [[team,group,rank],...]; seeds: team
-- indexes in seed order; fil: [[team,group,rank,order],...] (fill seeds come last).
create function pg_temp.adv(c integer,src_groups integer,bye_rule text,q jsonb,seeds integer[],fmt text,fil jsonb default '[]') returns jsonb
language plpgsql as $$
declare n integer:=cardinality(seeds); size integer:=1; ord integer[]:=array[1]; nxt integer[]; s integer;
 fr jsonb:='[]'; byes jsonb:='[]'; seed_rows jsonb:='[]'; i integer; a integer; b integer; src text; g jsonb; rk jsonb;
begin
 while size<n loop size:=size*2; end loop;
 while cardinality(ord)<size loop nxt:=array[]::integer[];
  foreach s in array ord loop nxt:=nxt||s||(cardinality(ord)*2+1-s); end loop; ord:=nxt; end loop;
 for i in 1..n loop
  select x->1,x->2 into g,rk from jsonb_array_elements(q) x where (x->>0)::integer=seeds[i];
  src:='qualified';
  if g is null then select x->1,x->2 into g,rk from jsonb_array_elements(fil) x where (x->>0)::integer=seeds[i]; src:='fill'; end if;
  seed_rows:=seed_rows||jsonb_build_array(jsonb_build_object('seed',i,'teamId',pg_temp.tm(c,seeds[i]),'group',g,'rank',rk,'source',src));
 end loop;
 for i in 1..size/2 loop
  a:=ord[i*2-1]; b:=ord[i*2];
  fr:=fr||jsonb_build_array(jsonb_build_object('matchKey',case when fmt='single_elim' then 'se:r1:m'||i else 'de:wb:r1:m'||i end,
   'teamAId',case when a<=n then pg_temp.tm(c,seeds[a]) end,'teamBId',case when b<=n then pg_temp.tm(c,seeds[b]) end));
  if a>n then byes:=byes||to_jsonb(pg_temp.tm(c,seeds[b])); elsif b>n then byes:=byes||to_jsonb(pg_temp.tm(c,seeds[a])); end if;
 end loop;
 return jsonb_build_object('version',1,'kind','advancement',
  'method',case when bye_rule='fill-best-next' then 'fill-best-next' else 'draw-v1' end,
  'pairingRule','draw-v1','byeRule',bye_rule,'sourceGroupCount',src_groups,
  'inputTeamIds',(select jsonb_agg(to_jsonb(pg_temp.tm(c,s2)) order by pg_temp.tm(c,s2)) from unnest(seeds) s2),
  'qualified',(select jsonb_agg(jsonb_build_object('teamId',pg_temp.tm(c,(x->>0)::integer),'group',x->1,'rank',x->2)
     order by (x->>1)::integer,(x->>2)::integer,pg_temp.tm(c,(x->>0)::integer)::text) from jsonb_array_elements(q) x),
  'fillers',coalesce((select jsonb_agg(jsonb_build_object('teamId',pg_temp.tm(c,(x->>0)::integer),'group',x->1,'rank',x->2,'order',x->3)
     order by (x->>3)::integer) from jsonb_array_elements(fil) x),'[]'),
  'seeds',seed_rows,'byeTeamIds',byes,'firstRound',fr);
end; $$;
create function pg_temp.entries_json(c integer,sn integer) returns jsonb language sql stable as $$
 select coalesce(jsonb_agg(jsonb_build_object('team_id',team_id,'group_no',group_no,'seed_in_stage',seed_in_stage) order by seed_in_stage,team_id),'[]')
 from public.stage_entries where stage_id=pg_temp.u(c,sn) and tournament_id=pg_temp.t(c); $$;
create function pg_temp.adv_valid(c integer,sn integer) returns boolean language sql stable as $$
 select private.advancement_snapshot_valid_v1(pg_temp.t(c),pg_temp.u(c,sn),pg_temp.entries_json(c,sn),'[]'::jsonb,
  (select snapshot from public.stage_draws where stage_id=pg_temp.u(c,sn) and is_current)); $$;
create function pg_temp.snap(c integer,sn integer) returns jsonb language sql stable as $$
 select snapshot from public.stage_draws where stage_id=pg_temp.u(c,sn) and tournament_id=pg_temp.t(c) and is_current; $$;

-- Everything a write could touch, for one tournament.
create function pg_temp.state(c integer) returns jsonb language sql stable as $$
 select jsonb_build_object(
  'revision',pg_temp.rev(c),
  'matches',(select coalesce(jsonb_agg(to_jsonb(m) order by id),'[]') from public.matches m where tournament_id=pg_temp.t(c)),
  'entries',(select coalesce(jsonb_agg(to_jsonb(e) order by stage_id,team_id),'[]') from public.stage_entries e where tournament_id=pg_temp.t(c)),
  'draws',(select coalesce(jsonb_agg(to_jsonb(d) order by stage_id,version),'[]') from public.stage_draws d where tournament_id=pg_temp.t(c)),
  'audits',(select coalesce(jsonb_agg(to_jsonb(a) order by id),'[]') from public.stage_draw_audits a where tournament_id=pg_temp.t(c)),
  'confirmations',(select coalesce(jsonb_agg(to_jsonb(g) order by stage_id,group_no),'[]') from public.stage_group_confirmations g where tournament_id=pg_temp.t(c)),
  'voids',(select coalesce(jsonb_agg(to_jsonb(v) order by id),'[]') from public.match_score_voids v where tournament_id=pg_temp.t(c)),
  'outbox',(select coalesce(jsonb_agg(to_jsonb(o) order by id),'[]') from public.push_outbox o where tournament_id=pg_temp.t(c)),
  'calls',(select coalesce(jsonb_agg(to_jsonb(k) order by match_id),'[]') from public.match_calls k where tournament_id=pg_temp.t(c)),
  'oplog',(select coalesce(jsonb_agg(to_jsonb(l) order by id),'[]') from public.operation_log l where tournament_id=pg_temp.t(c))); $$;
-- Every started or scored match of the stages after the source (receiving
-- and later), every column.
create function pg_temp.started(c integer) returns jsonb language sql stable as $$
 select coalesce(jsonb_agg(to_jsonb(m) order by m.id),'[]') from public.matches m
 join public.stages s on s.id=m.stage_id
 where m.tournament_id=pg_temp.t(c) and s.stage_order>1
  and (m.score_a is not null or m.score_b is not null or m.end_scores is not null or m.status<>'pending' or m.actual_started_at is not null); $$;
create function pg_temp.started_now(c integer,before jsonb) returns jsonb language sql stable as $$
 select coalesce(jsonb_agg(to_jsonb(m) order by m.id),'[]') from public.matches m
 where m.id in (select (x->>'id')::uuid from jsonb_array_elements(before) x); $$;
-- Receiving seats whose team changed between two entry lists.
create function pg_temp.seat_changes(c integer,sn integer,before jsonb,after jsonb) returns jsonb language sql stable as $$
 select coalesce(jsonb_agg(jsonb_build_object('out_team_id',b->>'team_id','in_team_id',a->>'team_id',
   'seed_in_stage',(b->>'seed_in_stage')::integer,'group_no',(b->>'group_no')::integer) order by (b->>'seed_in_stage')::integer,(b->>'group_no')::integer),'[]')
 from jsonb_array_elements(before) b join jsonb_array_elements(after) a
  on a->'seed_in_stage'=b->'seed_in_stage' and a->'group_no' is not distinct from b->'group_no'
 where b->>'stage_id'=pg_temp.u(c,sn)::text and a->>'stage_id'=pg_temp.u(c,sn)::text and a->>'team_id'<>b->>'team_id'; $$;

-- One correction: dry run, then the revision-bound save with the dry run's
-- revision. Results are kept per case.
create temporary table run(c integer primary key,before jsonb,started jsonb,preview jsonb,after_preview jsonb,
 marker_before text,marker_after text,save jsonb,after jsonb,started_after jsonb);
create function pg_temp.run(c integer,mn integer,a integer,b integer,ends jsonb default null,st text default 'done') returns jsonb language plpgsql as $$
declare p jsonb; s jsonb; pl jsonb; mb text; ma text; bf jsonb; sb jsonb; ap jsonb; begin
 perform pg_temp.request(1);
 bf:=pg_temp.state(c); sb:=pg_temp.started(c);
 pl:=pg_temp.payload(pg_temp.u(c,mn),a,b,ends,st);
 mb:=current_setting('private.schedule_revision_markers',true);
 p:=pg_temp.call_preview(pg_temp.t(c),pl,pg_temp.rev(c));
 ma:=current_setting('private.schedule_revision_markers',true);
 ap:=pg_temp.state(c);
 s:=pg_temp.call_save(pg_temp.t(c),pl,coalesce((p->>'revision')::bigint,pg_temp.rev(c)));
 insert into run values(c,bf,sb,p,ap,mb,ma,s,pg_temp.state(c),pg_temp.started_now(c,sb));
 return s; end; $$;
create function pg_temp.r(c integer) returns run language sql stable as $$ select * from run where run.c=$1; $$;
-- The dry run agrees with the save that followed it.
create function pg_temp.agree(c integer,sn integer default 202) returns boolean language sql stable as $$
 select case x.save->>'code'
  when 'applied' then x.preview->'ok'='true'::jsonb and x.preview->'blocked'='[]'::jsonb
   and x.preview->'swaps'=pg_temp.seat_changes(c,sn,x.before->'entries',x.after->'entries')
   and (x.preview->'relabeled'='true'::jsonb)=((x.before->'draws')<>(x.after->'draws') and x.preview->'swaps'='[]'::jsonb)
  when 'blocked_dependency' then x.preview->'ok'='true'::jsonb
   and (select jsonb_agg(jsonb_build_object('stage_id',e->>'stage_id','match_key',e->>'match_key') order by o)
     from jsonb_array_elements(x.preview->'blocked') with ordinality y(e,o))=x.save->'blocked'
   and (x.preview->'truncated'='false'::jsonb or jsonb_array_length(x.save->'blocked')=8)
  else x.preview->'ok'='false'::jsonb and x.preview->>'code'=x.save->>'code' end
 from run x where x.c=$1; $$;
-- Receiving-stage entries without the row id (a relabel rewrites the rows).
create function pg_temp.seats(st jsonb,c integer,sn integer default 202) returns jsonb language sql stable as $$
 select coalesce(jsonb_agg(jsonb_build_array(e->'seed_in_stage',e->'group_no',e->'team_id') order by (e->>'seed_in_stage')::integer),'[]')
 from jsonb_array_elements(st->'entries') e where e->>'stage_id'=pg_temp.u(c,sn)::text; $$;
create function pg_temp.blocked_keys(c integer) returns text[] language sql stable as $$
 select coalesce(array_agg(e->>'match_key' order by e->>'stage_id',e->>'match_key'),array[]::text[])
 from run x,jsonb_array_elements(x.save->'blocked') e where x.c=$1; $$;
-- Teams of a receiving match, as team indexes ("i-j", 0 for null).
create function pg_temp.pair(c integer,n integer) returns text language sql stable as $$
 select coalesce(right(team_a_id::text,3)::integer-100,0)||'-'||coalesce(right(team_b_id::text,3)::integer-100,0)
 from public.matches where id=pg_temp.u(c,n); $$;
create function pg_temp.seat(c integer,sn integer,seed integer) returns integer language sql stable as $$
 select right(team_id::text,3)::integer-100 from public.stage_entries where stage_id=pg_temp.u(c,sn) and seed_in_stage=seed; $$;
create function pg_temp.roster(c integer,sn integer) returns integer[] language sql stable as $$
 select array_agg(right(team_id::text,3)::integer-100 order by right(team_id::text,3)::integer) from public.stage_entries where stage_id=pg_temp.u(c,sn); $$;
create function pg_temp.qualifiers(c integer,sn integer default 201) returns integer[] language sql as $$
 select array_agg(right(q->>'team_id',3)::integer-100 order by right(q->>'team_id',3)::integer)
 from jsonb_array_elements(private.score_qualifiers_v1(pg_temp.u(c,sn),private.score_stage_ranking_v1(pg_temp.u(c,sn),null,null,null,null,null)->'ranking')->'qualified') q; $$;
create function pg_temp.ranks(c integer,grp integer,sn integer default 201) returns text language sql as $$
 select string_agg((right(x->>'team_id',3)::integer-100)::text||':'||(x->>'rank'),' ' order by (x->>'rank')::integer,x->>'team_id')
 from jsonb_array_elements(private.score_stage_ranking_v1(pg_temp.u(c,sn),null,null,null,null,null)->'ranking') x
 where (x->>'group')::integer is not distinct from grp; $$;

insert into auth.users(id,email) values(pg_temp.u(0,1),'m48-owner@example.test'),(pg_temp.u(0,2),'m48-other@example.test');

-- Common checks of one run: the dry run wrote nothing (every table of the
-- tournament, revision and the nesting marker), agrees with the save that
-- followed, and every started/scored match after the source stage kept every
-- column.
create function pg_temp.common(c integer,label text) returns setof text language sql as $$
 select ok((select x.after_preview=x.before and x.marker_before is not distinct from x.marker_after from run x where x.c=$1),
   label||': the dry run writes nothing and leaves the nesting marker')
 union all select ok(pg_temp.agree($1),label||': the dry run agrees with the save')
 union all select ok((select x.started_after=x.started from run x where x.c=$1),
   label||': every started or scored later-stage match keeps every column');
$$;
create function pg_temp.nowrite(c integer,label text) returns setof text language sql as $$
 select ok((select x.after=x.before from run x where x.c=$1),label||': nothing is written and the revision is unchanged');
$$;
create function pg_temp.has_started(c integer) returns boolean language sql stable as $$
 select (select jsonb_array_length(x.started) from run x where x.c=$1)>0; $$;

-- Source: round robin, 2 groups of 3, advance 4 (h2h-ratio-v1). Group 1 is
-- 1>2>3, group 2 is 4>5>6 (13-7 each). Correcting 5-6 (u(c,313)) to 7-13 puts 6
-- in and 5 out at group 2 rank 2.
create function pg_temp.src(c integer,nteams integer default 6,cfg jsonb default '{}') returns void language plpgsql as $$
begin
 perform pg_temp.mk(c,nteams);
 perform pg_temp.stage(c,201,1,'round_robin','{"groupCount":2,"advanceCount":4,"tiebreakRule":"h2h-ratio-v1"}'::jsonb||cfg);
 perform pg_temp.ent(c,201,i,(i-1)/3+1,i) from generate_series(1,6) i;
 perform pg_temp.rr(c,201,300,1,array[1,2,3]);
 perform pg_temp.rr(c,201,310,2,array[4,5,6]);
end; $$;
-- Receiving stages, seeds [1,4,2,5]. Team 5 (the team swapped out) is in
-- match u(c,401) in every format below.
create function pg_temp.rcv_se(c integer,cfg jsonb default '{}') returns void language plpgsql as $$
begin
 perform pg_temp.stage(c,202,2,'single_elim','{"placementScope":2}'::jsonb||cfg);
 perform pg_temp.ent(c,202,s.t,null,s.n::integer) from unnest(array[1,4,2,5]) with ordinality s(t,n);
 perform pg_temp.m(c,401,202,'se:r1:m1',1,null,1,5);
 perform pg_temp.m(c,402,202,'se:r1:m2',1,null,4,2);
 perform pg_temp.m(c,403,202,'se:r2:m1',2,null,null,null);
end; $$;
create function pg_temp.rcv_de(c integer,cfg jsonb default '{}') returns void language plpgsql as $$
begin
 perform pg_temp.stage(c,202,2,'double_elim','{"placementScope":2,"grandFinal":"single"}'::jsonb||cfg);
 perform pg_temp.ent(c,202,s.t,null,s.n::integer) from unnest(array[1,4,2,5]) with ordinality s(t,n);
 perform pg_temp.m(c,401,202,'de:wb:r1:m1',1,null,1,5);
 perform pg_temp.m(c,402,202,'de:wb:r1:m2',1,null,4,2);
 perform pg_temp.m(c,403,202,'de:wb:r2:m1',2,null,null,null);
 perform pg_temp.m(c,404,202,'de:lb:r1:m1',2,null,null,null);
 perform pg_temp.m(c,405,202,'de:lb:r2:m1',3,null,null,null);
 perform pg_temp.m(c,406,202,'de:gf:1',4,null,null,null);
end; $$;
-- Round robin, one group: 401 1-4, 402 1-2, 403 1-5, 404 4-2, 405 4-5, 406 2-5.
create function pg_temp.rcv_rr(c integer,cfg jsonb default '{}') returns void language plpgsql as $$
begin
 perform pg_temp.stage(c,202,2,'round_robin','{"groupCount":1}'::jsonb||cfg);
 perform pg_temp.ent(c,202,s.t,1,s.n::integer) from unnest(array[1,4,2,5]) with ordinality s(t,n);
 perform pg_temp.rr(c,202,400,1,array[1,4,2,5],'pending');
end; $$;
-- Swiss: 401 2-5 (round 1), 402 1-4 (round 1).
create function pg_temp.rcv_sw(c integer,cfg jsonb default '{}') returns void language plpgsql as $$
begin
 perform pg_temp.stage(c,202,2,'swiss','{"roundCount":3}'::jsonb||cfg);
 perform pg_temp.ent(c,202,s.t,null,s.n::integer) from unnest(array[1,4,2,5]) with ordinality s(t,n);
 perform pg_temp.m(c,401,202,'swiss:r1:m2',1,null,2,5);
 perform pg_temp.m(c,402,202,'swiss:r1:m1',1,null,1,4);
end; $$;
-- The standard B-path success assertions for a 5 -> 6 swap at seed 4.
create function pg_temp.b_ok(c integer,label text,pair text) returns setof text language sql as $$
 select is((select x.save->>'code' from run x where x.c=$1),'applied',label||': saved')
 union all select is((select x.preview->'swaps' from run x where x.c=$1),
   jsonb_build_array(jsonb_build_object('out_team_id',pg_temp.tm($1,5),'in_team_id',pg_temp.tm($1,6),'seed_in_stage',4,
     'group_no',(select group_no from public.stage_entries where stage_id=pg_temp.u($1,202) and seed_in_stage=4))),label||': the dry run names 5 out, 6 in at seed 4')
 union all select is(pg_temp.seat($1,202,4),6,label||': 6 holds the seed (and group) 5 held')
 union all select is(pg_temp.pair($1,401),pair,label||': 6 takes 5''s place in its unstarted match')
 union all select is(pg_temp.roster($1,202),pg_temp.qualifiers($1),label||': the roster is the corrected qualifier list')
 union all select is((select count(distinct team_id)::integer from public.stage_entries where stage_id=pg_temp.u($1,202)),4,label||': no team twice')
 union all select ok(pg_temp.has_started($1),label||': the receiving stage had started matches')
 union all select is(pg_temp.rev($1),(select (x.before->>'revision')::bigint+1 from run x where x.c=$1),label||': one revision');
$$;

-- ======================================================================
-- 1. A path (advancement snapshot in scope)
-- ======================================================================
-- 3 groups of 3 (advance 6) -> 6-team single elimination, draw-v1, byes to 1
-- and 4 (the M30 reproduction shape). Group 3 is a ratio cycle: 7>8 13-0,
-- 8>9 13-0, 9>7 13-12 -> 7, 8, 9.
create function pg_temp.fx_a(c integer,cycle boolean default true) returns void language plpgsql as $$
begin
 perform pg_temp.mk(c,9);
 perform pg_temp.stage(c,201,1,'round_robin','{"groupCount":3,"advanceCount":6,"tiebreakRule":"h2h-ratio-v1"}');
 perform pg_temp.stage(c,202,2,'single_elim','{"placementScope":2,"pairingRule":"draw-v1","byeRule":"draw"}');
 perform pg_temp.ent(c,201,i,(i-1)/3+1,i) from generate_series(1,9) i;
 perform pg_temp.rr(c,201,300,1,array[1,2,3]);
 perform pg_temp.rr(c,201,310,2,array[4,5,6]);
 perform pg_temp.rr(c,201,320,3,array[7,8,9]);
 if cycle then perform pg_temp.res(c,321,13,0); perform pg_temp.res(c,323,13,0); perform pg_temp.res(c,322,12,13); end if;
 perform pg_temp.ent(c,202,s.t,null,s.n::integer) from unnest(array[1,4,7,2,5,8]) with ordinality s(t,n);
 perform pg_temp.m(c,401,202,'se:r1:m1',1,null,1,null,court=>null);
 perform pg_temp.m(c,402,202,'se:r1:m2',1,null,2,5);
 perform pg_temp.m(c,403,202,'se:r1:m3',1,null,4,null,court=>null);
 perform pg_temp.m(c,404,202,'se:r1:m4',1,null,7,8);
 perform pg_temp.m(c,405,202,'se:r2:m1',2,null,null,null);
 perform pg_temp.m(c,406,202,'se:r2:m2',2,null,null,null);
 perform pg_temp.m(c,407,202,'se:r3:m1',3,null,null,null);
 perform pg_temp.draw(c,202,pg_temp.adv(c,3,'draw','[[1,1,1],[2,1,2],[4,2,1],[5,2,2],[7,3,1],[8,3,2]]',array[1,4,7,2,5,8],'single_elim'));
 perform pg_temp.fill(c,202);
 -- Unrelated results: 2 beats 5, then 1 beats 2.
 perform pg_temp.res(c,402,13,5); perform pg_temp.fill(c,202);
 perform pg_temp.res(c,405,13,9); perform pg_temp.fill(c,202);
end; $$;

-- 1a. Swap while another team's rank moves too: group 3 W1 X2 Y3 -> Y1 W2 X3
--     (7, 8, 9 -> 9, 7, 8); 8's match is unstarted.
select pg_temp.fx_a(1); select pg_temp.publish(1);
select ok(pg_temp.adv_valid(1,202),'1a fixture: the saved draw passes the validator');
select is(pg_temp.ranks(1,3),'7:1 8:2 9:3','1a fixture: group 3 is 7, 8, 9');
select pg_temp.run(1,323,0,13);
select is(pg_temp.ranks(1,3),'9:1 7:2 8:3','1a: group 3 becomes 9, 7, 8');
select is((select x.save->>'code' from run x where x.c=1),'applied','1a: saved');
select * from pg_temp.common(1,'1a');
select is((select x.preview->'swaps' from run x where x.c=1),jsonb_build_array(jsonb_build_object('out_team_id',pg_temp.tm(1,8),'in_team_id',pg_temp.tm(1,9),'seed_in_stage',6,'group_no',null)),'1a: dry run: 8 out, 9 in at seed 6');
select is((select x.preview->'relabeled' from run x where x.c=1),'false'::jsonb,'1a: dry run: not a pure relabel');
select is(pg_temp.seat(1,202,6),9,'1a: 9 holds seed 6');
select is(pg_temp.pair(1,404),'7-9','1a: 9 sits where 8 sat in se:r1:m4');
select is((select jsonb_agg(jsonb_build_array(right(q->>'teamId',1),q->'group',q->'rank') order by q->>'teamId') from jsonb_array_elements(pg_temp.snap(1,202)->'qualified') q),
 '[["1",1,1],["2",1,2],["4",2,1],["5",2,2],["7",3,2],["9",3,1]]'::jsonb,'1a: qualified (group, rank) labels are the corrected ones');
select is((select count(*)::integer from (select 1 from jsonb_array_elements(pg_temp.snap(1,202)->'qualified') q group by q->'group',q->'rank' having count(*)>1) d),0,'1a: no (group, rank) label twice');
select is((select jsonb_agg(jsonb_build_array(s->'seed',right(s->>'teamId',1),s->'group',s->'rank') order by (s->>'seed')::integer) from jsonb_array_elements(pg_temp.snap(1,202)->'seeds') s),
 '[[1,"1",1,1],[2,"4",2,1],[3,"7",3,2],[4,"2",1,2],[5,"5",2,2],[6,"9",3,1]]'::jsonb,'1a: seeds keep their order; 9 inherits seed 6, labels corrected');
select ok(pg_temp.adv_valid(1,202),'1a: advancement_snapshot_valid_v1 is true for the rewritten draw');
select is((select count(*)::integer from public.stage_draw_audits where stage_id=pg_temp.u(1,202)),1,'1a: one draw audit');
select is(pg_temp.roster(1,202),pg_temp.qualifiers(1),'1a: roster equals the corrected qualifier list');
select is(pg_temp.rev(1),(select (x.before->>'revision')::bigint+1 from run x where x.c=1),'1a: one revision');

-- 1b. Same, but 8's match is done (7 beats 8) and 4-7 in se:r2:m2 is done too.
select pg_temp.fx_a(2);
select pg_temp.res(2,404,13,4); select pg_temp.fill(2,202); select pg_temp.res(2,406,13,6); select pg_temp.fill(2,202);
select pg_temp.publish(2);
select pg_temp.run(2,323,0,13);
select is((select x.save->>'code' from run x where x.c=2),'blocked_dependency','1b: refused');
select * from pg_temp.common(2,'1b');
select * from pg_temp.nowrite(2,'1b');
-- Definition (plan §5.1): v2 `changed` rows (team fields change or flagged
-- blocked) that are started or scored, by (stage_id, match_key). 8 played
-- se:r1:m4; its winner went to se:r2:m2 (started); se:r3:m1 changes too but is
-- pending; se:r1:m2 and se:r2:m1 (unrelated, done) are not listed.
select is(pg_temp.blocked_keys(2),array['se:r1:m4','se:r2:m2'],'1b: exactly 8''s match and its started winner destination');
select is((select x.preview->'truncated' from run x where x.c=2),'false'::jsonb,'1b: dry run: not truncated');
select ok((select bool_and(e ? 'match_no') from run x,jsonb_array_elements(x.preview->'blocked') e where x.c=2),'1b: dry run lists match numbers');

-- 1c. Only the order changes: group 3 plain (7>8>9), correct 7-8 -> 8 1st, 7 2nd.
select pg_temp.fx_a(3,false); select pg_temp.publish(3);
select pg_temp.run(3,321,7,13);
select is((select x.save->>'code' from run x where x.c=3),'applied','1c: saved');
select * from pg_temp.common(3,'1c');
select is((select x.preview->'swaps' from run x where x.c=3),'[]'::jsonb,'1c: dry run: no swap');
select is((select x.preview->'relabeled' from run x where x.c=3),'true'::jsonb,'1c: dry run: relabel');
select is((select pg_temp.seats(x.after,3) from run x where x.c=3),(select pg_temp.seats(x.before,3) from run x where x.c=3),'1c: receiving entries (seed, group, team) unchanged');
select is((select jsonb_agg(jsonb_build_array(m->'id',m->'team_a_id',m->'team_b_id') order by m->>'id') from run x,jsonb_array_elements(x.after->'matches') m where x.c=3 and m->>'stage_id'=pg_temp.u(3,202)::text),
 (select jsonb_agg(jsonb_build_array(m->'id',m->'team_a_id',m->'team_b_id') order by m->>'id') from run x,jsonb_array_elements(x.before->'matches') m where x.c=3 and m->>'stage_id'=pg_temp.u(3,202)::text),'1c: receiving match teams unchanged');
select is((select jsonb_agg(jsonb_build_array(right(q->>'teamId',1),q->'group',q->'rank') order by q->>'teamId') from jsonb_array_elements(pg_temp.snap(3,202)->'qualified') q where q->>'group'='3'),
 '[["7",3,2],["8",3,1]]'::jsonb,'1c: the draw is relabelled');
select is((select version from public.stage_draws where stage_id=pg_temp.u(3,202) and is_current),2,'1c: draw version 2');
select ok(pg_temp.adv_valid(3,202),'1c: relabelled draw passes the validator');

-- 1d. Unresolvable tie: plain group 3, correct 7-9 to 7-13 -> 7>8, 8>9, 9>7 all 13-7.
select pg_temp.fx_a(4,false); select pg_temp.publish(4);
select pg_temp.run(4,322,7,13);
select is((select x.save->>'code' from run x where x.c=4),'advancement_tie','1d: advancement_tie');
select is((select x.preview->>'receiving_format' from run x where x.c=4),'single_elim','1d: dry run reports the receiving format');
select * from pg_temp.common(4,'1d');
select * from pg_temp.nowrite(4,'1d');

-- 1e. Double elimination in scope. Source groups 2 x 3 (advance 4) -> 4-team
--     DE with a draw-v1 snapshot; 5 is swapped out.
create function pg_temp.fx_ade(c integer) returns void language plpgsql as $$
begin
 perform pg_temp.src(c);
 perform pg_temp.rcv_de(c,'{"pairingRule":"draw-v1"}');
 perform pg_temp.draw(c,202,pg_temp.adv(c,2,null,'[[1,1,1],[2,1,2],[4,2,1],[5,2,2]]',array[1,4,2,5],'double_elim'));
 perform pg_temp.fill(c,202);
 perform pg_temp.res(c,402,13,8); perform pg_temp.fill(c,202); -- 4 beats 2
end; $$;
select pg_temp.fx_ade(5); select pg_temp.publish(5);
select ok(pg_temp.adv_valid(5,202),'1e fixture: the DE draw passes the validator');
select pg_temp.run(5,313,7,13);
select * from pg_temp.b_ok(5,'1e','1-6');
select * from pg_temp.common(5,'1e');
select ok(pg_temp.adv_valid(5,202),'1e: rewritten DE draw passes the validator');

-- 1f. DE in scope, blocked: 5 beat 1 in de:wb:r1:m1; 1 (beaten by 5) is
--     playing de:lb:r1:m1.
select pg_temp.fx_ade(6);
select pg_temp.res(6,401,10,13); select pg_temp.fill(6,202); select pg_temp.res(6,404,null,null,'playing');
select pg_temp.publish(6);
select is(pg_temp.pair(6,404),'1-2','1f fixture: 1 (beaten by 5) plays 2 in the losers bracket');
select pg_temp.run(6,313,7,13);
select is((select x.save->>'code' from run x where x.c=6),'blocked_dependency','1f: refused');
select is(pg_temp.blocked_keys(6),array['de:lb:r1:m1','de:wb:r1:m1'],'1f: 5''s match and the started losers-bracket match of the team 5 beat');
select * from pg_temp.common(6,'1f');
select * from pg_temp.nowrite(6,'1f');

-- 1g. The team swapped out holds a bye (A path): group 1 cycle 1>2 13-0,
--     2>3 13-0, 3>1 13-12 -> 1, 2, 3; correct 1-2 to 0-13 -> 2, 3, 1.
select pg_temp.fx_a(7,false);
select pg_temp.res(7,301,13,0); select pg_temp.res(7,303,13,0); select pg_temp.res(7,302,12,13);
select pg_temp.publish(7);
select is(pg_temp.ranks(7,1),'1:1 2:2 3:3','1g fixture: group 1 is 1, 2, 3');
select pg_temp.run(7,301,0,13);
select is((select x.save->>'code' from run x where x.c=7),'advancement_tie','1g: the bye would go to a group runner-up: advancement_tie');
select * from pg_temp.common(7,'1g');
select * from pg_temp.nowrite(7,'1g');

-- 1h. A filler is swapped (fill-best-next): 3 groups of 3, advance 6, 8-team
--     bracket, fillers 6 (group 2) and 9 (group 3). Correct 5-6 -> 6 2nd, 5 3rd:
--     swaps 5 -> 6 (qualifier) and 6 -> 5 (filler).
create function pg_temp.fx_fill(c integer) returns void language plpgsql as $$
begin
 perform pg_temp.mk(c,9);
 perform pg_temp.stage(c,201,1,'round_robin','{"groupCount":3,"advanceCount":6,"tiebreakRule":"h2h-ratio-v1"}');
 perform pg_temp.stage(c,202,2,'single_elim','{"placementScope":2,"pairingRule":"draw-v1","byeRule":"fill-best-next"}');
 perform pg_temp.ent(c,201,i,(i-1)/3+1,i) from generate_series(1,9) i;
 perform pg_temp.rr(c,201,300,1,array[1,2,3]);
 perform pg_temp.rr(c,201,310,2,array[4,5,6]);
 perform pg_temp.rr(c,201,320,3,array[7,8,9]);
 perform pg_temp.res(c,302,13,1); -- 3 is the worst third (fewest points)
 perform pg_temp.ent(c,202,s.t,null,s.n::integer) from unnest(array[1,4,7,2,5,8,6,9]) with ordinality s(t,n);
 perform pg_temp.m(c,401,202,'se:r1:m1',1,null,1,9);
 perform pg_temp.m(c,402,202,'se:r1:m2',1,null,2,5);
 perform pg_temp.m(c,403,202,'se:r1:m3',1,null,4,6);
 perform pg_temp.m(c,404,202,'se:r1:m4',1,null,7,8);
 perform pg_temp.m(c,405,202,'se:r2:m1',2,null,null,null);
 perform pg_temp.m(c,406,202,'se:r2:m2',2,null,null,null);
 perform pg_temp.m(c,407,202,'se:r3:m1',3,null,null,null);
 perform pg_temp.draw(c,202,pg_temp.adv(c,3,'fill-best-next','[[1,1,1],[2,1,2],[4,2,1],[5,2,2],[7,3,1],[8,3,2]]',array[1,4,7,2,5,8,6,9],'single_elim','[[6,2,3,1],[9,3,3,2]]'));
 perform pg_temp.res(c,404,13,6); perform pg_temp.fill(c,202);
end; $$;
select pg_temp.fx_fill(8); select pg_temp.publish(8);
select ok(pg_temp.adv_valid(8,202),'1h fixture: the fill-best-next draw passes the validator');
select pg_temp.run(8,313,7,13);
select is((select x.save->>'code' from run x where x.c=8),'applied','1h: saved (qualifier and filler exchange seats)');
select is((select jsonb_agg(right(e->>'out_team_id',1)||'>'||right(e->>'in_team_id',1) order by e->'seed_in_stage') from run x,jsonb_array_elements(x.preview->'swaps') e where x.c=8),
 '["5>6","6>5"]'::jsonb,'1h: dry run: 5 -> 6 at seed 5, filler 6 -> 5 at seed 7');
select is(pg_temp.pair(8,402),'2-6','1h: 6 takes 5''s match');
select is(pg_temp.pair(8,403),'4-5','1h: 5 takes the filler seat');
select * from pg_temp.common(8,'1h');
select ok(pg_temp.adv_valid(8,202),'1h: rewritten draw passes the validator');

-- ======================================================================
-- 2. B path successes (no advancement snapshot in scope)
-- ======================================================================
-- 2a. Receiving round robin; 4-1 and 1-2 and 4-2 are done; 5's three are pending.
select pg_temp.src(10); select pg_temp.rcv_rr(10);
select pg_temp.res(10,401,13,4); select pg_temp.res(10,402,13,5); select pg_temp.res(10,404,13,6);
select pg_temp.publish(10);
select pg_temp.run(10,313,7,13);
select * from pg_temp.b_ok(10,'2a round robin','1-4');
select * from pg_temp.common(10,'2a');
select is(array[pg_temp.pair(10,403),pg_temp.pair(10,405),pg_temp.pair(10,406)],array['1-6','4-6','2-6'],'2a: 6 takes all three of 5''s matches');

-- 2a2. Receiving double elimination without a pairing rule; 4-2 done, 1-5 pending.
select pg_temp.src(25); select pg_temp.rcv_de(25);
select pg_temp.res(25,402,13,8); select pg_temp.fill(25,202);
select pg_temp.publish(25);
select pg_temp.run(25,313,7,13);
select * from pg_temp.b_ok(25,'2a2 double elimination','1-6');
select * from pg_temp.common(25,'2a2');
select is(pg_temp.pair(25,404),'0-2','2a2: the loser of the started match stays in the losers bracket');

-- 2b. Receiving Swiss; 1-4 done, 2-5 pending.
select pg_temp.src(11); select pg_temp.rcv_sw(11);
select pg_temp.res(11,402,13,4);
select pg_temp.publish(11);
select pg_temp.run(11,313,7,13);
select * from pg_temp.b_ok(11,'2b swiss','2-6');
select * from pg_temp.common(11,'2b');

-- 2c. crossover-v1 single elimination; 4-2 done, 1-5 pending.
select pg_temp.src(12); select pg_temp.rcv_se(12,'{"pairingRule":"crossover-v1"}');
select pg_temp.res(12,402,13,8); select pg_temp.fill(12,202);
select pg_temp.publish(12);
select pg_temp.run(12,313,7,13);
select * from pg_temp.b_ok(12,'2c crossover-v1','1-6');
select * from pg_temp.common(12,'2c');

-- 2d. Single elimination without a pairing rule.
select pg_temp.src(13); select pg_temp.rcv_se(13);
select pg_temp.res(13,402,13,8); select pg_temp.fill(13,202);
select pg_temp.publish(13);
select pg_temp.run(13,313,7,13);
select * from pg_temp.b_ok(13,'2d single elimination','1-6');
select * from pg_temp.common(13,'2d');
select is(pg_temp.pair(13,403),'0-4','2d: the started match''s winner stays in round 2');

-- 2e. Source Swiss (4 teams, 2 rounds, advance 3): 1 2-0, 3 1-1 (+2),
--     2 1-1 (-4), 4 0-2 -> 1, 3, 2 qualify. Correcting 2-4 to 9-13 puts 4 in
--     for 2. Receiving round robin [1,3,2]: 401 1-3 (done, unrelated),
--     402 1-2, 403 3-2.
create function pg_temp.fx_swiss_src(c integer) returns void language plpgsql as $$
begin
 perform pg_temp.mk(c,4);
 perform pg_temp.stage(c,201,1,'swiss','{"roundCount":2,"advanceCount":3}');
 perform pg_temp.ent(c,201,i,null,i) from generate_series(1,4) i;
 perform pg_temp.m(c,301,201,'swiss:r1:m1',1,null,1,2,13,5,'done');
 perform pg_temp.m(c,302,201,'swiss:r1:m2',1,null,3,4,13,6,'done');
 perform pg_temp.m(c,303,201,'swiss:r2:m1',2,null,1,3,13,8,'done');
 perform pg_temp.m(c,304,201,'swiss:r2:m2',2,null,2,4,13,9,'done');
 perform pg_temp.stage(c,202,2,'round_robin','{"groupCount":1}');
 perform pg_temp.ent(c,202,s.t,1,s.n::integer) from unnest(array[1,3,2]) with ordinality s(t,n);
 perform pg_temp.rr(c,202,400,1,array[1,3,2],'pending');
 perform pg_temp.res(c,401,13,2);
end; $$;
select pg_temp.fx_swiss_src(14); select pg_temp.publish(14);
select is(pg_temp.qualifiers(14),array[1,2,3],'2e fixture: Swiss qualifiers 1, 2, 3');
select pg_temp.run(14,304,9,13);
select is(pg_temp.qualifiers(14),array[1,3,4],'2e: corrected qualifiers 1, 3, 4');
select is((select x.save->>'code' from run x where x.c=14),'applied','2e source Swiss: saved');
select is(pg_temp.roster(14,202),array[1,3,4],'2e: 4 replaces 2');
select is(array[pg_temp.pair(14,402),pg_temp.pair(14,403)],array['1-4','3-4'],'2e: 4 takes both of 2''s matches');
select * from pg_temp.common(14,'2e');
-- 2e2. Same source, 2's match 1-2 is done: refused, only that match listed.
select pg_temp.fx_swiss_src(15); select pg_temp.res(15,402,13,3); select pg_temp.publish(15);
select pg_temp.run(15,304,9,13);
select is((select x.save->>'code' from run x where x.c=15),'blocked_dependency','2e2 source Swiss, 2 has played: refused');
select is(pg_temp.blocked_keys(15),array['rr:g1:r2:m1'],'2e2: only 2''s started match');
select * from pg_temp.common(15,'2e2'); select * from pg_temp.nowrite(15,'2e2');

-- 2e3. Source Swiss with a tie on the cut (advance 2): 1 beats 2 13-7, 3
--     beats 4 13-7, 1 beats 3 13-7, 2 beats 4 13-8 -> 3 ahead of 2; correcting
--     2-4 to 13-7 makes 2 and 3 identical (1-1, +0, 20 points each).
create function pg_temp.fx_swiss_tie(c integer) returns void language plpgsql as $$
begin
 perform pg_temp.mk(c,4);
 perform pg_temp.stage(c,201,1,'swiss','{"roundCount":2,"advanceCount":2}');
 perform pg_temp.ent(c,201,i,null,i) from generate_series(1,4) i;
 perform pg_temp.m(c,301,201,'swiss:r1:m1',1,null,1,2,13,7,'done');
 perform pg_temp.m(c,302,201,'swiss:r1:m2',1,null,3,4,13,7,'done');
 perform pg_temp.m(c,303,201,'swiss:r2:m1',2,null,1,3,13,7,'done');
 perform pg_temp.m(c,304,201,'swiss:r2:m2',2,null,2,4,13,8,'done');
 perform pg_temp.stage(c,202,2,'round_robin','{"groupCount":1}');
 perform pg_temp.ent(c,202,1,1,1); perform pg_temp.ent(c,202,3,1,2);
 perform pg_temp.m(c,401,202,'rr:g1:r1:m1',1,1,1,3,13,9,'done');
 perform pg_temp.m(c,402,202,'rr:g1:r2:m1',2,1,3,1);
end; $$;
select pg_temp.fx_swiss_tie(23); select pg_temp.publish(23);
select is(pg_temp.qualifiers(23),array[1,3],'2e3 fixture: qualifiers 1 and 3');
select pg_temp.run(23,304,13,7);
select is((select x.save->>'code' from run x where x.c=23),'advancement_tie','2e3 source Swiss, tie on the cut: advancement_tie');
select * from pg_temp.common(23,'2e3'); select * from pg_temp.nowrite(23,'2e3');

-- 2e4. Source single elimination, advance 3, no placement match: the cut
--     falls between the two semi-final losers. Recorded result: the database
--     orders same-round losers by seed (3 ahead of 4, no tie), as the TS engine
--     does (src/lib/engine/elimination-rank-all.test.ts:142-161).
create function pg_temp.fx_se_cut(c integer) returns void language plpgsql as $$
begin
 perform pg_temp.mk(c,4);
 perform pg_temp.stage(c,201,1,'single_elim','{"placementScope":2,"advanceCount":3}');
 perform pg_temp.ent(c,201,i,null,i) from generate_series(1,4) i;
 perform pg_temp.m(c,301,201,'se:r1:m1',1,null,1,4,13,5,'done');
 perform pg_temp.m(c,302,201,'se:r1:m2',1,null,2,3,13,12,'done');
 perform pg_temp.m(c,303,201,'se:r2:m1',2,null,1,2,13,8,'done');
 perform pg_temp.stage(c,202,2,'round_robin','{"groupCount":1}');
 perform pg_temp.ent(c,202,s.t,1,s.n::integer) from unnest(array[1,2,3]) with ordinality s(t,n);
 perform pg_temp.rr(c,202,400,1,array[1,2,3],'pending');
 perform pg_temp.res(c,401,13,2);
end; $$;
select pg_temp.fx_se_cut(24); select pg_temp.publish(24);
select is(pg_temp.ranks(24,null),'1:1 2:2 3:3 4:4','2e4 fixture: same-round losers ranked by seed (3 above 4, not tied)');
select is(pg_temp.qualifiers(24),array[1,2,3],'2e4 fixture: qualifiers 1, 2, 3');
select pg_temp.run(24,301,13,9);
select is((select x.save->>'code' from run x where x.c=24),'applied','2e4 a correction keeping 4 out: saved, no tie');
select is((select x.preview->'swaps' from run x where x.c=24),'[]'::jsonb,'2e4: no swap, the seed order decides the cut');
select * from pg_temp.common(24,'2e4');

-- 2f. Source single-group round robin (6 teams, advance 4): correct 4-5 so 5
--     is 4th; receiving SE seeds [1,4,2,3]: 1-4 pending, 2-3 done.
create function pg_temp.fx_rr1(c integer) returns void language plpgsql as $$
begin
 perform pg_temp.mk(c,6);
 perform pg_temp.stage(c,201,1,'round_robin','{"groupCount":1,"advanceCount":4}');
 perform pg_temp.ent(c,201,i,1,i) from generate_series(1,6) i;
 perform pg_temp.rr(c,201,300,1,array[1,2,3,4,5,6]);
 perform pg_temp.stage(c,202,2,'single_elim','{"placementScope":2}');
 perform pg_temp.ent(c,202,s.t,null,s.n::integer) from unnest(array[1,2,3,4]) with ordinality s(t,n);
 perform pg_temp.m(c,401,202,'se:r1:m1',1,null,1,4);
 perform pg_temp.m(c,402,202,'se:r1:m2',1,null,2,3,13,8,'done');
 perform pg_temp.m(c,403,202,'se:r2:m1',2,null,null,null);
 perform pg_temp.fill(c,202);
end; $$;
select pg_temp.fx_rr1(16); select pg_temp.publish(16);
-- 4-5 is pair 13 of [1..6] (u(c,313)); 4 then has 2 wins, 5 has 2 wins: 5
-- beat 4 head to head.
select pg_temp.run(16,313,7,13);
select is(pg_temp.qualifiers(16),array[1,2,3,5],'2f: corrected qualifiers 1, 2, 3, 5');
select is((select x.save->>'code' from run x where x.c=16),'applied','2f source single group: saved');
select is(pg_temp.seat(16,202,4),5,'2f: 5 holds seed 4');
select is(pg_temp.pair(16,401),'1-5','2f: 5 takes 4''s match');
select * from pg_temp.common(16,'2f');

-- 2g. Source single elimination with advanceCount 3 and a third-place match:
--     correcting pl:p3-4 (4 beat 3) -> 3 is third. Receiving round robin.
create function pg_temp.fx_se_src(c integer) returns void language plpgsql as $$
begin
 perform pg_temp.mk(c,4);
 perform pg_temp.stage(c,201,1,'single_elim','{"placementScope":4,"advanceCount":3}');
 perform pg_temp.ent(c,201,i,null,i) from generate_series(1,4) i;
 perform pg_temp.m(c,301,201,'se:r1:m1',1,null,1,4,13,5,'done');
 perform pg_temp.m(c,302,201,'se:r1:m2',1,null,2,3,13,6,'done');
 perform pg_temp.m(c,303,201,'se:r2:m1',2,null,1,2,13,8,'done');
 perform pg_temp.m(c,304,201,'pl:p3-4',2,null,4,3,13,9,'done');
 perform pg_temp.stage(c,202,2,'round_robin','{"groupCount":1}');
 perform pg_temp.ent(c,202,s.t,1,s.n::integer) from unnest(array[1,2,4]) with ordinality s(t,n);
 perform pg_temp.rr(c,202,400,1,array[1,2,4],'pending'); -- 401 1-2, 402 1-4, 403 2-4
 perform pg_temp.res(c,401,13,10);
end; $$;
select pg_temp.fx_se_src(17); select pg_temp.publish(17);
select is(pg_temp.qualifiers(17),array[1,2,4],'2g fixture: 1, 2, 4 qualify');
select pg_temp.run(17,304,9,13);
select is((select x.save->>'code' from run x where x.c=17),'applied','2g source single elimination: saved');
select is(pg_temp.roster(17,202),array[1,2,3],'2g: 3 replaces 4');
select is(array[pg_temp.pair(17,402),pg_temp.pair(17,403)],array['1-3','2-3'],'2g: 3 takes both of 4''s matches');
select * from pg_temp.common(17,'2g');

-- 2h. B path, order only (crossover-v1): group 1 correct 1-2 -> 2 1st, 1 2nd.
select pg_temp.src(18); select pg_temp.rcv_se(18,'{"pairingRule":"crossover-v1"}');
select pg_temp.res(18,402,13,8); select pg_temp.fill(18,202);
select pg_temp.publish(18);
select pg_temp.run(18,301,7,13);
select is((select x.save->>'code' from run x where x.c=18),'applied','2h: saved');
select is((select x.preview->'swaps' from run x where x.c=18),'[]'::jsonb,'2h: dry run: no swap');
select is((select x.preview->'relabeled' from run x where x.c=18),'false'::jsonb,'2h: dry run: no relabel');
select is((select x.after->'entries' from run x where x.c=18),(select x.before->'entries' from run x where x.c=18),'2h: entries unchanged');
select is((select x.after->'draws' from run x where x.c=18),(select x.before->'draws' from run x where x.c=18),'2h: draws unchanged');
select is((select jsonb_agg(jsonb_build_array(m->'team_a_id',m->'team_b_id') order by m->>'id') from run x,jsonb_array_elements(x.after->'matches') m where x.c=18 and m->>'stage_id'=pg_temp.u(18,202)::text),
 (select jsonb_agg(jsonb_build_array(m->'team_a_id',m->'team_b_id') order by m->>'id') from run x,jsonb_array_elements(x.before->'matches') m where x.c=18 and m->>'stage_id'=pg_temp.u(18,202)::text),'2h: receiving match teams unchanged');
select * from pg_temp.common(18,'2h');

-- 2i. Round robin with a groups draw: 2 groups of 2 ([1,4] / [2,5]).
create function pg_temp.fx_rr_groups(c integer) returns void language plpgsql as $$
begin
 perform pg_temp.src(c);
 perform pg_temp.stage(c,202,2,'round_robin','{"groupCount":2,"groupMethod":"seed","sameUnit":"allow"}');
 perform pg_temp.ent(c,202,1,1,1); perform pg_temp.ent(c,202,4,1,2);
 perform pg_temp.ent(c,202,2,2,3); perform pg_temp.ent(c,202,5,2,4);
 perform pg_temp.m(c,401,202,'rr:g1:r1:m1',1,1,1,4,13,9,'done');
 perform pg_temp.m(c,402,202,'rr:g2:r1:m1',1,2,2,5);
 perform pg_temp.draw(c,202,jsonb_build_object('version',1,'kind','groups','method','seed','sameUnit','allow','groupCount',2,
  'inputTeamIds',(select jsonb_agg(to_jsonb(pg_temp.tm(c,i)) order by pg_temp.tm(c,i)) from unnest(array[1,2,4,5]) i),
  'groups',jsonb_build_array(jsonb_build_array(pg_temp.tm(c,1),pg_temp.tm(c,4)),jsonb_build_array(pg_temp.tm(c,2),pg_temp.tm(c,5)))));
end; $$;
select pg_temp.fx_rr_groups(19); select pg_temp.publish(19);
select ok(private.stage_draw_snapshot_valid_v1(pg_temp.t(19),pg_temp.u(19,202),pg_temp.snap(19,202),pg_temp.entries_json(19,202)),'2i fixture: groups draw is valid');
select pg_temp.run(19,313,7,13);
select is((select x.save->>'code' from run x where x.c=19),'applied','2i groups draw: saved');
select is(pg_temp.pair(19,402),'2-6','2i: 6 takes 5''s group match');
select is(pg_temp.snap(19,202)->'groups',jsonb_build_array(jsonb_build_array(pg_temp.tm(19,1),pg_temp.tm(19,4)),jsonb_build_array(pg_temp.tm(19,2),pg_temp.tm(19,6))),'2i: only the id changes in the draw groups');
select ok(private.stage_draw_snapshot_valid_v1(pg_temp.t(19),pg_temp.u(19,202),pg_temp.snap(19,202),pg_temp.entries_json(19,202)),'2i: the rewritten groups draw passes stage_draw_snapshot_valid_v1');
select * from pg_temp.common(19,'2i');

-- 2j. Swiss, 5 entrants: 5 had the round-1 bye (swiss:r1:m3) and round 2 is
--     generated, unstarted: only 5's two rows change.
create function pg_temp.fx_sw_bye(c integer) returns void language plpgsql as $$
begin
 perform pg_temp.mk(c,7);
 perform pg_temp.stage(c,201,1,'round_robin','{"groupCount":1,"advanceCount":5}');
 perform pg_temp.ent(c,201,i,1,i) from generate_series(1,6) i;
 perform pg_temp.rr(c,201,300,1,array[1,2,3,4,5,6]);
 perform pg_temp.stage(c,202,2,'swiss','{"roundCount":2}');
 perform pg_temp.ent(c,202,i,null,i) from generate_series(1,5) i;
 perform pg_temp.m(c,401,202,'swiss:r1:m1',1,null,1,2,13,4,'done');
 perform pg_temp.m(c,402,202,'swiss:r1:m2',1,null,3,4,13,6,'done');
 perform pg_temp.m(c,403,202,'swiss:r1:m3',1,null,5,null,court=>null);
 perform pg_temp.m(c,404,202,'swiss:r2:m1',2,null,1,5);
 perform pg_temp.m(c,405,202,'swiss:r2:m2',2,null,3,2);
 perform pg_temp.m(c,406,202,'swiss:r2:m3',2,null,4,null,court=>null);
end; $$;
select pg_temp.fx_sw_bye(20); select pg_temp.publish(20);
-- 5-6 is pair 15 of [1..6] (u(c,315)).
select pg_temp.run(20,315,7,13);
select is((select x.save->>'code' from run x where x.c=20),'applied','2j swiss bye: saved');
select is((select array_agg(pg_temp.pair(20,n) order by n) from generate_series(401,406) n),array['1-2','3-4','6-0','1-6','3-2','4-0'],'2j: only the bye row and the round-2 row of 5 change');
select * from pg_temp.common(20,'2j');

-- 2k. A replacement team (stage_advancement_overrides.replacement_team_id)
--     comes in: 6 was removed from the source in favour of 3, so 3 takes 5's seat.
select pg_temp.src(21); select pg_temp.rcv_se(21);
select pg_temp.res(21,402,13,8); select pg_temp.fill(21,202);
insert into public.stage_advancement_overrides(tournament_id,stage_id,team_id,kind,replacement_team_id,created_at,created_by)
 values(pg_temp.t(21),pg_temp.u(21,201),pg_temp.tm(21,6),'withdrawn',pg_temp.tm(21,3),'2026-11-01',pg_temp.u(0,1));
select pg_temp.publish(21);
select pg_temp.run(21,313,7,13);
select is((select x.save->>'code' from run x where x.c=21),'applied','2k: the replacement team comes in: saved');
select is(pg_temp.seat(21,202,4),3,'2k: 3 (replacement for 6) holds seed 4');
select ok(not (pg_temp.tm(21,6) = any(select team_id from public.stage_entries where stage_id=pg_temp.u(21,202))),'2k: the removed team 6 has no seat');
select * from pg_temp.common(21,'2k');

-- 2l. Isolation: receiving stage unstarted, incoming team 6 withdrawn: the
--     generic checks do not run (M30 behaviour): saved.
select pg_temp.src(22); select pg_temp.rcv_se(22);
insert into public.team_withdrawals(tournament_id,team_id,withdrawn_at,withdrawn_by) values(pg_temp.t(22),pg_temp.tm(22,6),now(),pg_temp.u(0,1));
select pg_temp.publish(22);
select pg_temp.run(22,313,7,13);
select is((select x.save->>'code' from run x where x.c=22),'applied','2l: unstarted receiving stage, withdrawn team in: saved as before');
select is(pg_temp.seat(22,202,4),6,'2l: 6 holds seed 4');
select * from pg_temp.common(22,'2l');

-- ======================================================================
-- 3. B path refusals: the swapped-out team's match has started
-- ======================================================================
-- 3a. SE: 1 beat 5 and se:r2:m1 (1-4) is playing.
select pg_temp.src(30); select pg_temp.rcv_se(30);
select pg_temp.res(30,402,13,8); select pg_temp.res(30,401,13,4); select pg_temp.fill(30,202); select pg_temp.res(30,403,null,null,'playing');
select pg_temp.publish(30);
select pg_temp.run(30,313,7,13);
select is((select x.save->>'code' from run x where x.c=30),'blocked_dependency','3a SE: refused');
select is(pg_temp.blocked_keys(30),array['se:r1:m1','se:r2:m1'],'3a: 5''s match and its started winner destination; 4-2 is not listed');
select * from pg_temp.common(30,'3a'); select * from pg_temp.nowrite(30,'3a');
-- 3b. DE: 5 beat 1, 1 is playing in the losers bracket.
select pg_temp.src(31); select pg_temp.rcv_de(31);
select pg_temp.res(31,402,13,8); select pg_temp.res(31,401,10,13); select pg_temp.fill(31,202); select pg_temp.res(31,404,null,null,'playing');
select pg_temp.publish(31);
select pg_temp.run(31,313,7,13);
select is((select x.save->>'code' from run x where x.c=31),'blocked_dependency','3b DE: refused');
select is(pg_temp.blocked_keys(31),array['de:lb:r1:m1','de:wb:r1:m1'],'3b: 5''s match and the started losers-bracket match of the team 5 beat');
select * from pg_temp.common(31,'3b'); select * from pg_temp.nowrite(31,'3b');
-- 3c. Round robin: 1-5 is done.
select pg_temp.src(32); select pg_temp.rcv_rr(32);
select pg_temp.res(32,401,13,4); select pg_temp.res(32,403,13,5);
select pg_temp.publish(32);
select pg_temp.run(32,313,7,13);
select is((select x.save->>'code' from run x where x.c=32),'blocked_dependency','3c round robin: refused');
select is(pg_temp.blocked_keys(32),array['rr:g1:r3:m1'],'3c: only 5''s started match');
select * from pg_temp.common(32,'3c'); select * from pg_temp.nowrite(32,'3c');
-- 3d. Swiss: 2-5 carries only actual_started_at (pending, no score).
select pg_temp.src(33); select pg_temp.rcv_sw(33);
select pg_temp.res(33,402,13,4);
select pg_temp.res(33,401,null,null,'playing'); -- started (actual_started_at), no score
select pg_temp.publish(33);
-- (pending with actual_started_at is ruled out by matches_actual_started_requires_start,
--  20261003090000_match_actual_start.sql:6-7; a started match is 'playing'.)
select is((select status::text||':'||coalesce(score_a::text,'-')||':'||coalesce(score_b::text,'-')||':'||coalesce(end_scores::text,'-')||':'||(actual_started_at is not null) from public.matches where id=pg_temp.u(33,401)),'playing:-:-:-:true','3d fixture: 2-5 has only been started (no score)');
select pg_temp.run(33,313,7,13);
select is((select x.save->>'code' from run x where x.c=33),'blocked_dependency','3d swiss: a started match without a score counts as started');
select is(pg_temp.blocked_keys(33),array['swiss:r1:m2'],'3d: only 5''s started match');
select * from pg_temp.common(33,'3d'); select * from pg_temp.nowrite(33,'3d');
-- 3e. More than 8: a 10-team round robin where 5 played all nine matches.
create function pg_temp.fx_rr10(c integer) returns void language plpgsql as $$
begin
 perform pg_temp.mk(c,12);
 perform pg_temp.stage(c,201,1,'round_robin','{"groupCount":2,"advanceCount":10,"tiebreakRule":"h2h-ratio-v1"}');
 perform pg_temp.ent(c,201,i,(i-1)/6+1,i) from generate_series(1,12) i;
 perform pg_temp.rr(c,201,300,1,array[1,2,3,4,5,6]);
 perform pg_temp.rr(c,201,330,2,array[7,8,9,10,11,12]);
 perform pg_temp.stage(c,202,2,'round_robin','{"groupCount":1}');
 perform pg_temp.ent(c,202,s.t,1,s.n::integer) from unnest(array[1,2,3,4,5,7,8,9,10,11]) with ordinality s(t,n);
 perform pg_temp.rr(c,202,400,1,array[1,2,3,4,5,7,8,9,10,11],'pending');
end; $$;
select pg_temp.fx_rr10(34);
select pg_temp.res(34,m.n,13,3) from (select right(id::text,3)::integer n from public.matches where tournament_id=pg_temp.t(34) and stage_id=pg_temp.u(34,202)
 and pg_temp.tm(34,5) in (team_a_id,team_b_id)) m;
select pg_temp.publish(34);
select pg_temp.run(34,315,7,13); -- 5-6 (pair 15 of group 1) -> 6 in, 5 out
select is((select x.save->>'code' from run x where x.c=34),'blocked_dependency','3e: refused');
select is(jsonb_array_length((select x.save->'blocked' from run x where x.c=34)),8,'3e: the save lists 8');
select is(jsonb_array_length((select x.preview->'blocked' from run x where x.c=34)),8,'3e: the dry run lists 8');
select is((select x.preview->'truncated' from run x where x.c=34),'true'::jsonb,'3e: the dry run says truncated (9 started)');
select * from pg_temp.common(34,'3e'); select * from pg_temp.nowrite(34,'3e');

-- ======================================================================
-- 4. Generic check fails -> whole receiving stage blocks (all started, max 8)
--    5's own match is unstarted in every case, so a refusal shows the check.
-- ======================================================================
-- 4a. The roster has a team (3) that is not on the qualifier list.
select pg_temp.src(40); select pg_temp.rcv_se(40);
update public.stage_entries set team_id=pg_temp.tm(40,3) where stage_id=pg_temp.u(40,202) and seed_in_stage=3;
update public.matches set team_b_id=pg_temp.tm(40,3) where id=pg_temp.u(40,402);
select pg_temp.res(40,402,13,8); select pg_temp.fill(40,202);
select pg_temp.publish(40);
select pg_temp.run(40,313,7,13);
select is((select x.save->>'code' from run x where x.c=40),'blocked_dependency','4a roster differs from the qualifier list: refused');
select is(pg_temp.blocked_keys(40),array['se:r1:m2'],'4a: every started receiving match is listed');
select * from pg_temp.common(40,'4a'); select * from pg_temp.nowrite(40,'4a');
-- 4b. A receiving match holds a team (3) without an entry.
select pg_temp.src(41); select pg_temp.rcv_se(41);
update public.matches set team_b_id=pg_temp.tm(41,3) where id=pg_temp.u(41,402);
select pg_temp.res(41,402,13,8); select pg_temp.fill(41,202);
select pg_temp.publish(41);
select pg_temp.run(41,313,7,13);
select is((select x.save->>'code' from run x where x.c=41),'blocked_dependency','4b match team outside the roster: refused');
select is(pg_temp.blocked_keys(41),array['se:r1:m2'],'4b: every started receiving match is listed');
select * from pg_temp.common(41,'4b'); select * from pg_temp.nowrite(41,'4b');
-- 4c. An 'advancement' draw that no longer validates (the stage has no
--     draw-v1 pairing rule), on the B path.
select pg_temp.src(42); select pg_temp.rcv_se(42);
select pg_temp.draw(42,202,pg_temp.adv(42,2,null,'[[1,1,1],[2,1,2],[4,2,1],[5,2,2]]',array[1,4,2,5],'single_elim'));
select pg_temp.res(42,402,13,8); select pg_temp.fill(42,202);
select pg_temp.publish(42);
select ok(not pg_temp.adv_valid(42,202),'4c fixture: the advancement draw does not validate');
select pg_temp.run(42,313,7,13);
select is((select x.save->>'code' from run x where x.c=42),'blocked_dependency','4c stale advancement draw on the B path: refused');
select is(pg_temp.blocked_keys(42),array['se:r1:m2'],'4c: every started receiving match is listed');
select * from pg_temp.common(42,'4c'); select * from pg_temp.nowrite(42,'4c');
-- 4d. Receiving group double elimination (2 groups of 4; a third stage follows).
create function pg_temp.fx_gde(c integer) returns void language plpgsql as $$
begin
 perform pg_temp.mk(c,10);
 perform pg_temp.stage(c,201,1,'round_robin','{"groupCount":2,"advanceCount":8,"tiebreakRule":"h2h-ratio-v1"}');
 perform pg_temp.ent(c,201,i,(i-1)/5+1,i) from generate_series(1,10) i;
 perform pg_temp.rr(c,201,300,1,array[1,2,3,4,5]);
 perform pg_temp.rr(c,201,320,2,array[6,7,8,9,10]);
 perform pg_temp.stage(c,202,2,'group_double_elim','{"groupCount":2,"groupMethod":"seed","sameUnit":"separate","placementScope":2,"placementRule":"band","tieMode":"playoff","advanceCount":4}');
 perform pg_temp.stage(c,203,3,'single_elim','{"placementScope":2}');
 perform pg_temp.ent(c,202,s.t,(s.n::integer-1)/4+1,s.n::integer) from unnest(array[1,2,3,4,6,7,8,9]) with ordinality s(t,n);
 perform pg_temp.m(c,400+g*10+n,202,'gde:g'||g||':'||k,1,g,
   case n when 1 then (array[1,6])[g] when 2 then (array[2,7])[g] end,
   case n when 1 then (array[4,9])[g] when 2 then (array[3,8])[g] end)
  from generate_series(1,2) g cross join (values(1,'wb:r1:m1'),(2,'wb:r1:m2'),(3,'wb:r2:m1'),(4,'lb:r1:m1'),(5,'lb:r2:m1')) x(n,k);
 perform pg_temp.res(c,411,13,4); perform pg_temp.fill(c,202);
end; $$;
select pg_temp.fx_gde(43); select pg_temp.publish(43);
-- 9-10 is pair 10 of group 2 (u(c,330)).
select pg_temp.run(43,330,7,13);
select is((select x.save->>'code' from run x where x.c=43),'blocked_dependency','4d receiving group double elimination: refused');
select is(pg_temp.blocked_keys(43),array['gde:g1:wb:r1:m1'],'4d: every started receiving match is listed');
select * from pg_temp.common(43,'4d'); select * from pg_temp.nowrite(43,'4d');
-- 4e. The incoming team (6) has withdrawn.
select pg_temp.src(44); select pg_temp.rcv_se(44);
select pg_temp.res(44,402,13,8); select pg_temp.fill(44,202);
insert into public.team_withdrawals(tournament_id,team_id,withdrawn_at,withdrawn_by) values(pg_temp.t(44),pg_temp.tm(44,6),now(),pg_temp.u(0,1));
select pg_temp.publish(44);
select pg_temp.run(44,313,7,13);
select is((select x.save->>'code' from run x where x.c=44),'blocked_dependency','4e withdrawn team in: refused');
select is(pg_temp.blocked_keys(44),array['se:r1:m2'],'4e: every started receiving match is listed');
select * from pg_temp.common(44,'4e'); select * from pg_temp.nowrite(44,'4e');
-- 4f. Swiss with one round, 5 had the bye, and the next stage already has
--     entries: refused, and the next stage is not touched.
create function pg_temp.fx_sw_next(c integer) returns void language plpgsql as $$
begin
 perform pg_temp.mk(c,7);
 perform pg_temp.stage(c,201,1,'round_robin','{"groupCount":1,"advanceCount":5}');
 perform pg_temp.ent(c,201,i,1,i) from generate_series(1,6) i;
 perform pg_temp.rr(c,201,300,1,array[1,2,3,4,5,6]);
 perform pg_temp.stage(c,202,2,'swiss','{"roundCount":1,"advanceCount":2}');
 perform pg_temp.ent(c,202,i,null,i) from generate_series(1,5) i;
 perform pg_temp.m(c,401,202,'swiss:r1:m1',1,null,1,2,13,4,'done');
 perform pg_temp.m(c,402,202,'swiss:r1:m2',1,null,3,4,13,6,'done');
 perform pg_temp.m(c,403,202,'swiss:r1:m3',1,null,5,null,court=>null);
 perform pg_temp.stage(c,203,3,'single_elim','{"placementScope":2}');
 perform pg_temp.ent(c,203,1,null,1); perform pg_temp.ent(c,203,5,null,2);
 perform pg_temp.m(c,501,203,'se:r1:m1',1,null,1,5);
end; $$;
select pg_temp.fx_sw_next(45); select pg_temp.publish(45);
select pg_temp.run(45,315,7,13);
select is((select x.save->>'code' from run x where x.c=45),'blocked_dependency','4f next stage already submitted: refused');
select is(pg_temp.blocked_keys(45),array['swiss:r1:m1','swiss:r1:m2'],'4f: every started receiving match is listed');
select is(pg_temp.pair(45,501),'1-5','4f: the next stage still has 5');
select * from pg_temp.common(45,'4f'); select * from pg_temp.nowrite(45,'4f');
-- 4g. A path with the next stage submitted is refused stage-wide as well.
select pg_temp.fx_a(46);
select pg_temp.stage(46,203,3,'single_elim','{"placementScope":2}');
select pg_temp.ent(46,203,1,null,1); select pg_temp.ent(46,203,2,null,2);
select pg_temp.publish(46);
select pg_temp.run(46,323,0,13);
select is((select x.save->>'code' from run x where x.c=46),'blocked_dependency','4g A path, next stage submitted: refused');
select is(pg_temp.blocked_keys(46),array['se:r1:m2','se:r2:m1'],'4g: every started receiving match is listed');
select * from pg_temp.common(46,'4g'); select * from pg_temp.nowrite(46,'4g');

-- ======================================================================
-- 5. Side effects of a swap
-- ======================================================================
-- 5a. A call on 5's unstarted match is cleared by the existing trigger
--     (20261110100000_match_calls.sql:68); a match_advanced row queued for 5
--     no longer resolves at send time (push_message_v1).
select pg_temp.src(50); select pg_temp.rcv_se(50);
select pg_temp.res(50,402,13,8); select pg_temp.fill(50,202);
select pg_temp.publish(50);
set local session_replication_role=replica;
insert into public.match_calls(match_id,tournament_id,division_id,court_no,original_court_no,batch_id,called_at,called_by)
 values(pg_temp.u(50,401),pg_temp.t(50),pg_temp.u(50,2),1,1,gen_random_uuid(),now(),pg_temp.u(0,1));
insert into public.push_outbox(id,kind,tournament_id,match_id,team_id,not_before,claimed_at)
 values(pg_temp.u(50,900),'match_advanced',pg_temp.t(50),pg_temp.u(50,401),pg_temp.tm(50,5),now(),now());
set local session_replication_role=origin;
select is((select count(*)::integer from public.push_message_v1(pg_temp.u(50,900))),1,'5a fixture: the queued match_advanced row for 5 resolves before the swap');
select pg_temp.run(50,313,7,13);
select is((select x.save->>'code' from run x where x.c=50),'applied','5a: saved');
select is((select count(*)::integer from public.match_calls where match_id=pg_temp.u(50,401)),0,'5a: the call of the re-seated match is cleared');
select is((select count(*)::integer from public.push_message_v1(pg_temp.u(50,900))),0,'5a: the queued match_advanced row for 5 no longer resolves');
select * from pg_temp.common(50,'5a');

-- ======================================================================
-- 6. Receiving stage unstarted: the three outcomes are unchanged (M30)
--    (the same scenarios run against the M30 body in inplace_reseat_rollback_test.sql)
-- ======================================================================
select pg_temp.fx_a(60,false);
set local session_replication_role=replica;
update public.matches set score_a=null,score_b=null,status='pending',actual_started_at=null where stage_id=pg_temp.u(60,202);
set local session_replication_role=origin;
select pg_temp.fill(60,202); select pg_temp.publish(60);
select pg_temp.run(60,311,13,8); -- 4-5 13-7 -> 13-8: no rank change
select is((select x.save->>'code' from run x where x.c=60),'applied','6 unstarted, no rank change: saved');
select is((select x.after->'entries' from run x where x.c=60),(select x.before->'entries' from run x where x.c=60),'6 unstarted, no rank change: entries unchanged');
select is((select x.after->'draws' from run x where x.c=60),(select x.before->'draws' from run x where x.c=60),'6 unstarted, no rank change: draw unchanged');
select * from pg_temp.common(60,'6 no change');
select pg_temp.fx_a(61,false);
set local session_replication_role=replica;
update public.matches set score_a=null,score_b=null,status='pending',actual_started_at=null where stage_id=pg_temp.u(61,202);
set local session_replication_role=origin;
select pg_temp.fill(61,202); select pg_temp.publish(61);
select pg_temp.run(61,321,7,13);
select is((select x.save->>'code' from run x where x.c=61),'applied','6 unstarted, relabel: saved');
select is((select x.preview->'relabeled' from run x where x.c=61),'true'::jsonb,'6 unstarted, relabel: dry run says relabel');
select is((select version from public.stage_draws where stage_id=pg_temp.u(61,202) and is_current),2,'6 unstarted, relabel: draw version 2');
select * from pg_temp.common(61,'6 relabel');
select pg_temp.fx_a(62);
set local session_replication_role=replica;
update public.matches set score_a=null,score_b=null,status='pending',actual_started_at=null where stage_id=pg_temp.u(62,202);
set local session_replication_role=origin;
select pg_temp.fill(62,202); select pg_temp.publish(62);
select pg_temp.run(62,323,0,13);
select is((select x.save->>'code' from run x where x.c=62),'applied','6 unstarted, swap: saved');
select is(pg_temp.seat(62,202,6),9,'6 unstarted, swap: 9 holds seed 6');
select * from pg_temp.common(62,'6 swap');

-- ======================================================================
-- 7. Dry run and save, codes
-- ======================================================================
-- 7a. Ends scoring (source has end scores; the correction sends end_scores null).
select pg_temp.src(70,6,'{"time":{"mode":"ends","endsLimit":5,"bufferMinutes":5}}'); select pg_temp.rcv_se(70);
set local session_replication_role=replica;
update public.matches set end_scores='[[6,0],[0,3],[3,0],[0,4],[4,0]]' where id=pg_temp.u(70,313);
set local session_replication_role=origin;
select pg_temp.res(70,402,13,8); select pg_temp.fill(70,202);
select pg_temp.publish(70);
select pg_temp.run(70,313,7,13);
select is((select x.save->>'code' from run x where x.c=70),'applied','7a ends: saved');
select is(pg_temp.seat(70,202,4),6,'7a ends: 6 holds seed 4');
select * from pg_temp.common(70,'7a ends');
-- 7b. An invalid score: both answer invalid_payload.
select pg_temp.src(71); select pg_temp.rcv_se(71); select pg_temp.publish(71);
select pg_temp.run(71,313,-1,13);
select is((select x.save->>'code' from run x where x.c=71),'invalid_payload','7b invalid score: invalid_payload');
select * from pg_temp.common(71,'7b'); select * from pg_temp.nowrite(71,'7b');
-- 7c. Not the owner / no user / other tournament / stale or missing revision /
--     unpublished / nesting marker. Fixture 72 (published), 73 (unpublished).
select pg_temp.src(72); select pg_temp.rcv_se(72); select pg_temp.publish(72);
select pg_temp.src(73); select pg_temp.rcv_se(73);
create temporary table s72 as select pg_temp.state(72) s,pg_temp.state(73) s3;
select pg_temp.request(2);
select is(pg_temp.call_preview(pg_temp.t(72),pg_temp.payload(pg_temp.u(72,313),7,13),0)->>'code','not_owner','7c dry run: another user: not_owner');
select is(pg_temp.call_preview(pg_temp.t(72),'{"junk":1}',0)->>'code','not_owner','7c dry run: another user with a junk payload: not_owner');
select is(pg_temp.call_save(pg_temp.t(72),pg_temp.payload(pg_temp.u(72,313),7,13),0)->>'code','not_owner','7c save: another user: not_owner');
select pg_temp.request(0);
select is(pg_temp.call_preview(pg_temp.t(72),pg_temp.payload(pg_temp.u(72,313),7,13),0)->>'code','not_owner','7c dry run: no user: not_owner');
select is(pg_temp.call_save(pg_temp.t(72),pg_temp.payload(pg_temp.u(72,313),7,13),0)->>'code','not_owner','7c save: no user: not_owner');
select pg_temp.request(1);
select is(pg_temp.call_preview(pg_temp.t(72),jsonb_set(pg_temp.payload(pg_temp.u(73,313),7,13),'{target,expected,tournament_id}',to_jsonb(pg_temp.t(72))),0)->>'code',
 'stale_target','7c dry run: a match of another tournament: stale_target');
select is(pg_temp.call_preview(pg_temp.t(72),pg_temp.payload(pg_temp.u(72,313),7,13),1)->>'code','stale_revision','7c dry run: wrong revision: stale_revision');
select is(pg_temp.call_preview(pg_temp.t(72),pg_temp.payload(pg_temp.u(72,313),7,13),null)->>'code','stale_revision','7c dry run: no revision: stale_revision');
select is(pg_temp.call_preview(pg_temp.t(72),pg_temp.payload(pg_temp.u(72,313),7,13),9007199254740992)->>'code','stale_revision','7c dry run: revision above 2^53-1: stale_revision');
select is(pg_temp.call_save(pg_temp.t(72),pg_temp.payload(pg_temp.u(72,313),7,13),1)->>'code','stale_revision','7c save: wrong revision: stale_revision');
select is(pg_temp.call_save(pg_temp.t(72),pg_temp.payload(pg_temp.u(72,313),7,13),null)->>'code','stale_revision','7c save: no revision: stale_revision');
select is(pg_temp.call_preview(pg_temp.t(73),pg_temp.payload(pg_temp.u(73,313),7,13),0)->>'code','not_published','7c dry run: unpublished: not_published');
select set_config('private.schedule_revision_markers',pg_temp.t(72)::text,true);
select is(pg_temp.call_preview(pg_temp.t(72),pg_temp.payload(pg_temp.u(72,313),7,13),0)->>'code','invalid_transaction_state','7c dry run: nesting marker set: invalid_transaction_state');
select is(current_setting('private.schedule_revision_markers',true),pg_temp.t(72)::text,'7c dry run: the nesting marker is left as it was');
select pg_temp.request(1);
select is(pg_temp.state(72),(select s from s72),'7c: none of the refused calls wrote anything (published tournament)');
select is(pg_temp.state(73),(select s3 from s72),'7c: none of the refused calls wrote anything (unpublished tournament)');

-- 7d. Dry run on a target whose stored status is playing (finishing it):
--     the resolver returns early; same code as the save.
select pg_temp.src(74); select pg_temp.rcv_se(74);
select pg_temp.res(74,313,5,3,'playing');
select pg_temp.publish(74);
select pg_temp.run(74,313,7,13);
select is((select x.save->>'code' from run x where x.c=74),'applied','7d target not done: saved without touching advancement');
select is(pg_temp.roster(74,202),array[1,2,4,5],'7d: roster unchanged');
select * from pg_temp.common(74,'7d');

-- ======================================================================
-- 8. correct_match_score_at_revision_v1
-- ======================================================================
-- 8a. Same result as v2 on two identical fixtures (80 at revision, 81 v2).
select pg_temp.src(80); select pg_temp.rcv_se(80); select pg_temp.res(80,402,13,8); select pg_temp.fill(80,202); select pg_temp.publish(80);
select pg_temp.src(81); select pg_temp.rcv_se(81); select pg_temp.res(81,402,13,8); select pg_temp.fill(81,202); select pg_temp.publish(81);
select pg_temp.request(1);
create temporary table s80 as select
 pg_temp.call_save(pg_temp.t(80),pg_temp.payload(pg_temp.u(80,313),7,13),pg_temp.rev(80)) a,
 pg_temp.call_v2(pg_temp.t(81),pg_temp.payload(pg_temp.u(81,313),7,13)) b;
select is((select a->>'code' from s80),'applied','8a: at revision: applied');
select is((select replace(a::text,'f4800080','f4800081')::jsonb from s80),(select b from s80),'8a: the result equals v2''s on an identical fixture');
select is(replace(pg_temp.entries_json(80,202)::text,'f4800080','f4800081')::jsonb,pg_temp.entries_json(81,202),'8a: same entries as v2');
select is(
 (select replace(jsonb_agg(jsonb_build_array(match_key,team_a_id,team_b_id,score_a,score_b,status) order by match_key)::text,'f4800080','f4800081') from public.matches where tournament_id=pg_temp.t(80)),
 (select jsonb_agg(jsonb_build_array(match_key,team_a_id,team_b_id,score_a,score_b,status) order by match_key)::text from public.matches where tournament_id=pg_temp.t(81)),
 '8a: same matches as v2');
select is(pg_temp.rev(80),pg_temp.rev(81),'8a: same revision as v2');
-- 8b. Wrong revision: stale_revision, nothing written.
select pg_temp.src(82); select pg_temp.rcv_se(82); select pg_temp.publish(82);
create temporary table s82 as select pg_temp.state(82) s;
select is(pg_temp.call_save(pg_temp.t(82),pg_temp.payload(pg_temp.u(82,313),7,13),pg_temp.rev(82)+1)->>'code','stale_revision','8b: revision ahead: stale_revision');
select is(pg_temp.call_save(pg_temp.t(82),pg_temp.payload(pg_temp.u(82,313),7,13),-1)->>'code','stale_revision','8b: negative revision: stale_revision');
select is(pg_temp.state(82),(select s from s82),'8b: nothing written');
-- 8c. Privileges and definitions of the two new functions.
select ok(not has_function_privilege('anon','public.preview_score_advancement_v1(uuid,jsonb,bigint)','execute'),'8c dry run: anon cannot execute');
select ok(not has_function_privilege('service_role','public.preview_score_advancement_v1(uuid,jsonb,bigint)','execute'),'8c dry run: service_role cannot execute');
select ok(has_function_privilege('authenticated','public.preview_score_advancement_v1(uuid,jsonb,bigint)','execute'),'8c dry run: authenticated can execute');
select ok(not has_function_privilege('anon','public.correct_match_score_at_revision_v1(uuid,jsonb,bigint)','execute'),'8c save: anon cannot execute');
select ok(not has_function_privilege('service_role','public.correct_match_score_at_revision_v1(uuid,jsonb,bigint)','execute'),'8c save: service_role cannot execute');
select ok(has_function_privilege('authenticated','public.correct_match_score_at_revision_v1(uuid,jsonb,bigint)','execute'),'8c save: authenticated can execute');
select is((select array_agg(p.proname::text||':'||p.prosecdef||':'||array_to_string(p.proconfig,',')||':'||pg_get_userbyid(p.proowner)||':'||coalesce(array_to_string(p.proacl,','),'') order by p.proname)
 from pg_proc p where p.oid in ('public.preview_score_advancement_v1(uuid,jsonb,bigint)'::regprocedure,'public.correct_match_score_at_revision_v1(uuid,jsonb,bigint)'::regprocedure)),
 array['correct_match_score_at_revision_v1:true:search_path="":postgres:postgres=X/postgres,authenticated=X/postgres',
       'preview_score_advancement_v1:true:search_path="":postgres:postgres=X/postgres,authenticated=X/postgres'],
 '8c: security definer, empty search_path, owned by postgres, execute for authenticated only');
select ok((select prosrc !~* '\m(insert|update|delete|set_config|truncate|merge)\M' from pg_proc where oid='public.preview_score_advancement_v1(uuid,jsonb,bigint)'::regprocedure),'8c: the dry run has no DML and no set_config');
select ok((select bool_and(prosrc not like '%stage_group_confirmation%') from pg_proc where oid in ('public.preview_score_advancement_v1(uuid,jsonb,bigint)'::regprocedure,
 'public.correct_match_score_at_revision_v1(uuid,jsonb,bigint)'::regprocedure,'private.atomic_score_resolve_v1(uuid,uuid,integer,integer,jsonb,public.match_status)'::regprocedure)),
 '8c: neither the resolver nor the new functions mention stage_group_confirmation');

-- ======================================================================
-- 9. confirm_stage_group_v1 after advancement
-- ======================================================================
create function pg_temp.rk(c integer,teams integer[]) returns jsonb language sql immutable as $$
 select jsonb_agg(jsonb_build_object('teamId',pg_temp.tm(c,t),'rank',r) order by r) from unnest(teams) with ordinality x(t,r); $$;
create function pg_temp.confirm(c integer,rev bigint,sn integer,grp integer,ranking jsonb) returns jsonb language plpgsql as $$
declare r jsonb; begin
 perform pg_temp.request(1); -- each call is its own request (fresh nesting marker)
 set local role authenticated; r:=public.confirm_stage_group_v1(pg_temp.t(c),rev,pg_temp.u(c,sn),grp,ranking); reset role;
 raise notice 'confirm: %',r; return r; end; $$;
create function pg_temp.unconfirm(c integer,rev bigint,sn integer,grp integer) returns jsonb language plpgsql as $$
declare r jsonb; begin
 perform pg_temp.request(1);
 set local role authenticated; r:=public.unconfirm_stage_group_v1(pg_temp.t(c),rev,pg_temp.u(c,sn),grp); reset role;
 raise notice 'unconfirm: %',r; return r; end; $$;
create function pg_temp.stored(c integer,grp integer) returns jsonb language sql stable as $$
 select ranking from public.stage_group_confirmations where stage_id=pg_temp.u(c,201) and group_no=grp; $$;
-- 90: advancement submitted (stage 202 has entries); group 1 has a
-- non-legacy record, group 2 a legacy marker. 91: submitted, no record.
-- 92: not submitted.
select pg_temp.src(90); select pg_temp.rcv_se(90); select pg_temp.publish(90);
select pg_temp.src(91); select pg_temp.rcv_se(91); select pg_temp.publish(91);
select pg_temp.src(92); select pg_temp.publish(92);
set local session_replication_role=replica;
insert into public.stage_group_confirmations(tournament_id,stage_id,group_no,ranking,legacy,confirmed_by,confirmed_at) values
 (pg_temp.t(90),pg_temp.u(90,201),1,(select jsonb_agg(jsonb_build_object('rank',r,'teamId',pg_temp.tm(90,t)::text) order by r,pg_temp.tm(90,t)) from unnest(array[1,2,3]) with ordinality x(t,r)),false,pg_temp.u(0,1),'2026-11-01'),
 (pg_temp.t(90),pg_temp.u(90,201),2,null,true,null,'2026-11-01');
set local session_replication_role=origin;
select pg_temp.request(1);
create temporary table s90 as select pg_temp.rev(90) r0;
select is(pg_temp.confirm(90,pg_temp.rev(90),201,1,pg_temp.rk(90,array[2,1,3]))->>'status','ok','9: submitted, non-legacy record, different ranking: ok');
select is(pg_temp.rev(90),(select r0+1 from s90),'9: revision bumped once');
select is(pg_temp.stored(90,1),(select jsonb_agg(jsonb_build_object('rank',r,'teamId',pg_temp.tm(90,t)::text) order by r) from unnest(array[2,1,3]) with ordinality x(t,r)),'9: the new ranking is stored');
select is(pg_temp.confirm(90,pg_temp.rev(90),201,1,pg_temp.rk(90,array[1,2,3]))->>'status','ok','9: replacing a record that is still valid with another ranking is also ok (expected)');
create temporary table s90b as select pg_temp.state(90) s;
select is(pg_temp.confirm(90,pg_temp.rev(90),201,1,pg_temp.rk(90,array[1,2,3]))->>'status','advancement_submitted','9: same ranking: advancement_submitted');
select is(pg_temp.confirm(90,pg_temp.rev(90)-1,201,1,pg_temp.rk(90,array[2,1,3]))->>'status','stale_revision','9: old revision: stale_revision');
select is(pg_temp.confirm(90,pg_temp.rev(90),201,2,pg_temp.rk(90,array[5,4,6]))->>'status','advancement_submitted','9: legacy marker: advancement_submitted');
select is(pg_temp.confirm(90,pg_temp.rev(90),201,1,pg_temp.rk(90,array[2,1,4]))->>'status','invalid_ranking','9: a team outside the group: invalid_ranking');
select is(pg_temp.confirm(90,pg_temp.rev(90),201,1,jsonb_build_array(jsonb_build_object('teamId',pg_temp.tm(91,2),'rank',1),jsonb_build_object('teamId',pg_temp.tm(90,1),'rank',2),jsonb_build_object('teamId',pg_temp.tm(90,3),'rank',3)))->>'status',
 'invalid_ranking','9: a team of another tournament: invalid_ranking');
select pg_temp.request(1);
select is(public.confirm_stage_group_v1(pg_temp.t(90),pg_temp.rev(90),pg_temp.u(91,201),1,pg_temp.rk(91,array[2,1,3]))->>'status','not_found','9: a stage of another tournament: not_found');
select is(pg_temp.unconfirm(90,pg_temp.rev(90),201,1)->>'status','advancement_submitted','9: unconfirm after advancement: still advancement_submitted');
select is(pg_temp.state(90),(select s from s90b),'9: none of the refusals wrote anything');
select is(pg_temp.confirm(91,pg_temp.rev(91),201,1,pg_temp.rk(91,array[2,1,3]))->>'status','advancement_submitted','9: submitted, no record: advancement_submitted');
select is(pg_temp.stored(91,1),null,'9: still no record');
select is(pg_temp.confirm(92,pg_temp.rev(92),201,1,pg_temp.rk(92,array[1,2,3]))->>'status','ok','9: not submitted: ok (unchanged)');
select is(pg_temp.confirm(92,pg_temp.rev(92),201,1,pg_temp.rk(92,array[1,2,3]))->>'status','ok','9: not submitted, same ranking again: ok (unchanged)');
select is(pg_temp.unconfirm(92,pg_temp.rev(92),201,1)->>'status','ok','9: not submitted, unconfirm: ok (unchanged)');

select * from finish();
rollback;
