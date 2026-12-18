#!/usr/bin/env bash
# Only the labeled #185 disposable container may be used.
set -euo pipefail
container=supabase_db_organizer_v2_throwaway
project=organizer_v2_throwaway
case "$(docker context show)" in colima|desktop-linux) ;; *) exit 2 ;; esac
[[ -z "${DOCKER_HOST:-}" && -z "${DOCKER_CONTEXT:-}" ]]
docker context inspect --format '{{.Endpoints.docker.Host}}' | grep -Eq '^unix:///[^[:space:]]+$'
[[ "$(docker inspect --type container --format '{{.Name}} {{.State.Running}} {{index .Config.Labels "com.supabase.cli.project"}} {{index .Config.Labels "com.supabase.cli.workdir"}}' "$container")" == "/$container true $project $(pwd -P)" ]]
docker port "$container" 5432/tcp | awk -F: 'NF && $NF != 55322 { bad=1 } END { exit bad || NR == 0 }'

exec python3 - "$container" <<'PY'
import json
import selectors
import subprocess
import sys
import time
from contextlib import contextmanager
from uuid import uuid4

PSQL = [
    "docker", "exec", "-i", sys.argv[1],
    "psql", "-X", "-qAt", "-U", "postgres", "-d", "postgres",
    "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose",
]
SOURCE_AT = "2026-12-12T09:00:00+08:00"
TARGET_AT = "2026-12-12T09:30:00+08:00"
MATCH_KEY = "rr:g1:r1:m1"


def query(sql):
    result = subprocess.run(PSQL, input=sql, text=True, capture_output=True, timeout=15)
    if result.returncode:
        raise RuntimeError(result.stderr)
    return result.stdout.strip()


def request(actor, timeout="10s"):
    return f"""
      begin;
      set local statement_timeout='{timeout}';
      set local request.jwt.claim.sub='{actor}';
      set local role authenticated;
    """


class Session:
    def __init__(self):
        self.process = subprocess.Popen(
            PSQL, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT
        )
        self.pending = b""

    def send(self, statement):
        self.process.stdin.write((statement + "\nselect 'end_of_request';\n").encode())
        self.process.stdin.flush()

    def receive(self):
        deadline = time.monotonic() + 15
        output = []
        with selectors.DefaultSelector() as selector:
            selector.register(self.process.stdout, selectors.EVENT_READ)
            while time.monotonic() < deadline:
                line, separator, rest = self.pending.partition(b"\n")
                if separator:
                    self.pending = rest
                    value = line.decode()
                    if value == "end_of_request":
                        return output
                    output.append(value)
                    continue
                if not selector.select(max(0, deadline - time.monotonic())):
                    break
                chunk = self.process.stdout.read1(8192)
                if not chunk:
                    break
                self.pending += chunk
        raise RuntimeError(f"Expected SQL response, got {output}")

    def execute(self, statement):
        self.send(statement)
        return self.receive()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        try:
            self.process.stdin.close()
            self.process.wait(timeout=12)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait(timeout=5)
        finally:
            self.process.stdout.close()


@contextmanager
def fixture():
    owner, outsider, event, division, stage, day, court1, court2, match, a, b = (
        str(uuid4()) for _ in range(11)
    )
    try:
        query(f"""
          begin;
          insert into auth.users(id) values ('{owner}'), ('{outsider}');
          insert into public.tournaments(id,owner_id,name,public_slug)
          values ('{event}','{owner}','Draft concurrency','{event}');
          insert into public.divisions(id,tournament_id,name,division_order)
          values ('{division}','{event}','Open',1);
          insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
          values ('{stage}','{event}','{division}',1,'Round robin','round_robin',
            '{{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{{"mode":"timed","minutes":30,"bufferMinutes":5}}}}');
          insert into public.teams(id,tournament_id,division_id,name,team_no)
          values ('{a}','{event}','{division}','A',1), ('{b}','{event}','{division}','B',2);
          insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
          values ('{event}','{division}','{stage}','{a}',1,1), ('{event}','{division}','{stage}','{b}',1,2);
          insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute)
          values ('{day}','{event}','2026-12-12',1,480,1080);
          insert into public.division_days(tournament_id,division_id,event_day_id)
          values ('{event}','{division}','{day}');
          insert into public.courts(id,tournament_id,court_no)
          values ('{court1}','{event}',1), ('{court2}','{event}',2);
          insert into public.division_courts(tournament_id,division_id,court_id,court_no)
          values ('{event}','{division}','{court1}',1), ('{event}','{division}','{court2}',2);
          insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,
             team_a_id,team_b_id,court_no,scheduled_at,exact_time,match_no)
          values ('{match}','{event}','{division}','{stage}','{MATCH_KEY}',1,1,
                  '{a}','{b}',1,'{SOURCE_AT}',true,1);
          commit;
        """)
        published = json.loads(query(request(owner) + f"""
          select public.publish_tournament('{event}', schedule_revision)
          from public.tournaments where id='{event}';
          commit;
        """))
        assert published["ok"] is True, published
        changes = json.dumps([dict(match_id=match, court_no=2, scheduled_at=TARGET_AT, schedule_locked=False,
                                   expected_court_no=1, expected_scheduled_at=SOURCE_AT,
                                   expected_schedule_locked=False)])
        saved = json.loads(query(request(owner) + f"""
          select public.save_schedule_draft_v1('{event}',0,'{changes}');
          commit;
        """))
        assert saved == {"ok": True, "version": 1, "count": 1}, saved
        score_payload = json.dumps({
            "version": 1,
            "target": {
                "expected": dict(id=match, tournament_id=event, division_id=division, stage_id=stage,
                                 match_key=MATCH_KEY, team_a_id=a, team_b_id=b, score_a=None, score_b=None,
                                 end_scores=None, status="pending", actual_started_at=None),
                "next": dict(score_a=13, score_b=7, end_scores=None, status="done"),
            },
        })
        yield owner, outsider, event, match, published["revision"], changes, score_payload
    finally:
        query(f"""
          begin;
          update public.tournaments set is_public=false, published_at=null
          where id='{event}' and owner_id='{owner}' and public_slug='{event}';
          delete from public.tournaments where id='{event}' and owner_id='{owner}' and public_slug='{event}';
          delete from auth.users where id in ('{owner}','{outsider}');
          commit;
        """)


# A-5b / C-15: Keep the advisory lock through all five nonowner requests. Check
# pg_locks from the holder, so only the two test sessions are live.
def denied_without_wait():
    with fixture() as (owner, outsider, event, match, revision, changes, _):
        with Session() as holder, Session() as caller:
            assert holder.execute(request(owner) + f"select private.lock_owned_tournament('{event}');") == ["t"]
            pid, = caller.execute(request(outsider, "1s") + "select pg_backend_pid();")
            waiting = f"select exists (select 1 from pg_locks where pid={int(pid)} and not granted);"
            requests = (
                f"public.save_schedule_draft_v1('{event}',1,'{changes}')",
                f"public.remove_schedule_draft_matches_v1('{event}',1,array['{match}'::uuid])",
                f"public.discard_schedule_draft_v1('{event}',1)",
                f"public.apply_schedule_draft_v1('{event}',{revision},1)",
                f"public.renumber_schedule_draft_v1('{event}',1)",
            )
            for rpc in requests:
                caller.send(f"select {rpc};")
                assert holder.execute(waiting) == ["f"], rpc
                response, = caller.receive()
                assert json.loads(response) == {"ok": False, "code": "not_found"}, (rpc, response)
                assert holder.execute(waiting) == ["f"], rpc
            caller.execute("rollback;")
            holder.execute("rollback;")
        assert query(f"select version from public.schedule_drafts where tournament_id='{event}';") == "1"
        print("PASS C-15: all five nonowner requests returned not_found while the owner held the lock")


def await_advisory_wait(holder, holder_pid, caller_pid):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        waiting, = holder.execute(f"""
          select {holder_pid} = any(pg_blocking_pids({caller_pid})) and exists (
            select 1 from pg_locks where pid={caller_pid} and locktype='advisory' and not granted);
        """)
        if waiting == "t":
            return
        time.sleep(0.04)
    raise AssertionError("The second request did not wait on the first request's advisory lock")


# A-19: Score RPC v2 checks the expected scoring state and reads the revision
# after locking, so a schedule-only write can precede the same score request.
def apply_score_race(apply_first):
    with fixture() as (owner, _, event, match, revision, _, score_payload):
        apply = f"select public.apply_schedule_draft_v1('{event}',{revision},1);"
        score = f"select public.correct_match_score_v2('{event}','{score_payload}');"
        first, second = (apply, score) if apply_first else (score, apply)
        with Session() as holder, Session() as caller:
            holder_pid, = holder.execute(request(owner) + "select pg_backend_pid();")
            winner, = holder.execute(first)
            assert json.loads(winner)["ok"] is True, winner
            caller_pid, = caller.execute(request(owner) + "select pg_backend_pid();")
            caller.send(second)
            await_advisory_wait(holder, int(holder_pid), int(caller_pid))
            holder.execute("commit;")
            loser, = caller.receive()
            caller.execute("commit;")

        if apply_first:
            assert json.loads(winner) == {"ok": True, "revision": revision + 1, "version": 2, "applied": 1}, winner
            assert json.loads(loser)["ok"] is True, loser
            expected_court, expected_at, expected_revision, expected_version, expected_drafts = (
                2, TARGET_AT, revision + 2, 2, 0
            )
            report = "PASS A-19(1): score waited for apply and succeeded at the new position"
        else:
            assert json.loads(loser) == {"ok": False, "code": "stale_revision"}, loser
            retry = json.loads(query(request(owner) + f"""
              select public.apply_schedule_draft_v1('{event}',{revision + 1},1);
              commit;
            """))
            assert retry == {"ok": False, "code": "draft_conflicts",
                             "conflicts": [{"match_id": match, "reason": "not_movable"}]}, retry
            expected_court, expected_at, expected_revision, expected_version, expected_drafts = (
                1, SOURCE_AT, revision + 1, 1, 1
            )
            report = "PASS A-19(2–3): apply waited for score, rejected old revision, then rejected movement"

        state = json.loads(query(f"""
          select jsonb_build_array(m.court_no, m.scheduled_at = '{expected_at}'::timestamptz,
            m.status, m.score_a, m.score_b, t.schedule_revision, d.version,
            (select count(*) from public.schedule_draft_matches where tournament_id=t.id))
          from public.matches m
          join public.tournaments t on t.id=m.tournament_id
          join public.schedule_drafts d on d.tournament_id=t.id
          where m.id='{match}';
        """))
        assert state == [expected_court, True, "done", 13, 7,
                         expected_revision, expected_version, expected_drafts], state
        print(report)


# C-15b: Both owner requests use version 1 and overlap while the winner
# holds the advisory lock. The second request reads the version after waiting.
def save_renumber_race(save_first):
    with fixture() as (owner, _, event, match, _, _, _):
        changes = json.dumps([dict(match_id=match, court_no=1, scheduled_at=SOURCE_AT,
                                   schedule_locked=False, expected_court_no=2,
                                   expected_scheduled_at=TARGET_AT, expected_schedule_locked=False)])
        save = f"select public.save_schedule_draft_v1('{event}',1,'{changes}');"
        renumber = f"select public.renumber_schedule_draft_v1('{event}',1);"
        first, second = (save, renumber) if save_first else (renumber, save)
        with Session() as holder, Session() as caller:
            holder_pid, = holder.execute(request(owner) + "select pg_backend_pid();")
            winner, = holder.execute(first)
            caller_pid, = caller.execute(request(owner) + "select pg_backend_pid();")
            caller.send(second)
            await_advisory_wait(holder, int(holder_pid), int(caller_pid))
            holder.execute("commit;")
            loser, = caller.receive()
            caller.execute("commit;")

        if save_first:
            assert json.loads(winner) == {"ok": True, "version": 2, "count": 0}, winner
        else:
            assert json.loads(winner) == {"ok": True, "version": 2, "count": 1, "changed": 0}, winner
        assert json.loads(loser) == {"ok": False, "code": "stale_draft"}, loser
        assert query(f"select version from public.schedule_drafts where tournament_id='{event}';") == "2"
        operation = "save" if save_first else "renumber"
        print(f"PASS C-15b: {operation} won and the other request rejected version 1")


denied_without_wait()
apply_score_race(apply_first=True)
apply_score_race(apply_first=False)
save_renumber_race(save_first=True)
save_renumber_race(save_first=False)
PY
