#!/usr/bin/env bash
# M48 races with real sessions, with 20261126090000_inplace_reseat.sql applied
# to the local DB (plan docs/result-unwind-u2-plan.md §5 item 1, "並行").
# Commits its own rows under a random UUID prefix and deletes them in
# `finally`. Foreground only; child sessions are always joined or killed.
#
# Fixture: round robin 2 groups of 3 (advance 4) -> 4-team single elimination
# seeded [1,4,2,5]; se:r1:m2 (4-2) is done, se:r1:m1 (1-5) is pending.
# Correcting 5-6 to 7-13 swaps 5 out and 6 in at seed 4.
#
#  1. dry run at revision R (5 -> 6); another session then corrects 4-5 in the
#     source stage (revision R+1, changes what the swap would be);
#     correct_match_score_at_revision_v1 at R gets stale_revision and swaps
#     nothing; a fresh dry run now answers differently.
#  2. two sessions save the same correction at the same revision: one applies,
#     the other gets stale_revision (or SQLSTATE 40001); 6 holds seed 4 once.
#  3. a non-owner gets not_owner from both new RPCs within 500 ms while the
#     owner holds the tournament lock.
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 - <<'PY'
import subprocess,time,uuid,json
prefix=uuid.uuid4().hex[:8]
def id(n): return f'{prefix}-0000-4000-8000-{n:012d}'
T=id(10)
base=['docker','exec','-i','supabase_db_Sports_Tournament_Management','psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres']
def sql(s):
 p=subprocess.run(base,input=s,text=True,capture_output=True,timeout=45)
 if p.returncode: raise RuntimeError(p.stderr)
 return p.stdout.strip()
def claims(n): return (f"select set_config('request.jwt.claim.sub','{id(n)}',true);"
 f"select set_config('request.jwt.claims','{{\"sub\":\"{id(n)}\",\"role\":\"authenticated\"}}',true);"
 "select set_config('private.schedule_revision_markers','',true);")
def expected(mid): return (f"(select jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,'stage_id',stage_id,"
 f"'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,'score_a',score_a,'score_b',score_b,'end_scores',end_scores,"
 f"'status',status,'actual_started_at',actual_started_at) from public.matches where id='{mid}')")
def payload(mid,a,b): return (f"jsonb_build_object('version',1,'target',jsonb_build_object('expected',{expected(mid)},"
 f"'next',jsonb_build_object('score_a',{a},'score_b',{b},'end_scores',null,'status','done')))")
REV=f"(select schedule_revision from public.tournaments where id='{T}')"
def preview(mid,a,b,rev=REV): return f"select 'preview:'||public.preview_score_advancement_v1('{T}',{payload(mid,a,b)},{rev})::text;"
def save(mid,a,b,rev): return f"select 'save:'||(public.correct_match_score_at_revision_v1('{T}',{payload(mid,a,b)},{rev})->>'code');"
def v2(mid,a,b): return f"select 'v2:'||(public.correct_match_score_v2('{T}',{payload(mid,a,b)})->>'code');"
lock=f"pg_advisory_xact_lock(hashtextextended('{T}',684033561924879125::bigint))"
tag_a='m48_a_'+prefix;tag_b='m48_b_'+prefix
def holds(tag): return sql(f"select exists(select 1 from pg_locks l join pg_stat_activity a on a.pid=l.pid where a.application_name='{tag}' and l.locktype='advisory' and l.granted)")=='t'
def wait_until(check,label,limit=15):
 deadline=time.monotonic()+limit
 while not check():
  if time.monotonic()>deadline: raise RuntimeError(label+' timeout')
  time.sleep(.02)
def b_waiting(): return f"""do $$declare deadline timestamptz:=clock_timestamp()+interval '15 seconds';begin loop
 perform pg_stat_clear_snapshot();exit when exists(select 1 from pg_stat_activity where application_name='{tag_b}' and wait_event='advisory');
 if clock_timestamp()>deadline then raise exception 'waiter timeout';end if;perform pg_sleep(.02);end loop;end$$;"""
def spawn(text):
 p=subprocess.Popen(base,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True);children.append(p)
 p.stdin.write(text);p.stdin.close();p.stdin=None
 return p
def team(n): return f"'{prefix}-0000-4000-8000-'||lpad((100+{n})::text,12,'0')"
def seat(s): return sql(f"select right(team_id::text,3)::integer-100 from public.stage_entries where stage_id='{id(32)}' and seed_in_stage={s}")
def roster(): return sql(f"select string_agg((right(team_id::text,3)::integer-100)::text,',' order by team_id) from public.stage_entries where stage_id='{id(32)}'")
def reset_source():
 sql(f"begin;set local session_replication_role=replica;"
  f"update public.matches set score_a=13,score_b=7,status='done' where stage_id='{id(31)}';"
  f"update public.stage_entries set team_id=('{prefix}-0000-4000-8000-'||lpad((100+5)::text,12,'0'))::uuid where stage_id='{id(32)}' and seed_in_stage=4;"
  f"update public.matches set team_b_id=('{prefix}-0000-4000-8000-'||lpad((100+5)::text,12,'0'))::uuid where id='{id(401)}';commit;")
children=[]
try:
 assert sql(f"select count(*) from auth.users where id in ('{id(1)}','{id(2)}')")=='0'
 cfg=lambda extra: "'{\"pointsToWin\":13,\"time\":{\"mode\":\"timed\",\"minutes\":30,\"bufferMinutes\":5}"+extra+"}'"
 pairs=[(301,1,2),(302,1,3),(303,2,3),(311,4,5),(312,4,6),(313,5,6)]
 rr=",".join(f"('{id(m)}','{T}','{id(20)}','{id(31)}','rr:g{1 if m<310 else 2}:r{m%10}:m1',{m%10},{m},{1 if m<310 else 2},({team(a)})::uuid,({team(b)})::uuid,13,7,'done',1,'2026-11-25 10:00+08')" for m,a,b in pairs)
 sql(f"""begin;
 insert into auth.users(id,email) values('{id(1)}','{prefix}-owner@example.test'),('{id(2)}','{prefix}-other@example.test');
 insert into public.tournaments(id,owner_id,name,public_slug) values('{T}','{id(1)}','Reseat race','{prefix}-reseat');
 insert into public.courts(tournament_id,court_no) values('{T}',1),('{T}',2);
 insert into public.divisions(id,tournament_id,name,division_order) values('{id(20)}','{T}','Open',1);
 insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
  ('{id(31)}','{T}','{id(20)}',1,'Groups','round_robin',{cfg(',"format":"round_robin","groupCount":2,"advanceCount":4,"tiebreakRule":"h2h-ratio-v1"')}),
  ('{id(32)}','{T}','{id(20)}',2,'Final','single_elim',{cfg(',"format":"single_elim","placementScope":2')});
 insert into public.teams(id,tournament_id,division_id,name,team_no) select ({team('n')})::uuid,'{T}','{id(20)}','Team '||n,n from generate_series(1,6)n;
 insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
  select '{T}','{id(20)}','{id(31)}',({team('n')})::uuid,(n-1)/3+1,n from generate_series(1,6)n;
 insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
  select '{T}','{id(20)}','{id(32)}',({team('t')})::uuid,null,s from unnest(array[1,4,2,5]) with ordinality x(t,s);
 set local session_replication_role=replica;
 insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no,scheduled_at) values {rr};
 insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,score_a,score_b,status,court_no,scheduled_at,actual_started_at) values
  ('{id(401)}','{T}','{id(20)}','{id(32)}','se:r1:m1',1,401,({team(1)})::uuid,({team(5)})::uuid,null,null,'pending',1,'2026-11-25 12:00+08',null),
  ('{id(402)}','{T}','{id(20)}','{id(32)}','se:r1:m2',1,402,({team(4)})::uuid,({team(2)})::uuid,13,8,'done',2,'2026-11-25 12:00+08','2026-11-25 12:00+08'),
  ('{id(403)}','{T}','{id(20)}','{id(32)}','se:r2:m1',2,403,null,({team(4)})::uuid,null,null,'pending',1,'2026-11-25 13:00+08',null);
 update public.tournaments set published_at=now(),is_public=true where id='{T}';
 commit;""")
 assert seat(4)=='5',seat(4)

 # 1. dry run, then a concurrent source correction, then the stale save.
 out=sql(f"begin;{claims(1)}{preview(id(313),7,13)}rollback;")
 p=json.loads(out.split('preview:',1)[1])
 assert p['ok'] is True and [ (s['seed_in_stage'],s['out_team_id'][-3:],s['in_team_id'][-3:]) for s in p['swaps']]==[(4,'105','106')],p
 R=p['revision']
 o=sql(f"begin;{claims(1)}{v2(id(311),7,13)}commit;")
 assert o.endswith('v2:applied'),o
 o=sql(f"begin;{claims(1)}{save(id(313),7,13,R)}commit;")
 assert o.endswith('save:stale_revision'),o
 assert seat(4)=='5' and roster()=='1,2,4,5',(seat(4),roster())
 assert sql(f"select score_a||'-'||score_b from public.matches where id='{id(313)}'")=='13-7'
 out=sql(f"begin;{claims(1)}{preview(id(313),7,13)}rollback;")
 p2=json.loads(out.split('preview:',1)[1])
 assert p2!=p and not (p2.get('ok') is True and p2.get('swaps')==p['swaps']),p2
 print('PASS 1: a source correction between dry run and save makes the save stale_revision; nothing swapped; fresh dry run differs',p2.get('code',p2.get('swaps')))

 # 2. two simultaneous saves at the same revision.
 reset_source()
 R=sql(f"select schedule_revision from public.tournaments where id='{T}'")
 pa=spawn(f"set application_name='{tag_a}';begin;{claims(1)}select {lock};{b_waiting()}{save(id(313),7,13,R)}commit;")
 wait_until(lambda:holds(tag_a),'holder')
 pb=spawn(f"set application_name='{tag_b}';begin;{claims(1)}{save(id(313),7,13,R)}commit;")
 bo,be=pb.communicate(timeout=30);ao,ae=pa.communicate(timeout=30)
 assert pa.returncode==0 and 'save:applied' in ao,(ao,ae)
 assert (pb.returncode==0 and 'save:stale_revision' in bo) or '40001' in be,(bo,be)
 assert seat(4)=='6' and roster()=='1,2,4,6',(seat(4),roster())
 assert sql(f"select count(*) from public.stage_entries where stage_id='{id(32)}'")=='4'
 assert sql(f"select right(team_b_id::text,3) from public.matches where id='{id(401)}'")=='106'
 assert sql(f"select score_a||'-'||score_b||':'||status from public.matches where id='{id(402)}'")=='13-8:done'
 assert sql(f"select schedule_revision from public.tournaments where id='{T}'")==str(int(R)+1)
 print('PASS 2: concurrent saves serialize; one applies, the other is stale; 6 holds seed 4 once; the started match is untouched')

 # 3. non-owner does not wait behind the owner lock.
 pa=spawn(f"set application_name='{tag_a}';begin;select {lock};select pg_sleep(3);rollback;")
 wait_until(lambda:holds(tag_a),'owner holder',10)
 rev=sql(f"select schedule_revision from public.tournaments where id='{T}'")
 for call in (preview(id(312),7,13,rev),save(id(312),7,13,rev)):
  out=sql(f"begin;set local statement_timeout='500ms';{claims(2)}set local role authenticated;{call}rollback;")
  assert '"not_owner"' in out or out.endswith(':not_owner'),out
 pa.communicate(timeout=10)
 print('PASS 3: non-owner gets not_owner from both RPCs within 500ms while the owner holds the lock')
finally:
 for p in children:
  if p.poll() is None: p.kill();p.communicate(timeout=5)
 sql(f"select pg_terminate_backend(pid) from pg_stat_activity where application_name in ('{tag_a}','{tag_b}') and pid<>pg_backend_pid();")
 sql(f"begin;set local session_replication_role=replica;update public.tournaments set published_at=null,is_public=false where id='{T}';set local session_replication_role=origin;"
  f"delete from public.tournaments where id='{T}';delete from auth.users where id in ('{id(1)}','{id(2)}');commit;")
 assert sql(f"select count(*) from public.tournaments where id='{T}'")=='0'
 assert sql(f"select count(*) from auth.users where id in ('{id(1)}','{id(2)}')")=='0'
 print('CLEANUP: tournament',T,'(cascade) and users',id(1),id(2),'deleted')
PY
