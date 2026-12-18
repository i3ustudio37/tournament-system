#!/usr/bin/env bash
# M47 races with real sessions, with 20261125090000_void_match_result.sql
# applied to the local DB. Commits its own rows under a random UUID prefix and
# deletes them in `finally`. Foreground only; child sessions are always
# joined or killed.
#
#  1. void vs void on one match: second waits on the tournament lock, then
#     gets stale_revision; exactly one audit row.
#  2. a direct score write (no owner lock, as a maintenance/service session)
#     while void_match_result_v1 holds the lock gets SQLSTATE 40001 from the
#     existing revision trigger; the void commits, the write leaves nothing.
#  3. owner score RPC vs void: they serialize; the void evaluated before the
#     write gets stale_revision and writes no audit row.
#  4. a non-owner gets not_owner within 500 ms while the owner holds the lock.
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 - <<'PY'
import subprocess,time,uuid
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
def void(mid): return f"select 'void:'||(public.void_match_result_v1('{T}','{mid}',{expected(mid)},(select schedule_revision from public.tournaments where id='{T}'))->>'code');"
lock=f"pg_advisory_xact_lock(hashtextextended('{T}',684033561924879125::bigint))"
tag_a='m47_a_'+prefix;tag_b='m47_b_'+prefix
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
def reset_final():
 sql(f"begin;set local session_replication_role=replica;update public.matches set score_a=13,score_b=7,status='done' where id='{id(313)}';"
  f"delete from public.match_score_voids where tournament_id='{T}';commit;")
children=[]
try:
 assert sql(f"select count(*) from auth.users where id in ('{id(1)}','{id(2)}')")=='0'
 sql(f"""begin;
 insert into auth.users(id,email) values('{id(1)}','{prefix}-owner@example.test'),('{id(2)}','{prefix}-other@example.test');
 insert into public.tournaments(id,owner_id,name,public_slug) values('{T}','{id(1)}','Void race','{prefix}-void');
 insert into public.courts(tournament_id,court_no) values('{T}',1),('{T}',2);
 insert into public.divisions(id,tournament_id,name,division_order) values('{id(20)}','{T}','Open',1);
 insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values('{id(31)}','{T}','{id(20)}',1,'Final','single_elim',
  '{{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{{"mode":"timed","minutes":30,"bufferMinutes":5}}}}');
 insert into public.teams(id,tournament_id,division_id,name,team_no) select ('{prefix}-0000-4000-8000-'||lpad((100+n)::text,12,'0'))::uuid,'{T}','{id(20)}','Team '||n,n from generate_series(1,4)n;
 insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage) select '{T}','{id(20)}','{id(31)}',('{prefix}-0000-4000-8000-'||lpad((100+n)::text,12,'0'))::uuid,n from generate_series(1,4)n;
 insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,match_no,team_a_id,team_b_id,score_a,score_b,status,court_no,scheduled_at) values
  ('{id(311)}','{T}','{id(20)}','{id(31)}','se:r1:m1',1,1,'{id(101)}','{id(104)}',13,2,'done',1,'2026-11-25 10:00+08'),
  ('{id(312)}','{T}','{id(20)}','{id(31)}','se:r1:m2',1,2,'{id(102)}','{id(103)}',13,4,'done',2,'2026-11-25 10:00+08'),
  ('{id(313)}','{T}','{id(20)}','{id(31)}','se:r2:m1',2,3,'{id(101)}','{id(102)}',13,7,'done',1,'2026-11-25 11:00+08');
 set local session_replication_role=replica;
 update public.tournaments set published_at=now(),is_public=true where id='{T}';
 commit;""")

 # 1. void vs void
 pa=spawn(f"set application_name='{tag_a}';begin;{claims(1)}select {lock};{b_waiting()}{void(id(313))}commit;")
 wait_until(lambda:holds(tag_a),'holder')
 pb=spawn(f"set application_name='{tag_b}';begin;{claims(1)}{void(id(313))}commit;")
 bo,be=pb.communicate(timeout=30);ao,ae=pa.communicate(timeout=30)
 assert pa.returncode==pb.returncode==0,(ae,be)
 assert 'void:applied' in ao,ao
 assert 'void:stale_revision' in bo,bo
 assert sql(f"select count(*) from public.match_score_voids where tournament_id='{T}'")=='1'
 assert sql(f"select status||':'||(score_a is null)::text from public.matches where id='{id(313)}'")=='pending:true'
 print('PASS 1: concurrent cancels serialize; second gets stale_revision; exactly one audit row')

 # 2. direct score write while the void holds the lock -> 40001
 reset_final()
 pa=spawn(f"set application_name='{tag_a}';begin;{claims(1)}{void(id(313))}select pg_sleep(3);commit;")
 wait_until(lambda:holds(tag_a),'void holder')
 for who,prefix_sql in (('service session',''),('owner-context session',claims(1))):
  out=subprocess.run(base,input=f"\\set VERBOSITY verbose\nbegin;{prefix_sql}update public.matches set score_b=5 where id='{id(312)}';commit;",text=True,capture_output=True,timeout=30)
  assert out.returncode!=0 and '40001' in out.stderr and 'tournament schedule is being changed concurrently' in out.stderr,(who,out.stderr)
 ao,ae=pa.communicate(timeout=30)
 assert pa.returncode==0 and 'void:applied' in ao,(ao,ae)
 assert sql(f"select score_b from public.matches where id='{id(312)}'")=='4'
 assert sql(f"select count(*) from public.match_score_voids where tournament_id='{T}'")=='1'
 print('PASS 2: direct score write during the call gets 40001 and changes nothing; the void commits')

 # 3. owner score RPC holds the lock first; the void waits, then is stale.
 reset_final()
 score=(f"select 'score:'||(public.correct_match_score_v2('{T}',jsonb_build_object('version',1,'target',jsonb_build_object("
  f"'expected',{expected(id(313))},'next',jsonb_build_object('score_a',13,'score_b',9,'end_scores',null,'status','done'))))->>'code');")
 pa=spawn(f"set application_name='{tag_a}';begin;{claims(1)}select {lock};{b_waiting()}{score}commit;")
 wait_until(lambda:holds(tag_a),'score holder')
 pb=spawn(f"set application_name='{tag_b}';begin;{claims(1)}{void(id(313))}commit;")
 bo,be=pb.communicate(timeout=30);ao,ae=pa.communicate(timeout=30)
 assert pa.returncode==pb.returncode==0,(ae,be)
 assert 'score:applied' in ao,ao
 assert 'void:stale_revision' in bo,bo
 assert sql(f"select count(*) from public.match_score_voids where tournament_id='{T}'")=='0'
 assert sql(f"select status||':'||score_b from public.matches where id='{id(313)}'")=='done:9'
 print('PASS 3: score RPC and cancel serialize; the stale cancel leaves zero audit and the score fully applied')

 # 4. non-owner does not wait behind the owner lock
 pa=spawn(f"set application_name='{tag_a}';begin;select {lock};select pg_sleep(3);rollback;")
 wait_until(lambda:holds(tag_a),'owner holder',10)
 valid=sql(f"select {expected(id(313))}");rev=sql(f"select schedule_revision from public.tournaments where id='{T}'")
 out=sql(f"begin;set local statement_timeout='500ms';{claims(2)}set local role authenticated;"
  f"select 'void:'||(public.void_match_result_v1('{T}','{id(313)}','{valid}'::jsonb,{rev})->>'code');rollback;")
 assert out.endswith('void:not_owner'),out
 pa.communicate(timeout=10)
 print('PASS 4: non-owner returns not_owner within 500ms while the owner holds the lock')
finally:
 for p in children:
  if p.poll() is None: p.kill();p.communicate(timeout=5)
 sql(f"select pg_terminate_backend(pid) from pg_stat_activity where application_name in ('{tag_a}','{tag_b}') and pid<>pg_backend_pid();")
 sql(f"begin;set local session_replication_role=replica;update public.tournaments set published_at=null,is_public=false where id='{T}';set local session_replication_role=origin;"
  f"delete from public.tournaments where id='{T}';delete from auth.users where id in ('{id(1)}','{id(2)}');commit;")
 assert sql(f"select count(*) from public.tournaments where id='{T}'")=='0'
PY
