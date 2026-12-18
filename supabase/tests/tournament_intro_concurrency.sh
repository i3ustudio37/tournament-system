#!/usr/bin/env bash
# L1 races commit only self-created rows in the checked disposable project.
set -euo pipefail
container=supabase_db_organizer_v2_throwaway
project=organizer_v2_throwaway
case "$(docker context show)" in colima|desktop-linux) ;; *) exit 2 ;; esac
[[ -z "${DOCKER_HOST:-}" && -z "${DOCKER_CONTEXT:-}" ]]
docker context inspect --format '{{.Endpoints.docker.Host}}' | rg -q '^unix:///[^[:space:]]+$'
[[ "$(docker inspect --type container --format '{{.Name}} {{.State.Running}} {{index .Config.Labels "com.supabase.cli.project"}} {{index .Config.Labels "com.supabase.cli.workdir"}}' "$container")" == "/$container true $project $(pwd -P)" ]]
docker port "$container" 5432/tcp | awk -F: 'NF && $NF != 55322 { bad=1 } END { exit bad || NR == 0 }'

exec python3 - "$container" <<'PY'
import json
import subprocess
import sys
import time
from contextlib import contextmanager
from uuid import uuid4

command = ["docker", "exec", "-i", sys.argv[1], "psql", "-X", "-qAt",
           "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"]


def query(sql):
    return subprocess.run(command, input=sql, text=True, capture_output=True,
                          check=True, timeout=15).stdout.strip()


@contextmanager
def fixture():
    owner, event, day = [str(uuid4()) for _ in range(3)]
    try:
        query(f"""
          begin;
          insert into auth.users(id) values ('{owner}');
          insert into public.tournaments(id, owner_id, name, public_slug)
          values ('{event}', '{owner}', 'L1 concurrency', '{event}');
          insert into public.event_days(id, tournament_id, day_order, day_date, start_minute, end_minute)
          values ('{day}', '{event}', 1, current_date + 20, 540, 1080);
          commit;
        """)
        yield owner, event, day
    finally:
        query(f"""
          begin;
          delete from public.tournaments where id = '{event}' and owner_id = '{owner}';
          delete from auth.users where id = '{owner}';
          commit;
        """)


def actor(owner, name):
    return f"""begin;
      set local statement_timeout = '8s';
      set local application_name = '{name}';
      set local role authenticated;
      set local "request.jwt.claim.sub" = '{owner}';
    """


def race(owner, first, second):
    first_name, second_name = ("l1-race-" + uuid4().hex for _ in range(2))
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, text=True, bufsize=1) as holder:
        try:
            holder.stdin.write(actor(owner, first_name) + first + "\nselect pg_backend_pid();\n")
            holder.stdin.flush()
            first_result = json.loads(holder.stdout.readline())
            holder_pid = int(holder.stdout.readline())
            with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True) as contender:
                try:
                    contender.stdin.write(actor(owner, second_name) + second + "\ncommit;\n")
                    contender.stdin.flush()
                    limit = time.monotonic() + 5
                    while time.monotonic() < limit:
                        waited = query(f"""
                          select exists(select 1 from pg_stat_activity
                          where application_name = '{second_name}'
                            and {holder_pid} = any(pg_blocking_pids(pid)));
                        """)
                        if waited == "t":
                            break
                        time.sleep(0.03)
                    else:
                        raise AssertionError("Second mutation did not wait for the first")
                    holder.stdin.write("commit;\n")
                    holder.stdin.flush()
                    output, error = holder.communicate(timeout=10)
                    assert holder.returncode == 0, (output, error)
                    output, error = contender.communicate(timeout=10)
                    assert contender.returncode == 0, (output, error)
                    return first_result, json.loads(output)
                finally:
                    if contender.poll() is None:
                        contender.kill()
                        contender.communicate()
        finally:
            if holder.poll() is None:
                holder.kill()
                holder.communicate()


for order in ("toggle-first", "edit-first"):
    with fixture() as (owner, event, day):
        revision = int(query(f"select schedule_revision from public.tournaments where id = '{event}';"))
        toggle = f"select public.set_tournament_intro_public_v1('{event}', 0, true);"
        edit = f"""select public.edit_event_day_v2('{event}', '{day}', {revision},
                   (current_date + 35)::text, 540, 1080, '[]');"""
        first, second = race(owner, *( (toggle, edit) if order == "toggle-first" else (edit, toggle) ))
        assert first["ok"] is True and second["ok"] is True, (first, second)
        assert query(f"""
          select i.enabled and i.revision = 1 and i.hide_at =
            ((select max(day_date) + 8 from public.event_days where tournament_id = '{event}')::timestamp
              at time zone 'Asia/Taipei')
          from public.tournament_intros i where i.tournament_id = '{event}';
        """) == "t"
        print(f"PASS (a) {order}: both commit and final hide_at follows the edited date")

for existing in (False, True):
    with fixture() as (owner, event, _day):
        if existing:
            result = query(actor(owner, 'l1-cas-setup') +
                           f"select public.set_tournament_intro_public_v1('{event}', 0, true); commit;")
            assert json.loads(result)["revision"] == 1
        revision = int(existing)
        first, second = race(owner,
            f"select public.set_tournament_intro_public_v1('{event}', {revision}, true);",
            f"select public.set_tournament_intro_public_v1('{event}', {revision}, false);")
        assert first["ok"] is True and first["revision"] == revision + 1, first
        assert second == {"ok": False, "code": "stale"}, second
        assert query(f"""select enabled and revision = {revision + 1}
                         from public.tournament_intros where tournament_id = '{event}';""") == "t"
        print(f"PASS (b) {'existing' if existing else 'missing'} intro: one success, one stale")
PY
