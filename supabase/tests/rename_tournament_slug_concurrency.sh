#!/usr/bin/env bash
# M42 two-session race (plan docs/publish-page-410-plan.md §P2). Commits on
# purpose, so it needs M42 applied to the local DB and is NOT run through
# scripts/pgtap-rollback-run.sh. Foreground only; child sessions are always
# joined or killed. Uses its own UUIDs/codes only and removes them afterwards.
#
# While A's rename S->T is uncommitted, B tries to take S (INSERT, then in a
# second round T via the RPC). B must wait on the slug advisory lock (not on
# the unique index), and fail once A commits; the code ends up on no
# tournament other than A's.
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 - <<'PY'
import subprocess,time,uuid
prefix=uuid.uuid4().hex[:8]
def id(n): return f'{prefix}-0000-4000-8000-{n:012d}'
base=['docker','exec','-i','supabase_db_Sports_Tournament_Management','psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres']
def sql(s):
 p=subprocess.run(base,input=s,text=True,capture_output=True,timeout=45)
 if p.returncode: raise RuntimeError(p.stderr)
 return p.stdout.strip()
def claims(u): return (f"select set_config('request.jwt.claim.sub','{id(u)}',true),"
 f"set_config('request.jwt.claims','{{\"sub\":\"{id(u)}\",\"role\":\"authenticated\"}}',true);")
S=f'm42c-{prefix}-s';T=f'm42c-{prefix}-t';U=f'm42c-{prefix}-u';B=f'm42c-{prefix}-b'
tag_a='m42_a_'+prefix;tag_b='m42_b_'+prefix
children=[]
fixtures=False
def hold_and_commit(rename_to):
 # A renames, then (as postgres) waits until B blocks on an advisory lock, then commits.
 return f"""set application_name='{tag_a}';begin;{claims(1)}set local role authenticated;
 select public.rename_tournament_slug_v1('{id(10)}','{rename_to}');reset role;
 do $$declare deadline timestamptz:=clock_timestamp()+interval '15 seconds';begin loop
 perform pg_stat_clear_snapshot();exit when exists(select 1 from pg_stat_activity where application_name='{tag_b}' and wait_event_type='Lock' and wait_event='advisory');
 if clock_timestamp()>deadline then raise exception 'waiter timeout';end if;perform pg_sleep(.02);end loop;end$$;
 commit;"""
def race(a_script,b_script):
 pa=subprocess.Popen(base,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True);children.append(pa)
 pa.stdin.write(a_script);pa.stdin.close();pa.stdin=None
 deadline=time.monotonic()+15
 # The rename has returned once A holds all three: its tournament lock and both slug locks.
 while sql(f"select count(*)>=3 from pg_locks l join pg_stat_activity a on a.pid=l.pid where a.application_name='{tag_a}' and l.locktype='advisory' and l.granted")!='t':
  if time.monotonic()>deadline: raise RuntimeError('holder timeout')
  time.sleep(.02)
 pb=subprocess.Popen(base,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True);children.append(pb)
 bo,be=pb.communicate(f"set application_name='{tag_b}';"+b_script,timeout=30)
 ao,ae=pa.communicate(timeout=30)
 return pa.returncode,ao,ae,pb.returncode,bo,be
try:
 assert sql("select to_regprocedure('public.rename_tournament_slug_v1(uuid,text)') is not null")=='t','apply M42 to the local DB first (npx supabase migration up --local)'
 assert sql(f"select count(*) from auth.users where id in ('{id(1)}','{id(2)}')")=='0'
 sql(f"""begin;insert into auth.users(id,email) values('{id(1)}','{prefix}-owner@example.test'),('{id(2)}','{prefix}-other@example.test');
 insert into public.tournaments(id,owner_id,name,public_slug) values('{id(10)}','{id(1)}','{prefix} A','{S}'),('{id(20)}','{id(2)}','{prefix} B','{B}');commit;""")
 fixtures=True

 # Round 1: A renames S->T; B INSERTs a new tournament with S.
 ar,ao,ae,br,bo,be=race(hold_and_commit(T),
  f"begin;{claims(2)}set local role authenticated;insert into public.tournaments(owner_id,name,public_slug) values('{id(2)}','{prefix} grab','{S}');commit;")
 assert ar==0 and ao.splitlines()[-1]=='ok',(ao,ae)
 assert br!=0 and 'tournament public_slug retired' in be,(bo,be)
 assert sql(f"select count(*) from public.tournaments where public_slug='{S}'")=='0'
 assert sql(f"select public_slug from public.tournaments where id='{id(10)}'")==T
 assert sql(f"select tournament_id from private.retired_slugs where slug='{S}'")==id(10)
 print('PASS: INSERT of S waits on the slug lock behind the uncommitted rename and fails 23505 retired; S is on no tournament')

 # Round 2: A renames T->U; B renames its own tournament to T through the RPC.
 ar,ao,ae,br,bo,be=race(hold_and_commit(U),
  f"begin;{claims(2)}set local role authenticated;select public.rename_tournament_slug_v1('{id(20)}','{T}');commit;")
 assert ar==0 and ao.splitlines()[-1]=='ok',(ao,ae)
 assert br==0 and bo.splitlines()[-1]=='taken',(bo,be)
 assert sql(f"select count(*) from public.tournaments where public_slug in ('{S}','{T}')")=='0'
 assert sql(f"select public_slug from public.tournaments where id='{id(20)}'")==B
 assert sql(f"select string_agg(result,',' order by id) from private.slug_rename_attempts where tournament_id='{id(20)}'")=='taken'
 print('PASS: RPC rename to T waits on the slug lock behind the uncommitted rename and returns taken; T is on no tournament')
finally:
 for p in children:
  if p.poll() is None:p.kill();p.communicate(timeout=5)
 sql(f"select pg_terminate_backend(pid) from pg_stat_activity where application_name in ('{tag_a}','{tag_b}') and pid<>pg_backend_pid();")
 # Own fixtures only: the codes and ids above carry this run's random prefix.
 if fixtures: sql(f"""begin;delete from public.tournaments where id in ('{id(10)}','{id(20)}') or public_slug like 'm42c-{prefix}-%';
 delete from private.retired_slugs where slug like 'm42c-{prefix}-%';
 delete from private.slug_rename_attempts where tournament_id in ('{id(10)}','{id(20)}');
 delete from auth.users where id in ('{id(1)}','{id(2)}');commit;""")
PY
