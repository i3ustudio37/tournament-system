#!/usr/bin/env bash
# S12a deliberately commits synthetic fixtures in its disposable stack only.
set -euo pipefail

readonly container=supabase_db_organizer_v2_s12a
[[ "$(docker inspect --format '{{.State.Running}} {{index .Config.Labels "com.supabase.cli.project"}}' "$container")" == \
  'true organizer_v2_s12a' ]]
[[ "$(docker port "$container" 5432/tcp | cut -d: -f2- | awk -F: '{print $NF}' | sort -u)" == '55322' ]]

exec python3 - "$container" <<'PY'
import json
import re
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

    def until(self, marker, accept_serialization_error=False):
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
                    if accept_serialization_error and any(re.search(r"ERROR:\s+40001:", x) for x in output):
                        return ["40001"]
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


def race(case):
    owner, tournament, division, stage, day, court1, court2, a, b = [str(uuid4()) for _ in range(9)]
    tag = f"s12a_{tournament.replace('-', '')}"
    first_at, second_at = "2026-08-15T01:00:00Z", "2026-08-15T02:00:00Z"
    revision = query(f"""
      begin;
      insert into auth.users(id,email) values ('{owner}','{owner}@example.test');
      insert into public.tournaments(id,owner_id,name,public_slug)
      values ('{tournament}','{owner}','S12a concurrency','{tournament}');
      insert into public.divisions(id,tournament_id,name,division_order) values ('{division}','{tournament}','Open',1);
      insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
      values ('{stage}','{tournament}','{division}',1,'Round robin','round_robin','{{"format":"round_robin","pointsToWin":13}}');
      insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute)
      values ('{day}','{tournament}','2026-08-15',1,480,1320);
      insert into public.division_days(tournament_id,division_id,event_day_id)
      values ('{tournament}','{division}','{day}');
      insert into public.courts(id,tournament_id,court_no)
      values ('{court1}','{tournament}',1),('{court2}','{tournament}',2);
      insert into public.division_courts(tournament_id,division_id,court_id,court_no)
      values ('{tournament}','{division}','{court1}',1),('{tournament}','{division}','{court2}',2);
      insert into public.matches
        (id,tournament_id,division_id,stage_id,match_key,round_no,court_no,scheduled_at,exact_time,match_no)
      values ('{a}','{tournament}','{division}','{stage}','a',1,1,'{first_at}',true,1),
             ('{b}','{tournament}','{division}','{stage}','b',1,2,'{second_at}',false,2);
      commit;
      select schedule_revision from public.tournaments where id='{tournament}';
    """)
    assert revision.isdecimal(), revision

    def request(name):
        return f"""
          set application_name='{tag}_{name}';
          begin;
          set local statement_timeout='12s';
          set local request.jwt.claim.sub='{owner}';
          set local request.jwt.claims='{{"sub":"{owner}","role":"authenticated"}}';
          set local role authenticated;
        """

    def rpc(name, tail=""):
        return f"public.{name}('{tournament}',{revision}{tail})"

    swap = rpc("swap_matches_v1", f",'{a}','{b}'")
    lock = rpc("set_match_locks_v1", f",array['{a}'::uuid],true")
    renumber = rpc("renumber_matches_by_time_v1")
    adjust = f"public.adjust_match_v1('{tournament}','{division}','{a}',{revision},2,'2026-08-15T01:15:00Z',true)"
    matches = [
        dict(match_key=key, round_no=1, group_no=None, team_a_id=None, team_b_id=None,
             court_no=court, scheduled_at=at, exact_time=exact, conditional=False, match_no=number)
        for key, court, at, exact, number in [
            ("a", 1, "2026-08-15T01:15:00Z", True, 1), ("b", 2, second_at, False, 2)
        ]
    ]
    payload = json.dumps(dict(version=1, division_ids=[division], renumber=[], stages=[
        dict(stage_id=stage, replace_entries=False, entries=[], matches=matches)
    ]))
    persist = rpc("persist_division_schedules_v2", f",'{payload}'::jsonb")
    requests = {
        "swap / swap": (swap, swap),
        "swap / renumber": (swap, renumber),
        "lock / v2": (lock, persist),
        "swap / adjust": (swap, adjust),
    }
    first, second = requests[case]
    sessions = []
    try:
        left = Session()
        sessions.append(left)
        right = Session()
        sessions.append(right)
        left.send(request("left") + f"select {first}; select 'winner_holds_transaction';")
        winner, = left.until("winner_holds_transaction")
        assert json.loads(winner)["ok"] is True, (case, winner)

        right.send(request("right") + f"select {second}; commit; select 'waiter_finished';")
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
            raise RuntimeError(f"{case}: no observed advisory-lock wait")

        left.send("commit; select 'winner_committed';")
        left.until("winner_committed")
        loser, = right.until("waiter_finished", accept_serialization_error=True)
        if loser != "40001":
            result = json.loads(loser)
            assert result["ok"] is False and result["code"] == "stale_revision", (case, result)
            loser = result["code"]

        state = json.loads(query(f"""
          select jsonb_build_object(
            'revision', (select schedule_revision from public.tournaments where id='{tournament}'),
            'matches', jsonb_agg(jsonb_build_array(match_key,court_no,
              to_char(scheduled_at at time zone 'UTC','HH24:MI'), exact_time, match_no,
              schedule_locked, generated_court_no, generated_scheduled_at) order by match_key)
          ) from public.matches where tournament_id='{tournament}';
        """))
        expected = [
            ["a", 1, "01:00", True, 1, True, None, None],
            ["b", 2, "02:00", False, 2, False, None, None],
        ] if case == "lock / v2" else [
            ["a", 2, "02:00", True, 1, False, None, None],
            ["b", 1, "01:00", False, 2, False, None, None],
        ]
        assert state == {"revision": int(revision) + 1, "matches": expected}, (case, state)
        print(f"PASS {case}: first writer succeeded, second returned {loser}, final rows and revision match")
    finally:
        for session in sessions:
            session.close()
        query(f"""
          begin;
          set local request.jwt.claim.sub='{owner}';
          set local request.jwt.claims='{{"sub":"{owner}","role":"authenticated"}}';
          delete from public.tournaments where id='{tournament}' and owner_id='{owner}' and public_slug='{tournament}';
          delete from auth.users where id='{owner}' and email='{owner}@example.test';
          commit;
        """)


for scenario in ("swap / swap", "swap / renumber", "lock / v2", "swap / adjust"):
    race(scenario)
PY
