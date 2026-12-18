#!/usr/bin/env bash
# S1b commits and removes synthetic fixtures in the disposable stack only.
set -euo pipefail

readonly container=supabase_db_organizer_v2_throwaway
cd "$(dirname "$0")/../.."
[[ -z "${DOCKER_CONTEXT:-}" && -z "${DOCKER_HOST:-}" ]]
[[ "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" == unix:///* ]]
[[ "$(docker inspect --format '{{.State.Running}} {{index .Config.Labels "com.supabase.cli.project"}} {{index .Config.Labels "com.supabase.cli.workdir"}}' "$container")" == \
  "true organizer_v2_throwaway $PWD" ]]
[[ "$(docker port "$container" 5432/tcp | cut -d: -f2- | awk -F: '{print $NF}' | sort -u)" == '55322' ]]

exec python3 - "$container" <<'PY'
import json
import selectors
import subprocess
import sys
import time
from uuid import uuid4

CONTAINER = sys.argv[1]
PSQL = [
    "docker", "exec", "-i", CONTAINER,
    "psql", "-X", "-qAt", "-U", "postgres", "-d", "postgres",
    "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose",
]


def query(sql):
    run = subprocess.run(PSQL, input=sql, text=True, capture_output=True, timeout=15)
    if run.returncode:
        raise RuntimeError(run.stderr)
    return run.stdout.strip()


class Session:
    def __init__(self):
        self.process = subprocess.Popen(
            PSQL, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT
        )
        self.pending = b""

    def send(self, sql):
        self.process.stdin.write(sql.encode() + b"\n")
        self.process.stdin.flush()

    def until(self, marker):
        deadline = time.monotonic() + 15
        output = []
        with selectors.DefaultSelector() as selector:
            selector.register(self.process.stdout, selectors.EVENT_READ)
            while time.monotonic() < deadline:
                line, separator, rest = self.pending.partition(b"\n")
                if separator:
                    self.pending = rest
                    value = line.decode()
                    if value == marker:
                        return output
                    output.append(value)
                    continue
                if not selector.select(max(0, deadline - time.monotonic())):
                    break
                chunk = self.process.stdout.read1(8192)
                if not chunk:
                    break
                self.pending += chunk
        raise RuntimeError(f"Expected {marker!r}, got {output}")

    def close(self):
        self.process.stdin.close()
        try:
            self.process.wait(timeout=12)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait(timeout=5)
        finally:
            self.process.stdout.close()


def race(first, second):
    owner, tournament, division, stage, day, court1, court2, a, b, *teams = [str(uuid4()) for _ in range(13)]
    tag = f"s1b_{tournament.replace('-', '')}"
    moved_at = "2026-08-15T01:15:00Z"
    team_rows = ",".join(f"('{team}','{tournament}','{division}',{i},'Team {i}')" for i, team in enumerate(teams, 1))
    revision = int(query(f"""
      begin;
      insert into auth.users(id,email) values ('{owner}','{owner}@example.test');
      insert into public.tournaments(id,owner_id,name,public_slug) values ('{tournament}','{owner}','S1b concurrency','{tournament}');
      insert into public.divisions(id,tournament_id,name,division_order) values ('{division}','{tournament}','Open',1);
      insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
      values ('{stage}','{tournament}','{division}',1,'Round robin','round_robin',
        '{{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{{"mode":"timed","minutes":40,"bufferMinutes":10}}}}');
      insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute)
      values ('{day}','{tournament}','2026-08-15',1,480,1320);
      insert into public.division_days(tournament_id,division_id,event_day_id) values ('{tournament}','{division}','{day}');
      insert into public.courts(id,tournament_id,court_no) values ('{court1}','{tournament}',1),('{court2}','{tournament}',2);
      insert into public.division_courts(tournament_id,division_id,court_id,court_no)
      values ('{tournament}','{division}','{court1}',1),('{tournament}','{division}','{court2}',2);
      insert into public.teams(id,tournament_id,division_id,team_no,name) values {team_rows};
      insert into public.matches
        (id,tournament_id,division_id,stage_id,match_key,round_no,group_no,court_no,scheduled_at,exact_time,match_no,team_a_id,team_b_id)
      values ('{a}','{tournament}','{division}','{stage}','rr:g1:r1:m1',1,1,1,'2026-08-15T01:00:00Z',true,1,'{teams[0]}','{teams[1]}'),
             ('{b}','{tournament}','{division}','{stage}','rr:g1:r1:m2',1,1,2,'2026-08-15T01:25:00Z',true,2,'{teams[2]}','{teams[3]}');
      update public.tournaments set published_at=now(), is_public=true where id='{tournament}';
      commit;
      select schedule_revision from public.tournaments where id='{tournament}';
    """))

    def request(name):
        return f"""
          set application_name='{tag}_{name}';
          begin;
          set local statement_timeout='12s';
          set local request.jwt.claim.sub='{owner}';
          set local request.jwt.claims='{{"sub":"{owner}","role":"authenticated"}}';
          set local role authenticated;
        """

    def rpc(kind, expected_revision, at=moved_at):
        if kind == "adjust":
            return f"public.adjust_match_v1('{tournament}','{division}','{a}',{expected_revision},2,'{at}',true)"
        if kind == "call":
            payload = json.dumps([dict(match_id=b, court_no=2)])
            return f"public.apply_match_calls_v1('{tournament}',{expected_revision},'{payload}'::jsonb,'[]'::jsonb)"
        if kind == "cancel":
            return f"public.cancel_match_call_v1('{tournament}',{expected_revision},'{b}')"
        expectation = dict(id=b, tournament_id=tournament, division_id=division, stage_id=stage,
                           match_key="rr:g1:r1:m2", team_a_id=teams[2], team_b_id=teams[3],
                           score_a=None, score_b=None, end_scores=None, status="pending", actual_started_at=None)
        payload = json.dumps(dict(version=1, action="start", expected=expectation))
        return f"public.set_match_start_v2('{tournament}','{payload}'::jsonb)"

    def perform(kind, expected_revision, at=moved_at):
        return json.loads(query(request("retry") + f"select {rpc(kind, expected_revision, at)}; commit;"))

    label = f"{first} / {second}"
    sessions = []
    try:
        if first == "cancel":
            assert perform("call", revision)["ok"], label
            revision += 1
        left, right = Session(), Session()
        sessions.extend([left, right])
        left.send(request("left") + f"select {rpc(first, revision)}; select 'winner_holds_transaction';")
        raw_winner, = left.until("winner_holds_transaction")
        assert json.loads(raw_winner)["ok"] is True, (label, raw_winner)
        right.send(request("right") + f"select {rpc(second, revision)}; commit; select 'waiter_finished';")

        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            waiting = query(f"""
              select exists (
                select 1 from pg_stat_activity waiter
                join pg_stat_activity winner on winner.pid = any(pg_blocking_pids(waiter.pid))
                where waiter.application_name='{tag}_right' and winner.application_name='{tag}_left'
                  and waiter.wait_event_type='Lock' and waiter.wait_event='advisory'
              );
            """)
            if waiting == "t":
                break
            time.sleep(0.07)
        else:
            raise RuntimeError(f"{label}: never observed the waiter blocked on the advisory lock")

        left.send("commit; select 'winner_committed';")
        left.until("winner_committed")
        raw_waiter, = right.until("waiter_finished")
        waiter = json.loads(raw_waiter)
        if second == "start":
            # v2 starts carry a match-state CAS instead of a revision token.
            assert waiter["ok"] is True, (label, waiter)
            retried = perform("adjust", revision + 2, "2026-08-15T01:20:00Z")
            assert retried["code"] == "court_overlap_active", (label, retried)
            expected_revision = revision + 2
        else:
            assert waiter.get("code") == "stale_revision", (label, waiter)
            retried = perform(second, revision + 1)
            if first in {"call", "start"}:
                assert retried.get("code") == "court_overlap_active", (label, retried)
                assert [item["match_id"] for item in retried["blocked_matches"]] == [b], (label, retried)
                expected_revision = revision + 1
            else:
                assert retried["ok"] is True, (label, retried)
                expected_revision = revision + 2

        state = json.loads(query(f"""
          select jsonb_build_object(
            'revision', (select schedule_revision from public.tournaments where id='{tournament}'),
            'court', (select court_no from public.matches where id='{a}'),
            'called', exists (select 1 from public.match_calls where match_id='{b}'),
            'status', (select status from public.matches where id='{b}')
          );
        """))
        expected = dict(revision=expected_revision, court=1 if first in {"call", "start"} else 2,
                        called="call" in (first, second), status="playing" if "start" in (first, second) else "pending")
        assert state == expected, (label, state)
        print(f"PASS {label}: observed an advisory lock wait, verified retry and final revision")
    finally:
        for session in sessions:
            session.close()
        query(f"""
          begin;
          set local request.jwt.claim.sub='{owner}';
          set local request.jwt.claims='{{"sub":"{owner}","role":"authenticated"}}';
          update public.tournaments set published_at=null,is_public=false
            where id='{tournament}' and owner_id='{owner}' and public_slug='{tournament}';
          delete from public.tournaments where id='{tournament}' and owner_id='{owner}' and public_slug='{tournament}';
          delete from auth.users where id='{owner}' and email='{owner}@example.test';
          commit;
        """)


for first, second in [("call", "adjust"), ("adjust", "call"), ("start", "adjust"), ("adjust", "start"), ("cancel", "adjust")]:
    race(first, second)
PY
