#!/usr/bin/env bash
# Foreground harness; child DB sessions are bounded, waited and cleaned up.
# Only fresh UUID fixture parents are committed/deleted. Never run in rollback runner.
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 - <<'PY'
import pathlib, subprocess, uuid, time
prefix=uuid.uuid4().hex[:8]
container='supabase_db_Sports_Tournament_Management'
base=['docker','exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres']
def sql(s):
 r=subprocess.run(base,input=s,text=True,capture_output=True,timeout=45)
 if r.returncode: raise RuntimeError(r.stderr)
 return r.stdout.strip()
def id(n): return f'{prefix}-0000-4000-8000-{n:012d}'
tid=id(101); mid=id(1101); owner=id(1)
fixture=pathlib.Path('supabase/tests/match_called_push_test.sql').read_text().split('-- Reset only fixture')[0]
fixture=fixture.replace('begin;','').replace('select no_plan();','').replace('f3200000',prefix).replace('s1-owner-',prefix+'-owner-').replace('s1-calls-',prefix+'-calls-')
# Unique IDs and slugs: collision refusal precedes all mutation.
assert sql(f"select count(*) from auth.users where id in ('{id(1)}','{id(2)}')")=='0'
assert sql(f"select count(*) from public.tournaments where id in ({','.join(repr(id(100+t)) for t in range(1,6))})")=='0'
children=[]
try:
 sql('begin;'+fixture+'commit;')
 # Seed two historical calls; claim+sent keeps every quota row counted.
 sql(f"insert into public.push_outbox(kind,tournament_id,match_id,claimed_at,sent_at) select 'match_called','{tid}','{mid}',now(),now() from generate_series(1,2)")
 def request(): return f"set local request.jwt.claim.sub='{owner}'; set local request.jwt.claims='{{\"sub\":\"{owner}\",\"role\":\"authenticated\"}}'; set local private.schedule_revision_markers='';"
 payload=f"'[{{\"match_id\":\"{mid}\",\"court_no\":1}}]'::jsonb"
 def call(): return f"select public.call_matches_v1('{tid}',(select schedule_revision from public.tournaments where id='{tid}'),{payload})->>'code';"
 a_tag='s8a_A_'+prefix; b_tag='s8a_B_'+prefix
 # A holds the real RPC lock until B is demonstrably waiting on it.
 a=f"""set application_name='{a_tag}'; begin;
 select pg_advisory_xact_lock(hashtextextended('{tid}',684033561924879125::bigint));
 do $$ declare deadline timestamptz:=clock_timestamp()+interval '15 seconds'; begin loop
 perform pg_stat_clear_snapshot();
 exit when exists(select 1 from pg_stat_activity where application_name='{b_tag}' and wait_event='advisory');
 if clock_timestamp()>deadline then raise exception 'waiter timeout'; end if;
 perform pg_sleep(0.02); end loop; end $$;
 {request()} set local role authenticated; {call()}
 reset role; select set_config('private.schedule_revision_markers','',true); set local role authenticated; select public.cancel_match_call_v1('{tid}',(select schedule_revision from public.tournaments where id='{tid}'),'{mid}')->>'code';
 commit;"""
 pa=subprocess.Popen(base,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True);children.append(pa)
 pa.stdin.write(a);pa.stdin.close();pa.stdin=None
 deadline=time.monotonic()+15
 while sql(f"select exists(select 1 from pg_locks l join pg_stat_activity a on a.pid=l.pid where a.application_name='{a_tag}' and l.locktype='advisory' and l.granted)")!='t':
  if time.monotonic()>deadline: raise RuntimeError('A lock timeout')
  time.sleep(.02)
 bcall=call().replace("(select schedule_revision from public.tournaments where id=","(select schedule_revision+2 from public.tournaments where id=")
 b=f"set application_name='{b_tag}';begin;{request()}set local role authenticated;{bcall}commit;"
 pb=subprocess.Popen(base,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True);children.append(pb)
 bo,be=pb.communicate(b,timeout=30);ao,ae=pa.communicate(timeout=30)
 assert pa.returncode==pb.returncode==0,(ae,be)
 assert ao.splitlines().count('applied')==2,ao
 assert bo.strip()=='applied',bo
 assert sql(f"select count(*) from public.push_outbox where kind='match_called' and match_id='{mid}'")=='3'
 assert sql(f"select count(*) from public.match_calls where match_id='{mid}'")=='1'
 assert sql(f"select count(*) from public.push_outbox where kind='match_called' and match_id='{mid}' and last_error='cancelled'")=='1'
 print('PASS: two concurrent RPC transactions compete for final quota; both calls succeed, only third notification exists, cancelled history still counts')
finally:
 for p in children:
  if p.poll() is None: p.kill();p.communicate(timeout=5)
 sql(f"begin;set local session_replication_role=replica;update public.tournaments set published_at=null,is_public=false where owner_id in ('{id(1)}','{id(2)}');set local session_replication_role=origin;delete from public.tournaments where owner_id in ('{id(1)}','{id(2)}');delete from auth.users where id in ('{id(1)}','{id(2)}');commit;")
PY
