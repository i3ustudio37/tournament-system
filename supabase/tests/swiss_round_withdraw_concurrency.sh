#!/usr/bin/env bash
# Runs only inside the reviewed organizer_v2_throwaway test runner workdir.
set -euo pipefail
container=supabase_db_organizer_v2_throwaway
project=organizer_v2_throwaway
case "$(docker context show)" in colima|desktop-linux) ;; *) exit 2 ;; esac
[[ -z "${DOCKER_HOST:-}" && -z "${DOCKER_CONTEXT:-}" ]]
[[ "$(docker inspect --type container --format '{{.Name}} {{.State.Running}} {{index .Config.Labels "com.supabase.cli.project"}} {{index .Config.Labels "com.supabase.cli.workdir"}}' "$container")" == "/$container true $project $(pwd -P)" ]]
docker port "$container" 5432/tcp | awk -F: 'NF && $NF != 55322 {bad=1} END {exit bad || NR == 0}'

exec python3 - "$container" <<'PY'
import json
import subprocess
import sys
from uuid import uuid4

command = ["docker", "exec", "-i", sys.argv[1], "psql", "-U", "postgres", "-d", "postgres",
           "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose"]


def query(sql):
    result = subprocess.run(command, input=sql, capture_output=True, text=True, timeout=20)
    if result.returncode:
        raise RuntimeError(result.stderr.strip())
    return result.stdout.strip()


def race(operation):
    owner, event, division, stage, first, second = [str(uuid4()) for _ in range(6)]
    teams = [str(uuid4()) for _ in range(4)]
    team_rows = ','.join(f"('{team}', '{event}', '{division}', 'Test {i}', {i})" for i, team in enumerate(teams, 1))
    loser_name = f"w6-{event}"
    try:
        query(f"""
          begin;
          insert into auth.users(id,email) values ('{owner}','{owner}@example.test');
          insert into public.tournaments(id,owner_id,name,public_slug) values ('{event}','{owner}','W6 race','{event}');
          insert into public.divisions(id,tournament_id,name,division_order) values ('{division}','{event}','Open',1);
          insert into public.teams(id,tournament_id,division_id,name,team_no) values {team_rows};
          insert into public.courts(tournament_id,court_no) select '{event}', n from generate_series(1,3) as n;
          insert into public.division_courts(tournament_id,division_id,court_id,court_no)
          select '{event}','{division}',id,court_no from public.courts where tournament_id='{event}';
          insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
          values ('{stage}','{event}','{division}',1,'Swiss','swiss',
            '{{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{{"mode":"timed","minutes":30,"bufferMinutes":5}}}}');
          insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage)
          select '{event}','{division}','{stage}',id,team_no from public.teams where tournament_id='{event}';
          insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,
            match_no,court_no,scheduled_at)
          values ('{first}','{event}','{division}','{stage}','swiss:r2:m1',2,'{teams[0]}','{teams[1]}',1,1,'2026-12-15T09:00:00+08:00'),
                 ('{second}','{event}','{division}','{stage}','swiss:r2:m2',2,'{teams[2]}','{teams[3]}',2,2,'2026-12-15T09:00:00+08:00');
          insert into public.swiss_round_snapshots(tournament_id,division_id,stage_id,round_no,path,
            original_reservations,filled_matches,deleted_reservation_ids,pairing_inputs)
          select '{event}','{division}','{stage}',2,'reserved',
            jsonb_agg(to_jsonb(m) || '{{"team_a_id":null,"team_b_id":null}}'::jsonb order by match_key),
            jsonb_agg(jsonb_build_object('id',id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id) order by match_key),
            array[]::uuid[], '[]' from public.matches m where stage_id='{stage}';
          update public.tournaments set published_at=now() where id='{event}';
          commit;
        """)
        revision = int(query(f"select schedule_revision from public.tournaments where id='{event}';"))
        expected = json.dumps({"id": first, "tournament_id": event, "division_id": division, "stage_id": stage,
            "match_key": "swiss:r2:m1", "team_a_id": teams[0], "team_b_id": teams[1], "score_a": None,
            "score_b": None, "end_scores": None, "status": "pending", "actual_started_at": None})
        start = json.dumps({"version": 1, "action": "start", "expected": json.loads(expected)})
        score = json.dumps({"version": 1, "target": {"expected": json.loads(expected),
            "next": {"score_a": 13, "score_b": 7, "end_scores": None, "status": "done"}}})
        withdraw = f"public.withdraw_swiss_round_v1('{event}','{division}','{stage}',2,{revision})"
        operations = {
            'start': f"public.set_match_start_v2('{event}','{start}')",
            'score': f"public.correct_match_score_v2('{event}','{score}')",
            'call': f"public.call_matches_v1('{event}',{revision},'[{json.dumps({'match_id': first, 'court_no': 3})}]')",
            'withdraw': withdraw,
        }
        actor = f"set local role authenticated; set local \"request.jwt.claim.sub\" = '{owner}';"
        winner_sql = f"""
          begin;
          set local statement_timeout='8s';
          {actor}
          select {operations[operation]};
          reset role;
          do $wait$
          declare deadline timestamptz := clock_timestamp() + interval '5 seconds';
          begin
            loop
              perform pg_stat_clear_snapshot();
              exit when exists (select 1 from pg_stat_activity where application_name='{loser_name}'
                and wait_event_type='Lock' and wait_event='advisory');
              if clock_timestamp() >= deadline then raise exception 'Withdrawal never waited for the writer'; end if;
              perform pg_sleep(0.02);
            end loop;
          end;
          $wait$;
          commit;
        """
        winner = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            winner.stdin.write(winner_sql)
            winner.stdin.close()
            winner.stdin = None
            won_line = winner.stdout.readline()
            assert won_line and json.loads(won_line)['ok'] is True, f'{operation}: winner was refused: {won_line}'
            loser = subprocess.run(command, input=f"""
              begin;
              set local statement_timeout='8s';
              set local application_name='{loser_name}';
              {actor}
              select {withdraw};
              commit;
            """, capture_output=True, text=True, timeout=12)
            _, winner_error = winner.communicate(timeout=12)
            assert winner.returncode == 0, winner_error
            if loser.returncode != 0:
                assert '40001' in loser.stderr, loser.stderr
            else:
                assert json.loads(loser.stdout)['code'] == 'stale_revision', loser.stdout
        finally:
            if winner.poll() is None:
                winner.kill()
                winner.communicate()

        actual = json.loads(query(f"""
          select jsonb_build_object('rev', schedule_revision,
            'matches', (select jsonb_agg(jsonb_build_array(status,score_a,score_b,court_no,team_a_id,team_b_id,
              actual_started_at is not null) order by match_key) from public.matches where stage_id='{stage}'),
            'calls', (select count(*) from public.match_calls where tournament_id='{event}'),
            'snapshots', (select count(*) from public.swiss_round_snapshots where stage_id='{stage}'),
            'withdrawals', (select count(*) from public.operation_log where tournament_id='{event}' and action='swiss_withdraw'))
          from public.tournaments where id='{event}';
        """))
        expected_first = {
            'start': ['playing', 0, 0, 1, teams[0], teams[1], True],
            'score': ['done', 13, 7, 1, teams[0], teams[1], False],
            'call': ['pending', None, None, 3, teams[0], teams[1], False],
            'withdraw': ['pending', None, None, 1, None, None, False],
        }[operation]
        expected_second = ['pending', None, None, 2, *([None, None] if operation == 'withdraw' else teams[2:]), False]
        assert actual == {'rev': revision+1, 'matches': [expected_first, expected_second], 'calls': int(operation == 'call'),
                          'snapshots': int(operation != 'withdraw'), 'withdrawals': int(operation == 'withdraw')}, actual
        print(f'PASS {operation} vs withdraw: lock wait, stale loser, exact winner state')
    finally:
        query(f"""
          begin;
          update public.tournaments set published_at=null
          where id='{event}' and owner_id='{owner}' and public_slug='{event}' and name='W6 race';
          delete from public.tournaments where id='{event}' and owner_id='{owner}' and public_slug='{event}' and name='W6 race';
          delete from auth.users where id='{owner}' and email='{owner}@example.test';
          commit;
        """)


for contender in ('start', 'score', 'call', 'withdraw'):
    race(contender)
PY
