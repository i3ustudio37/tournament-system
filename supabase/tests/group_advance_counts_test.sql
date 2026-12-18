begin;
select no_plan();

-- #269 (M29): authenticated may no longer UPDATE public.stages directly. Owner
-- edits of name/config go through update_stage_v1 at the current revision, so
-- the stages triggers still run for the owner path. p_config_expr is evaluated
-- against the current row (e.g. $c$config || '{"k":1}'::jsonb$c$). The
-- revision marker is cleared first, like a new request; any {ok:false} reply
-- is raised so lives_ok cannot pass on a rejected call.
create function pg_temp.owner_update_stage(p_stage_id uuid, p_config_expr text, p_name text default null)
returns void
language plpgsql
as $owner_update_stage$
declare
  current_stage public.stages%rowtype;
  next_config jsonb;
  result jsonb;
begin
  select * into strict current_stage from public.stages where id = p_stage_id;
  execute 'select ' || coalesce(p_config_expr, 'config') || ' from public.stages where id = $1'
    into strict next_config using p_stage_id;
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  result := public.update_stage_v1(
    current_stage.tournament_id, current_stage.division_id, current_stage.id,
    (select t.schedule_revision from public.tournaments as t where t.id = current_stage.tournament_id),
    coalesce(p_name, current_stage.name), current_stage.format::text, next_config);
  if result ->> 'ok' is distinct from 'true' then
    raise exception using errcode = 'P0001', message = 'update_stage_v1 rejected: ' || result::text;
  end if;
end;
$owner_update_stage$;
grant execute on function pg_temp.owner_update_stage(uuid, text, text) to authenticated;

-- #18 per-group advance counts (B4, M3 = 20261006110000_group_advance_counts.sql).
--  1. Shared case table (src/lib/stages/group-advance-counts.cases.json, the
--     same cases the TS validator runs) against the SQL validators and
--     replace_division_stage_plan_v1.
--  2. Malformed groupAdvanceCounts written directly to public.stages.
--  3. Catalog of every function M1-M3 rewrite or add.
--  4. 3/2/2 round robin into avoid-v1 through apply_advancement_v1.
--  5. Uneven group double elimination: schedule generation and scoring.
--  6. Later-stage group double elimination (no draw) with uneven counts.
--  7. change_stage_structure, and the structure lock after matches exist.
set local check_function_bodies = off;

create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object(
      'sub', p_user_id::text, 'role', 'authenticated'
    )::text,
    true
  );
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;
grant execute on function pg_temp.begin_request(uuid) to authenticated;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000fc01', 'group-advance-owner@example.test');

-- Stage config in the canonical stored shape. p_extra overrides the defaults.
create function pg_temp.ga_cfg(
  p_format text,
  p_advance integer,
  p_extra jsonb default '{}'::jsonb
)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'format', p_format,
    'pointsToWin', 13,
    'time', pg_catalog.jsonb_build_object(
      'mode', 'timed', 'minutes', 30, 'bufferMinutes', 5
    ),
    'advanceCount', p_advance
  ) || case p_format
    when 'round_robin' then '{"groupCount":1}'::jsonb
    when 'swiss' then '{"roundCount":3}'::jsonb
    when 'single_elim' then '{"placementScope":2}'::jsonb
    when 'double_elim' then '{"grandFinal":"none","placementScope":2}'::jsonb
    else '{"groupCount":2,"groupMethod":"seed","sameUnit":"separate","placementScope":2,"placementRule":"band","tieMode":"playoff"}'::jsonb
  end || p_extra;
$$;

-- A division with p_team_count teams and directly inserted stages
-- (p_stages = [{format, advance, extra}]).
create function pg_temp.ga_make_division(
  p_tournament_id uuid,
  p_key text,
  p_team_count integer,
  p_stages jsonb
)
returns void language plpgsql set search_path = '' as $$
declare
  division_id uuid := pg_catalog.md5('ga:division:' || p_key)::uuid;
  stage_item jsonb;
  stage_no integer := 0;
begin
  insert into public.divisions (id, tournament_id, name, division_order)
  values (
    division_id, p_tournament_id, p_key,
    (select pg_catalog.count(*) + 1 from public.divisions as d
     where d.tournament_id = p_tournament_id)
  );
  insert into public.teams (id, tournament_id, division_id, name, team_no)
  select pg_catalog.md5('ga:team:' || p_key || ':' || n::text)::uuid,
         p_tournament_id, division_id, p_key || ' team ' || n::text, n
  from pg_catalog.generate_series(1, p_team_count) as g(n);
  for stage_item in select value from pg_catalog.jsonb_array_elements(p_stages)
  loop
    stage_no := stage_no + 1;
    insert into public.stages (
      id, tournament_id, division_id, stage_order, name, format, config
    ) values (
      pg_catalog.md5('ga:stage:' || p_key || ':' || stage_no::text)::uuid,
      p_tournament_id, division_id, stage_no, p_key || ' stage ' || stage_no::text,
      (stage_item ->> 'format')::public.stage_format,
      pg_temp.ga_cfg(
        stage_item ->> 'format',
        (stage_item ->> 'advance')::integer,
        coalesce(stage_item -> 'extra', '{}'::jsonb)
      )
    );
  end loop;
end;
$$;

create function pg_temp.ga_div(p_key text)
returns uuid language sql immutable set search_path = '' as $$
  select pg_catalog.md5('ga:division:' || p_key)::uuid;
$$;

create function pg_temp.ga_stage_id(p_key text, p_stage_no integer)
returns uuid language sql immutable set search_path = '' as $$
  select pg_catalog.md5('ga:stage:' || p_key || ':' || p_stage_no::text)::uuid;
$$;

grant execute on function pg_temp.ga_cfg(text, integer, jsonb) to authenticated;
grant execute on function pg_temp.ga_div(text) to authenticated;
grant execute on function pg_temp.ga_stage_id(text, integer) to authenticated;

create function pg_temp.ga_replace(
  p_tournament_id uuid, p_division_id uuid, p_items jsonb
)
returns jsonb language plpgsql volatile set search_path = '' as $$
begin
  perform pg_temp.begin_request('00000000-0000-4000-8000-00000000fc01');
  return public.replace_division_stage_plan_v1(
    p_tournament_id,
    p_division_id,
    (select t.schedule_revision from public.tournaments as t
     where t.id = p_tournament_id),
    pg_catalog.jsonb_build_object('version', 1, 'stages', p_items)
  );
end;
$$;

create function pg_temp.ga_change(
  p_tournament_id uuid, p_division_id uuid, p_stage_id uuid, p_config jsonb
)
returns jsonb language plpgsql volatile set search_path = '' as $$
begin
  perform pg_temp.begin_request('00000000-0000-4000-8000-00000000fc01');
  return public.change_stage_structure(
    p_tournament_id,
    p_division_id,
    p_stage_id,
    (select t.schedule_revision from public.tournaments as t
     where t.id = p_tournament_id),
    pg_catalog.jsonb_build_object('format', p_config ->> 'format', 'config', p_config)
  );
end;
$$;


-- 1. Shared case table ---------------------------------------------------------
-- The literal between the cases markers is byte-for-byte
-- src/lib/stages/group-advance-counts.cases.json; a vitest compares the two.
-- Each case: { name, format, config, entrantCount, isLastStage, expectedValid,
-- nextPairingRule?, nextByeRule?, expectedPairingValid? }. The next stage of a
-- pairing case is single_elim with that pairingRule / byeRule.
create temporary table ga_cases on commit drop as
select item.ordinality::integer as case_no, item.value as c
from pg_catalog.jsonb_array_elements(
-- BEGIN group-advance-counts.cases.json
$cases$[
  {
    "name": "rr 9 teams / 3 groups, 3/2/2 (groups 3,3,3)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": [
        3,
        2,
        2
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "rr 7 teams / 3 groups, 3/2/2 (groups 3,2,2, everyone advances)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": [
        3,
        2,
        2
      ]
    },
    "entrantCount": 7,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "rr 7 teams / 3 groups, 2/2/3 (the larger group may be any group)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": [
        2,
        2,
        3
      ]
    },
    "entrantCount": 7,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "rr 7 teams / 3 groups, 3/2/1",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 6,
      "groupCount": 3,
      "groupAdvanceCounts": [
        3,
        2,
        1
      ]
    },
    "entrantCount": 7,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "rr 7 teams / 3 groups, 3/3/1: only one group has 3 teams",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": [
        3,
        3,
        1
      ]
    },
    "entrantCount": 7,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr 8 teams / 3 groups, 4/1/1: above the largest group (3)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 6,
      "groupCount": 3,
      "groupAdvanceCounts": [
        4,
        1,
        1
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr 5 teams / 2 groups, 1/3 (groups 3,2)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 2,
      "groupAdvanceCounts": [
        1,
        3
      ]
    },
    "entrantCount": 5,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "rr 5 teams / 2 groups, 3/3: only one group has 3 teams",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 6,
      "groupCount": 2,
      "groupAdvanceCounts": [
        3,
        3
      ]
    },
    "entrantCount": 5,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr 7 teams / 3 groups, equal 2/2/2 (even split)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 6,
      "groupCount": 3,
      "groupAdvanceCounts": [
        2,
        2,
        2
      ]
    },
    "entrantCount": 7,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "rr 7 teams / 3 groups, no key, advanceCount 6 (even split twin)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 6,
      "groupCount": 3
    },
    "entrantCount": 7,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "rr 9 teams / 3 groups, sum 7 but advanceCount 6",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 6,
      "groupCount": 3,
      "groupAdvanceCounts": [
        3,
        2,
        2
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr 9 teams / 3 groups, sum 7 but advanceCount 8",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 8,
      "groupCount": 3,
      "groupAdvanceCounts": [
        3,
        2,
        2
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr 9 teams / 3 groups, length 2 for 3 groups",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 5,
      "groupCount": 3,
      "groupAdvanceCounts": [
        3,
        2
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr 9 teams / 3 groups, length 4 for 3 groups",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": [
        3,
        2,
        1,
        1
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr groupAdvanceCounts not an array (number)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": 7
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr groupAdvanceCounts not an array (object)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": {
        "0": 3,
        "1": 2,
        "2": 2
      }
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr groupAdvanceCounts not an array (string)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": "3,2,2"
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr groupAdvanceCounts null",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": null
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr element not an integer (2.5)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": [
        2.5,
        2.5,
        2
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr element a string",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": [
        "3",
        2,
        2
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr element null",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 3,
      "groupAdvanceCounts": [
        null,
        2,
        2
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr element 0",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 6,
      "groupCount": 3,
      "groupAdvanceCounts": [
        0,
        3,
        3
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr element negative",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": [
        -1,
        4,
        4
      ]
    },
    "entrantCount": 12,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr element 201",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 200,
      "groupCount": 3,
      "groupAdvanceCounts": [
        201,
        -1,
        0
      ]
    },
    "entrantCount": 200,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr element huge (1e30)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": [
        1e+30,
        2,
        2
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr groupCount 1 with the key",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 1,
      "groupAdvanceCounts": [
        4
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "rr last stage with the key (advanceCount null)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": null,
      "groupCount": 2,
      "groupAdvanceCounts": [
        2,
        2
      ]
    },
    "entrantCount": 8,
    "isLastStage": true,
    "expectedValid": false
  },
  {
    "name": "rr last stage with the key (advanceCount 4)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 2,
      "groupAdvanceCounts": [
        2,
        2
      ]
    },
    "entrantCount": 8,
    "isLastStage": true,
    "expectedValid": false
  },
  {
    "name": "swiss with the key",
    "format": "swiss",
    "config": {
      "format": "swiss",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "roundCount": 3,
      "groupAdvanceCounts": [
        2,
        2
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "single_elim with the key",
    "format": "single_elim",
    "config": {
      "format": "single_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 2,
      "placementScope": 2,
      "groupAdvanceCounts": [
        1,
        1
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "double_elim with the key",
    "format": "double_elim",
    "config": {
      "format": "double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 2,
      "grandFinal": "none",
      "placementScope": 2,
      "groupAdvanceCounts": [
        1,
        1
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "gde 8 teams / 2 groups, 2/1 (scope 2)",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 3,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        2,
        1
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "gde 8 teams / 2 groups, 3/1: 3 is above scope 2 and not a whole group of 4",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        3,
        1
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "gde 8 teams / 2 groups, 4/1: a whole group advances",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 5,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        4,
        1
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "gde 9 teams / 3 groups, 3/2/2 (groups 3,3,3; group 1 advances whole)",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        3,
        2,
        2
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "gde 10 teams / 3 groups, 3/2/2 (a 3-team group exists)",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        3,
        2,
        2
      ]
    },
    "entrantCount": 10,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "gde 10 teams / 3 groups, 3/3/2 (two 3-team groups exist)",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 8,
      "groupCount": 3,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        3,
        3,
        2
      ]
    },
    "entrantCount": 10,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "gde 10 teams / 3 groups, 3/3/3: only two 3-team groups",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 9,
      "groupCount": 3,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        3,
        3,
        3
      ]
    },
    "entrantCount": 10,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "gde 10 teams / 3 groups, 4/2/2: the 4-team group advances whole",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 8,
      "groupCount": 3,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        4,
        2,
        2
      ]
    },
    "entrantCount": 10,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "gde 10 teams / 3 groups, 4/4/1: only one 4-team group",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 9,
      "groupCount": 3,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        4,
        4,
        1
      ]
    },
    "entrantCount": 10,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "gde 8 teams / 2 groups, equal 2/2 (even split)",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        2,
        2
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "gde 8 teams / 2 groups, no key, advanceCount 4 (even split twin)",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff"
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "gde 8 teams / 2 groups, equal 1/1",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 2,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        1,
        1
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "gde 10 teams / 3 groups, equal 3/3/3 (even split rejects 3 > scope 2)",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 9,
      "groupCount": 3,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        3,
        3,
        3
      ]
    },
    "entrantCount": 10,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "gde 10 teams / 3 groups, no key, advanceCount 9 (even split twin)",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 9,
      "groupCount": 3,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff"
    },
    "entrantCount": 10,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "gde 8 teams / 2 groups, sum mismatch",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        2,
        1
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "gde 8 teams / 2 groups, length 3",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        2,
        1,
        1
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "gde 8 teams / 2 groups, element 0",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 2,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        2,
        0
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "gde 16 teams / 2 groups, scope 8, tie, 6/2",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 8,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 8,
      "placementRule": "band",
      "tieMode": "tie",
      "groupAdvanceCounts": [
        6,
        2
      ]
    },
    "entrantCount": 16,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "gde 16 teams / 2 groups, scope 8, tie, 5/2: 5 splits the 5-6 band",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 8,
      "placementRule": "band",
      "tieMode": "tie",
      "groupAdvanceCounts": [
        5,
        2
      ]
    },
    "entrantCount": 16,
    "isLastStage": false,
    "expectedValid": false
  },
  {
    "name": "gde 16 teams / 2 groups, scope 8, playoff, 5/2",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 8,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        5,
        2
      ]
    },
    "entrantCount": 16,
    "isLastStage": false,
    "expectedValid": true
  },
  {
    "name": "pairing: rr 12 / 2 groups, 3/1 then avoid-v1",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 2,
      "groupAdvanceCounts": [
        3,
        1
      ]
    },
    "entrantCount": 12,
    "isLastStage": false,
    "expectedValid": true,
    "nextPairingRule": "avoid-v1",
    "expectedPairingValid": true
  },
  {
    "name": "pairing: rr 12 / 2 groups, 3/1 then no pairing rule",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 2,
      "groupAdvanceCounts": [
        3,
        1
      ]
    },
    "entrantCount": 12,
    "isLastStage": false,
    "expectedValid": true,
    "nextPairingRule": null,
    "expectedPairingValid": true
  },
  {
    "name": "pairing: rr 12 / 2 groups, 3/1 then crossover-v1",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 2,
      "groupAdvanceCounts": [
        3,
        1
      ]
    },
    "entrantCount": 12,
    "isLastStage": false,
    "expectedValid": true,
    "nextPairingRule": "crossover-v1",
    "expectedPairingValid": false
  },
  {
    "name": "pairing: rr 12 / 2 groups, 3/1 then draw-v1",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 2,
      "groupAdvanceCounts": [
        3,
        1
      ]
    },
    "entrantCount": 12,
    "isLastStage": false,
    "expectedValid": true,
    "nextPairingRule": "draw-v1",
    "expectedPairingValid": false
  },
  {
    "name": "pairing: rr 12 / 2 groups, equal 2/2 then crossover-v1",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 2,
      "groupAdvanceCounts": [
        2,
        2
      ]
    },
    "entrantCount": 12,
    "isLastStage": false,
    "expectedValid": true,
    "nextPairingRule": "crossover-v1",
    "expectedPairingValid": true
  },
  {
    "name": "pairing: rr 12 / 2 groups, no key then crossover-v1 (twin)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 4,
      "groupCount": 2
    },
    "entrantCount": 12,
    "isLastStage": false,
    "expectedValid": true,
    "nextPairingRule": "crossover-v1",
    "expectedPairingValid": true
  },
  {
    "name": "pairing: rr 9 / 3 groups, 3/2/2 then avoid-v1",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": [
        3,
        2,
        2
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": true,
    "nextPairingRule": "avoid-v1",
    "expectedPairingValid": true
  },
  {
    "name": "pairing: rr 9 / 3 groups, 3/2/2 then crossover-v1",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": [
        3,
        2,
        2
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": true,
    "nextPairingRule": "crossover-v1",
    "expectedPairingValid": false
  },
  {
    "name": "pairing: rr 9 / 3 groups, 3/2/2 then draw-v1 with byeRule draw",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": [
        3,
        2,
        2
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": true,
    "nextPairingRule": "draw-v1",
    "nextByeRule": "draw",
    "expectedPairingValid": false
  },
  {
    "name": "pairing: rr 9 / 3 groups, 3/2/2 then draw-v1 with byeRule fill-best-next",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": [
        3,
        2,
        2
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": true,
    "nextPairingRule": "draw-v1",
    "nextByeRule": "fill-best-next",
    "expectedPairingValid": false
  },
  {
    "name": "pairing: rr 12 / 3 groups, 3/3/2 then draw-v1 (sum 8, no byes)",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 8,
      "groupCount": 3,
      "groupAdvanceCounts": [
        3,
        3,
        2
      ]
    },
    "entrantCount": 12,
    "isLastStage": false,
    "expectedValid": true,
    "nextPairingRule": "draw-v1",
    "expectedPairingValid": false
  },
  {
    "name": "pairing: gde 8 / 2 groups, 2/1 then avoid-v1",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 3,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        2,
        1
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": true,
    "nextPairingRule": "avoid-v1",
    "expectedPairingValid": true
  },
  {
    "name": "pairing: gde 8 / 2 groups, 2/1 then draw-v1",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 3,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        2,
        1
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": true,
    "nextPairingRule": "draw-v1",
    "nextByeRule": "draw",
    "expectedPairingValid": false
  },
  {
    "name": "pairing: gde 8 / 2 groups, equal 1/1 then crossover-v1",
    "format": "group_double_elim",
    "config": {
      "format": "group_double_elim",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 2,
      "groupCount": 2,
      "groupMethod": "seed",
      "sameUnit": "separate",
      "placementScope": 2,
      "placementRule": "band",
      "tieMode": "playoff",
      "groupAdvanceCounts": [
        1,
        1
      ]
    },
    "entrantCount": 8,
    "isLastStage": false,
    "expectedValid": true,
    "nextPairingRule": "crossover-v1",
    "expectedPairingValid": true
  },
  {
    "name": "pairing: malformed key (length) then avoid-v1 fails closed",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 5,
      "groupCount": 3,
      "groupAdvanceCounts": [
        3,
        2
      ]
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false,
    "nextPairingRule": "avoid-v1",
    "expectedPairingValid": false
  },
  {
    "name": "pairing: malformed key (not an array) then no pairing rule fails closed",
    "format": "round_robin",
    "config": {
      "format": "round_robin",
      "pointsToWin": 13,
      "time": {
        "mode": "timed",
        "minutes": 30,
        "bufferMinutes": 5
      },
      "advanceCount": 7,
      "groupCount": 3,
      "groupAdvanceCounts": 7
    },
    "entrantCount": 9,
    "isLastStage": false,
    "expectedValid": false,
    "nextPairingRule": null,
    "expectedPairingValid": false
  }
]
$cases$::jsonb
-- END group-advance-counts.cases.json
) with ordinality as item(value, ordinality);

select ok((select pg_catalog.count(*) >= 60 from ga_cases), 'the shared case table is loaded');

-- 1a. The validators: the 4-arg structure validator plus tie boundary v2 for
-- a group double elimination that is not the last stage.
select is(
  coalesce(
    private.stage_structure_change_config_valid_v1(
      c ->> 'format', c -> 'config', (c ->> 'isLastStage')::boolean,
      (c ->> 'entrantCount')::bigint
    )
    and (
      c ->> 'format' <> 'group_double_elim'
      or (c ->> 'isLastStage')::boolean
      or private.stage_group_double_elim_tie_boundary_valid_v2(
        c -> 'config', (c ->> 'entrantCount')::bigint
      )
    ),
    false
  ),
  (c ->> 'expectedValid')::boolean,
  'case table (validators): ' || (c ->> 'name')
)
from ga_cases
order by case_no;

-- 1b. replace_division_stage_plan_v1: the case stage, then a single
-- elimination final unless the case is itself the last stage.
insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000fc01',
    '00000000-0000-4000-8000-00000000fc01',
    'Group advance counts cases', 'group-advance-cases'
  );
select pg_temp.ga_make_division(
  '10000000-0000-4000-8000-00000000fc01', 'cases' || n::text, n, '[]'::jsonb
)
from (
  select distinct (c ->> 'entrantCount')::integer as n from ga_cases
) as sizes;

select is(
  pg_temp.ga_replace(
    '10000000-0000-4000-8000-00000000fc01',
    pg_temp.ga_div('cases' || (c ->> 'entrantCount')),
    pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'existing_stage_id', null, 'name', 'Case stage',
      'format', c ->> 'format', 'config', c -> 'config'
    )) || case when (c ->> 'isLastStage')::boolean then '[]'::jsonb
      else pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'existing_stage_id', null, 'name', 'Final',
        'format', 'single_elim', 'config', pg_temp.ga_cfg('single_elim', null)
      )) end
  ) ->> 'code',
  case when (c ->> 'expectedValid')::boolean then 'applied' else 'invalid_payload' end,
  'case table (replace_division_stage_plan_v1): ' || (c ->> 'name')
)
from ga_cases
order by case_no;

-- 1c. Pairing of the next stage (single elimination) after the case stage.
select is(
  private.stage_pairing_config_valid_v1(
    c ->> 'format', c -> 'config', 'single_elim',
    pg_temp.ga_cfg('single_elim', null) || pg_catalog.jsonb_strip_nulls(
      pg_catalog.jsonb_build_object(
        'pairingRule', c -> 'nextPairingRule', 'byeRule', c -> 'nextByeRule'
      )
    ),
    (c ->> 'entrantCount')::bigint
  ),
  (c ->> 'expectedPairingValid')::boolean,
  'case table (pairing): ' || (c ->> 'name')
)
from ga_cases
where c ? 'expectedPairingValid'
order by case_no;

-- 1d. Group sizes: balanced, the first N mod G groups one larger; null
-- outside 1..32 groups.
select is(private.group_sizes_v1(7, 3), array[3, 2, 2], 'group_sizes_v1: 7 teams in 3 groups are 3, 2, 2');
select is(private.group_sizes_v1(10, 3), array[4, 3, 3], 'group_sizes_v1: 10 teams in 3 groups are 4, 3, 3');
select is(private.group_sizes_v1(8, 1), array[8], 'group_sizes_v1: one group holds everyone');
select ok(
  private.group_sizes_v1(8, 0) is null and private.group_sizes_v1(64, 33) is null
  and private.group_sizes_v1(null, 2) is null and private.group_sizes_v1(-1, 2) is null,
  'group_sizes_v1: group counts outside 1..32 and invalid entrant counts give null'
);


-- 2. Direct writes to public.stages ----------------------------------------------
-- editStage writes stages.config directly; the pairing guard rejects a
-- malformed groupAdvanceCounts on INSERT and on UPDATE.
insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000fc02',
    '00000000-0000-4000-8000-00000000fc01',
    'Group advance counts writes', 'group-advance-writes'
  );
select pg_temp.ga_make_division('10000000-0000-4000-8000-00000000fc02', 'w9', 9,
  '[{"format":"round_robin","advance":7,"extra":{"groupCount":3}},{"format":"single_elim","advance":null}]'::jsonb);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fc01');
set local role authenticated;

select lives_ok(
  format($$select pg_temp.owner_update_stage(%L, $c$config || '{"groupAdvanceCounts":[3,2,2]}'::jsonb$c$)$$,
    pg_temp.ga_stage_id('w9', 1)),
  'direct write: a well-formed 3/2/2 is accepted'
);
select throws_ok(
  format($$select pg_temp.owner_update_stage(%2$L, $c$config || %1$L::jsonb$c$)$$,
    item.patch, pg_temp.ga_stage_id('w9', 1)),
  '22023', 'invalid_group_advance_counts',
  'direct write rejected: ' || item.label
)
from (values
  ('wrong length', '{"groupAdvanceCounts":[4,3]}'),
  ('too long', '{"groupAdvanceCounts":[3,2,1,1]}'),
  ('not an integer', '{"groupAdvanceCounts":[2.5,2.5,2]}'),
  ('a string element', '{"groupAdvanceCounts":["3",2,2]}'),
  ('a null element', '{"groupAdvanceCounts":[null,5,2]}'),
  ('a zero element', '{"groupAdvanceCounts":[0,4,3]}'),
  ('a negative element', '{"groupAdvanceCounts":[-1,4,4]}'),
  ('an element of 201', '{"groupAdvanceCounts":[201,-97,-97]}'),
  ('a huge element', '{"groupAdvanceCounts":[1e30,2,2]}'),
  ('a sum that is not advanceCount', '{"groupAdvanceCounts":[3,3,2]}'),
  ('not an array', '{"groupAdvanceCounts":7}'),
  ('an object', '{"groupAdvanceCounts":{"a":7}}'),
  ('null', '{"groupAdvanceCounts":null}'),
  ('groupCount 1', '{"groupCount":1,"groupAdvanceCounts":[7]}'),
  ('advanceCount null', '{"advanceCount":null,"groupAdvanceCounts":[3,2,2]}')
) as item(label, patch);
select throws_ok(
  format($$select pg_temp.owner_update_stage(%L, $c$config || '{"groupAdvanceCounts":[1,1]}'::jsonb$c$)$$,
    pg_temp.ga_stage_id('w9', 2)),
  '22023', 'invalid_group_advance_counts',
  'direct write rejected: the key on a single elimination stage'
);
select throws_ok(
  format($$insert into public.stages (tournament_id, division_id, stage_order, name, format, config)
    values ('10000000-0000-4000-8000-00000000fc02', %L, 3, 'Extra', 'round_robin',
      %L::jsonb || '{"groupAdvanceCounts":[3,"x"]}'::jsonb)$$,
    pg_temp.ga_div('w9'), pg_temp.ga_cfg('round_robin', 5, '{"groupCount":2}')),
  '22023', 'invalid_group_advance_counts',
  'direct insert rejected: a malformed groupAdvanceCounts'
);
select throws_ok(
  format($$insert into public.stages (tournament_id, division_id, stage_order, name, format, config)
    values ('10000000-0000-4000-8000-00000000fc02', %L, 3, 'Extra', 'swiss',
      %L::jsonb || '{"groupAdvanceCounts":[2,2]}'::jsonb)$$,
    pg_temp.ga_div('w9'), pg_temp.ga_cfg('swiss', 4)),
  '22023', 'invalid_group_advance_counts',
  'direct insert rejected: the key on a Swiss stage'
);
reset role;
select is(
  (select config -> 'groupAdvanceCounts' from public.stages where id = pg_temp.ga_stage_id('w9', 1)),
  '[3,2,2]'::jsonb,
  'direct write: the rejected writes left the accepted 3/2/2 in place'
);


-- 3. Catalog --------------------------------------------------------------------
-- Owner, volatility, SECURITY DEFINER, search_path "" and EXECUTE grants of
-- every function M1, M2 or M3 rewrites or adds. The RPCs keep SECURITY
-- DEFINER with EXECUTE for authenticated only; trigger functions keep SECURITY
-- DEFINER with EXECUTE for the owner only; private validators stay invoker
-- with no EXECUTE for PUBLIC, anon, authenticated or service_role.
create function pg_temp.ga_shape(
  p_signature text,
  p_volatility "char",
  p_security_definer boolean,
  p_authenticated_execute boolean
)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1
    from pg_catalog.pg_proc as procedure
    where procedure.oid = p_signature::pg_catalog.regprocedure
      and procedure.provolatile = p_volatility
      and procedure.prosecdef = p_security_definer
      and procedure.proowner = (
        select role.oid from pg_catalog.pg_roles as role where role.rolname = current_user
      )
      and pg_catalog.array_length(procedure.proconfig, 1) = 1
      and (
        select pg_catalog.count(*) = 1 and pg_catalog.min(option_value) in ('', '""')
        from pg_catalog.pg_options_to_table(coalesce(procedure.proconfig, array[]::text[]))
        where option_name = 'search_path'
      )
      and (
        select pg_catalog.count(*) = case when p_authenticated_execute then 2 else 1 end
          and pg_catalog.bool_and(
            privilege.grantee in (
              procedure.proowner,
              case when p_authenticated_execute then (
                select role.oid from pg_catalog.pg_roles as role
                where role.rolname = 'authenticated'
              ) else procedure.proowner end
            )
            and privilege.privilege_type = 'EXECUTE'
            and privilege.grantor = procedure.proowner
            and not privilege.is_grantable
          )
        from pg_catalog.aclexplode(
          coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
        ) as privilege
      )
  );
$$;

select ok(
  pg_temp.ga_shape(item.signature, item.volatility::"char", item.definer, item.authenticated),
  'catalog: ' || item.signature
)
from (values
  ('public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'v', true, true),
  ('public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'v', true, true),
  ('public.save_stage_draw_v1(uuid,uuid,uuid,bigint,text,text,jsonb)', 'v', true, true),
  ('public.clear_stage_draw_v1(uuid,uuid,uuid,bigint)', 'v', true, true),
  ('private.guard_stage_graph_config_v1()', 'v', true, false),
  ('private.guard_stage_pairing_config_v1()', 'v', true, false),
  ('private.guard_stage_draw_first_stage_v1()', 'v', true, false),
  ('private.stage_structure_change_config_valid_v1(text,jsonb,boolean)', 'i', false, false),
  ('private.stage_structure_change_config_valid_v1(text,jsonb,boolean,bigint)', 'i', false, false),
  ('private.stage_group_double_elim_tie_boundary_valid_v1(jsonb,bigint)', 'i', false, false),
  ('private.stage_group_double_elim_tie_boundary_valid_v2(jsonb,bigint)', 'i', false, false),
  ('private.group_double_elim_entries_snapshot_v1(jsonb,jsonb,bigint)', 'i', false, false),
  ('private.group_double_elim_graph_v1(jsonb,jsonb,jsonb)', 'i', false, false),
  ('private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb,bigint)', 'i', false, false),
  ('private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb)', 'i', false, false),
  ('private.stage_draw_input_signature_v1(text,jsonb)', 'i', false, false),
  ('private.group_sizes_v1(bigint,integer)', 'i', false, false),
  ('private.group_advance_counts_shape_valid_v1(jsonb)', 'i', false, false),
  ('private.group_advance_counts_unequal_v1(jsonb)', 'i', false, false),
  ('private.group_advance_counts_valid_v1(text,jsonb,boolean,bigint)', 'i', false, false),
  ('private.group_advance_counts_fit_groups_v1(jsonb,integer[])', 'i', false, false)
) as item(signature, volatility, definer, authenticated);

select ok(
  not exists (
    select 1
    from pg_catalog.pg_proc as procedure
    join pg_catalog.pg_namespace as namespace on namespace.oid = procedure.pronamespace
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where namespace.nspname = 'private'
      and (procedure.proname like 'group_advance_counts_%' or procedure.proname = 'group_sizes_v1')
      and (
        privilege.grantee = 0
        or privilege.grantee in (
          select role.oid from pg_catalog.pg_roles as role
          where role.rolname in ('anon', 'authenticated', 'service_role')
        )
      )
  ),
  'catalog: no M3 helper overload is executable by PUBLIC, anon, authenticated or service_role'
);


-- 4. Round robin 3/2/2 into avoid-v1 through apply_advancement_v1 --------------
create function pg_temp.ga_entries(p_teams uuid[])
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', item.id, 'group_no', null, 'seed_in_stage', item.position
  ) order by item.position)
  from pg_catalog.unnest(p_teams) with ordinality as item(id, position)
$$;
grant execute on function pg_temp.ga_entries(uuid[]) to authenticated;

create function pg_temp.ga_team(p_key text, p_no integer)
returns uuid language sql immutable set search_path = '' as $$
  select pg_catalog.md5('ga:team:' || p_key || ':' || p_no::text)::uuid;
$$;
grant execute on function pg_temp.ga_team(text, integer) to authenticated;

insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000fc03',
    '00000000-0000-4000-8000-00000000fc01',
    'Group advance counts apply', 'group-advance-apply'
  );
select pg_temp.ga_make_division('10000000-0000-4000-8000-00000000fc03', 'ap9', 9,
  '[{"format":"round_robin","advance":7,"extra":{"groupCount":3,"groupAdvanceCounts":[3,2,2]}},{"format":"single_elim","advance":null,"extra":{"pairingRule":"avoid-v1"}}]'::jsonb);
-- Groups of three: teams 1-3, 4-6, 7-9.
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select '10000000-0000-4000-8000-00000000fc03', pg_temp.ga_div('ap9'),
       pg_temp.ga_stage_id('ap9', 1), pg_temp.ga_team('ap9', n), ((n - 1) / 3) + 1, n
from pg_catalog.generate_series(1, 9) as g(n);

select pg_temp.begin_request('00000000-0000-4000-8000-00000000fc01');
set local role authenticated;
select throws_ok(
  format($$select pg_temp.owner_update_stage(%L, $c$config || '{"pairingRule":"crossover-v1"}'::jsonb$c$)$$,
    pg_temp.ga_stage_id('ap9', 2)),
  '22023', 'invalid_pairing_config',
  'apply: crossover-v1 is rejected after a 3/2/2 source'
);
select throws_ok(
  format($$select pg_temp.owner_update_stage(%L, $c$config || '{"pairingRule":"draw-v1","byeRule":"draw"}'::jsonb$c$)$$,
    pg_temp.ga_stage_id('ap9', 2)),
  '22023', 'invalid_pairing_config',
  'apply: draw-v1 with byeRule is rejected after a 3/2/2 source'
);
-- Group A first three, group B and C first two, by finishing position.
select is(
  public.apply_advancement_v1(
    '10000000-0000-4000-8000-00000000fc03', pg_temp.ga_stage_id('ap9', 2),
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000fc03'),
    pg_temp.ga_entries(array[
      pg_temp.ga_team('ap9', 1), pg_temp.ga_team('ap9', 4), pg_temp.ga_team('ap9', 7),
      pg_temp.ga_team('ap9', 2), pg_temp.ga_team('ap9', 5), pg_temp.ga_team('ap9', 8),
      pg_temp.ga_team('ap9', 3)
    ]),
    '[]'::jsonb, null
  ) ->> 'ok',
  'true',
  'apply: avoid-v1 after a 3/2/2 round robin passes apply_advancement_v1'
);
reset role;
select is(
  (select pg_catalog.count(*)::integer from public.stage_entries
   where stage_id = pg_temp.ga_stage_id('ap9', 2)),
  7,
  'apply: all seven qualifiers entered the next stage'
);

-- The source cannot turn uneven while the next stage uses crossover-v1.
select pg_temp.ga_make_division('10000000-0000-4000-8000-00000000fc03', 'ap12', 12,
  '[{"format":"round_robin","advance":4,"extra":{"groupCount":2}},{"format":"single_elim","advance":null,"extra":{"pairingRule":"crossover-v1"}}]'::jsonb);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000fc01');
set local role authenticated;
select throws_ok(
  format($$select pg_temp.owner_update_stage(%L, $c$config || '{"groupAdvanceCounts":[3,1]}'::jsonb$c$)$$,
    pg_temp.ga_stage_id('ap12', 1)),
  '22023', 'invalid_pairing_config',
  'apply: a source cannot switch to 3/1 while the next stage uses crossover-v1'
);
select lives_ok(
  format($$select pg_temp.owner_update_stage(%L, $c$config || '{"groupAdvanceCounts":[2,2]}'::jsonb$c$)$$,
    pg_temp.ga_stage_id('ap12', 1)),
  'apply: equal 2/2 keeps crossover-v1 valid'
);
reset role;


-- 5. Uneven group double elimination: schedule generation and scoring --------
create function pg_temp.ga_seed_order(p_size integer)
returns integer[] language plpgsql immutable set search_path = '' as $$
declare
  size integer := 1;
  seed_order integer[] := array[1];
  next_order integer[];
  seed integer;
begin
  while size < p_size loop
    size := size * 2;
    next_order := array[]::integer[];
    foreach seed in array seed_order loop
      next_order := next_order || seed || (size + 1 - seed);
    end loop;
    seed_order := next_order;
  end loop;
  return seed_order;
end;
$$;

create function pg_temp.ga_match(
  p_key text, p_round integer, p_group integer, p_team_a uuid, p_team_b uuid
)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'match_key', p_key, 'round_no', p_round, 'group_no', p_group,
    'team_a_id', p_team_a, 'team_b_id', p_team_b, 'court_no', null,
    'scheduled_at', null, 'exact_time', true, 'conditional', false,
    'match_no', null
  );
$$;

create function pg_temp.ga_teams(p_division_id uuid)
returns uuid[] language sql stable set search_path = '' as $$
  select coalesce(pg_catalog.array_agg(team.id order by team.team_no), array[]::uuid[])
  from public.teams as team
  where team.division_id = p_division_id;
$$;

-- Balanced group sizes, larger groups first (10 teams / 3 groups = 4, 3, 3).
create function pg_temp.ga_groups(p_teams uuid[], p_group_count integer)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  groups jsonb := '[]'::jsonb;
  offset_no integer := 0;
  group_no integer;
  size integer;
begin
  for group_no in 1..p_group_count loop
    size := pg_catalog.cardinality(p_teams) / p_group_count
      + case when group_no <= pg_catalog.cardinality(p_teams) % p_group_count
        then 1 else 0 end;
    groups := groups || pg_catalog.jsonb_build_array(
      pg_catalog.to_jsonb(p_teams[offset_no + 1:offset_no + size])
    );
    offset_no := offset_no + size;
  end loop;
  return groups;
end;
$$;

-- The five core matches of a group of three or four teams with
-- placementScope 2 (keys and rounds follow group_double_elim_graph_v1).
create function pg_temp.ga_gde_matches(p_groups jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  result jsonb := '[]'::jsonb;
  group_no integer;
  members jsonb;
  seed_order integer[];
  core text;
  round_no integer;
  team_a uuid;
  team_b uuid;
  match_no integer;
begin
  for group_no in 1..pg_catalog.jsonb_array_length(p_groups) loop
    members := p_groups -> (group_no - 1);
    seed_order := pg_temp.ga_seed_order(4);
    foreach core in array array[
      'wb:r1:m1', 'wb:r1:m2', 'wb:r2:m1', 'lb:r1:m1', 'lb:r2:m1'
    ]::text[] loop
      team_a := null;
      team_b := null;
      if core like 'wb:r1:%' then
        match_no := (pg_catalog.regexp_match(core, ':m([0-9]+)$'))[1]::integer;
        if seed_order[match_no * 2 - 1] <= pg_catalog.jsonb_array_length(members) then
          team_a := (members ->> (seed_order[match_no * 2 - 1] - 1))::uuid;
        end if;
        if seed_order[match_no * 2] <= pg_catalog.jsonb_array_length(members) then
          team_b := (members ->> (seed_order[match_no * 2] - 1))::uuid;
        end if;
      end if;
      round_no := case when core like 'wb:%'
        then (pg_catalog.regexp_match(core, '^wb:r([0-9]+):'))[1]::integer
        else (pg_catalog.regexp_match(core, '^lb:r([0-9]+):'))[1]::integer + 1 end;
      result := result || pg_catalog.jsonb_build_array(pg_temp.ga_match(
        pg_catalog.format('gde:g%s:%s', group_no, core), round_no, group_no,
        team_a, team_b
      ));
    end loop;
  end loop;
  return result;
end;
$$;

-- Payload entry for one stage: stage 1 is a drawn group double elimination,
-- later stages carry placeholder matches only.
create function pg_temp.ga_stage_payload(p_stage_id uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  stage_row record;
  teams uuid[];
  group_count integer;
  groups jsonb;
  entries jsonb;
  input_ids jsonb;
begin
  select stage.format::text as format, stage.stage_order, stage.division_id, stage.config
  into stage_row
  from public.stages as stage
  where stage.id = p_stage_id;

  if stage_row.stage_order > 1 then
    return pg_catalog.jsonb_build_object(
      'stage_id', p_stage_id,
      'matches', pg_catalog.jsonb_build_array(
        pg_temp.ga_match('se:r1:m1', 1, null, null, null)
      ),
      'replace_entries', false, 'entries', '[]'::jsonb
    );
  end if;

  teams := pg_temp.ga_teams(stage_row.division_id);
  select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(item.id) order by item.id)
  into input_ids
  from pg_catalog.unnest(teams) as item(id);
  group_count := (stage_row.config ->> 'groupCount')::integer;
  groups := pg_temp.ga_groups(teams, group_count);
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', item.id,
    'group_no', (
      select g.ordinality
      from pg_catalog.jsonb_array_elements(groups) with ordinality as g(value, ordinality)
      where g.value @> pg_catalog.jsonb_build_array(item.id)
    ),
    'seed_in_stage', item.ordinality
  ) order by item.ordinality)
  into entries
  from pg_catalog.unnest(teams) with ordinality as item(id, ordinality);
  return pg_catalog.jsonb_build_object(
    'stage_id', p_stage_id,
    'matches', pg_temp.ga_gde_matches(groups),
    'replace_entries', true, 'entries', entries,
    'draw_snapshot', pg_catalog.jsonb_build_object(
      'version', 1, 'kind', 'group_double_elim', 'method', 'seed',
      'sameUnit', 'separate', 'groupCount', group_count,
      'inputTeamIds', input_ids, 'groups', groups, 'bracketOrders', groups
    )
  );
end;
$$;

create function pg_temp.ga_persist(p_tournament_id uuid)
returns jsonb language plpgsql volatile set search_path = '' as $$
begin
  perform pg_temp.begin_request('00000000-0000-4000-8000-00000000fc01');
  return public.persist_tournament_schedule(
    p_tournament_id,
    (select t.schedule_revision from public.tournaments as t where t.id = p_tournament_id),
    pg_catalog.jsonb_build_object(
      'version', 1,
      'stages', (
        select pg_catalog.jsonb_agg(
          pg_temp.ga_stage_payload(stage.id)
          order by stage.division_id, stage.stage_order
        )
        from public.stages as stage
        where stage.tournament_id = p_tournament_id
      )
    )
  );
end;
$$;

create function pg_temp.ga_score_payload(
  p_match_id uuid, p_score_a integer, p_score_b integer
)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'target', pg_catalog.jsonb_build_object(
      'expected', pg_catalog.jsonb_build_object(
        'id', match.id, 'tournament_id', match.tournament_id,
        'division_id', match.division_id, 'stage_id', match.stage_id,
        'match_key', match.match_key, 'team_a_id', match.team_a_id,
        'team_b_id', match.team_b_id, 'score_a', match.score_a,
        'score_b', match.score_b, 'end_scores', match.end_scores,
        'status', match.status
      ),
      'next', pg_catalog.jsonb_build_object(
        'score_a', p_score_a, 'score_b', p_score_b,
        'end_scores', null, 'status', 'done'
      )
    )
  )
  from public.matches as match
  where match.id = p_match_id;
$$;

-- Scores one match as the owner through the real RPC (atomic_score_graph_v1).
create function pg_temp.ga_score(
  p_tournament_id uuid, p_stage_id uuid, p_match_key text
)
returns text language plpgsql volatile set search_path = '' as $$
declare
  target_id uuid;
begin
  select match.id into target_id
  from public.matches as match
  where match.stage_id = p_stage_id and match.match_key = p_match_key;
  perform pg_temp.begin_request('00000000-0000-4000-8000-00000000fc01');
  return public.correct_match_score_v1(
    p_tournament_id,
    (select t.schedule_revision from public.tournaments as t where t.id = p_tournament_id),
    pg_temp.ga_score_payload(target_id, 13, 7)
  ) ->> 'code';
end;
$$;

create function pg_temp.ga_publish(p_tournament_id uuid)
returns void language plpgsql volatile set search_path = '' as $$
begin
  set local session_replication_role = replica;
  update public.tournaments
  set published_at = pg_catalog.now(), is_public = true
  where id = p_tournament_id;
  set local session_replication_role = origin;
end;
$$;

-- 5a. 2/1 (8 teams in two groups of 4) and 3/2/2 (9 teams in three groups of
-- 3; group 1 advances whole), placementScope 2.
insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000fc04',
    '00000000-0000-4000-8000-00000000fc01',
    'Group advance counts schedule', 'group-advance-schedule'
  );
select pg_temp.ga_make_division('10000000-0000-4000-8000-00000000fc04', 'g21', 8,
  '[{"format":"group_double_elim","advance":3,"extra":{"groupAdvanceCounts":[2,1]}},{"format":"single_elim","advance":null,"extra":{"pairingRule":"avoid-v1"}}]'::jsonb);
select pg_temp.ga_make_division('10000000-0000-4000-8000-00000000fc04', 'g322', 9,
  '[{"format":"group_double_elim","advance":7,"extra":{"groupCount":3,"groupAdvanceCounts":[3,2,2]}},{"format":"single_elim","advance":null,"extra":{"pairingRule":"avoid-v1"}}]'::jsonb);

select is(
  pg_temp.ga_persist('10000000-0000-4000-8000-00000000fc04') ->> 'ok',
  'true',
  'schedule: persist_tournament_schedule accepts uneven group double elimination (2/1 and 3/2/2)'
);
select is(
  (select pg_catalog.jsonb_build_array(
    (select pg_catalog.count(*) from public.matches where stage_id = pg_temp.ga_stage_id('g21', 1)),
    (select pg_catalog.count(*) from public.matches where stage_id = pg_temp.ga_stage_id('g322', 1))
  )),
  '[10,15]'::jsonb,
  'schedule: both group stages were written (10 and 15 group matches)'
);

select pg_temp.ga_publish('10000000-0000-4000-8000-00000000fc04');
select is(
  (select pg_catalog.jsonb_build_array(
    private.atomic_score_graph_v1(pg_temp.ga_stage_id('g21', 1)) -> 'ok',
    private.atomic_score_graph_v1(pg_temp.ga_stage_id('g322', 1)) -> 'ok'
  )),
  '[true,true]'::jsonb,
  'scoring: atomic_score_graph_v1 accepts both uneven stages'
);
select is(
  pg_temp.ga_score('10000000-0000-4000-8000-00000000fc04', pg_temp.ga_stage_id('g21', 1), 'gde:g2:wb:r1:m1'),
  'applied',
  'scoring: a score is written in the 2/1 stage'
);
select is(
  pg_temp.ga_score('10000000-0000-4000-8000-00000000fc04', pg_temp.ga_stage_id('g322', 1), 'gde:g1:wb:r1:m2'),
  'applied',
  'scoring: a score is written in the 3/2/2 stage'
);

-- 5b. Counts are checked against the drawn groups. Ten teams in groups of
-- 4, 3, 3 with placementScope 2: 2/2/3 lets the 3-team group 3 advance whole;
-- 3/2/2 would cut group 1 (4 teams) at 3, beyond placementScope, so the graph
-- rejects it even though the config alone is valid (a 3-team group exists).
insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000fc05',
    '00000000-0000-4000-8000-00000000fc01',
    'Group advance counts fit ok', 'group-advance-fit-ok'
  ),
  (
    '10000000-0000-4000-8000-00000000fc06',
    '00000000-0000-4000-8000-00000000fc01',
    'Group advance counts fit bad', 'group-advance-fit-bad'
  );
select pg_temp.ga_make_division('10000000-0000-4000-8000-00000000fc05', 'fit223', 10,
  '[{"format":"group_double_elim","advance":7,"extra":{"groupCount":3,"groupAdvanceCounts":[2,2,3]}},{"format":"single_elim","advance":null,"extra":{"pairingRule":"avoid-v1"}}]'::jsonb);
select pg_temp.ga_make_division('10000000-0000-4000-8000-00000000fc06', 'fit322', 10,
  '[{"format":"group_double_elim","advance":7,"extra":{"groupCount":3,"groupAdvanceCounts":[3,2,2]}},{"format":"single_elim","advance":null,"extra":{"pairingRule":"avoid-v1"}}]'::jsonb);
select is(
  pg_temp.ga_persist('10000000-0000-4000-8000-00000000fc05') ->> 'ok',
  'true',
  'schedule: 2/2/3 over groups of 4, 3, 3 is accepted (group 3 advances whole)'
);
select isnt(
  pg_temp.ga_persist('10000000-0000-4000-8000-00000000fc06') ->> 'ok',
  'true',
  'schedule: 3/2/2 over groups of 4, 3, 3 is rejected (group 1 cut at 3 > placementScope 2)'
);
select is(
  (select pg_catalog.count(*)::integer from public.matches
   where tournament_id = '10000000-0000-4000-8000-00000000fc06'),
  0,
  'schedule: the rejected schedule wrote no matches'
);


-- 6. Later-stage group double elimination with uneven counts ---------------
-- Stage 2 is a group double elimination with no current draw and a stage 3
-- after it, and stage 2 itself has groupAdvanceCounts. Scoring goes through
-- group_double_elim_entries_snapshot_v1 (entries from stage_entries).
create function pg_temp.ga_later_stage(
  p_tournament_id uuid, p_key text, p_team_count integer, p_counts jsonb
)
returns void language plpgsql volatile set search_path = '' as $$
declare
  groups jsonb;
  advance integer;
begin
  select pg_catalog.sum(item.value::integer)::integer into advance
  from pg_catalog.jsonb_array_elements_text(p_counts) as item(value);
  perform pg_temp.ga_make_division(p_tournament_id, p_key, p_team_count,
    pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('format', 'round_robin', 'advance', p_team_count),
      pg_catalog.jsonb_build_object('format', 'group_double_elim', 'advance', advance,
        'extra', pg_catalog.jsonb_build_object('groupCount', 3, 'groupAdvanceCounts', p_counts)),
      pg_catalog.jsonb_build_object('format', 'single_elim', 'advance', null,
        'extra', '{"pairingRule":"avoid-v1"}'::jsonb)
    ));
  groups := pg_temp.ga_groups(pg_temp.ga_teams(pg_temp.ga_div(p_key)), 3);
  insert into public.stage_entries (
    tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
  )
  select p_tournament_id, pg_temp.ga_div(p_key), pg_temp.ga_stage_id(p_key, 2), item.id,
    (select g.ordinality
     from pg_catalog.jsonb_array_elements(groups) with ordinality as g(value, ordinality)
     where g.value @> pg_catalog.jsonb_build_array(item.id)),
    item.ordinality
  from pg_catalog.unnest(pg_temp.ga_teams(pg_temp.ga_div(p_key))) with ordinality as item(id, ordinality);
  insert into public.matches (
    tournament_id, division_id, stage_id, match_key, round_no, group_no,
    team_a_id, team_b_id, status
  )
  select p_tournament_id, pg_temp.ga_div(p_key), pg_temp.ga_stage_id(p_key, 2),
    match.value ->> 'match_key', (match.value ->> 'round_no')::integer,
    (match.value ->> 'group_no')::integer, (match.value ->> 'team_a_id')::uuid,
    (match.value ->> 'team_b_id')::uuid, 'pending'
  from pg_catalog.jsonb_array_elements(pg_temp.ga_gde_matches(groups)) as match(value);
end;
$$;

insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000fc07',
    '00000000-0000-4000-8000-00000000fc01',
    'Group advance counts later', 'group-advance-later'
  ),
  (
    '10000000-0000-4000-8000-00000000fc08',
    '00000000-0000-4000-8000-00000000fc01',
    'Group advance counts later bad', 'group-advance-later-bad'
  );
-- Nine teams in groups of 3, 3, 3 with 3/2/2; ten teams in groups of 4, 3, 3
-- with 2/2/3 (fits) and, in its own tournament, 3/2/2 (does not fit).
select pg_temp.ga_later_stage('10000000-0000-4000-8000-00000000fc07', 'l9', 9, '[3,2,2]');
select pg_temp.ga_later_stage('10000000-0000-4000-8000-00000000fc07', 'l10', 10, '[2,2,3]');
select pg_temp.ga_later_stage('10000000-0000-4000-8000-00000000fc08', 'l10bad', 10, '[3,2,2]');
select pg_temp.ga_publish('10000000-0000-4000-8000-00000000fc07');
select pg_temp.ga_publish('10000000-0000-4000-8000-00000000fc08');

select is(
  (select pg_catalog.jsonb_build_array(
    private.atomic_score_graph_v1(pg_temp.ga_stage_id('l9', 2)) -> 'ok',
    private.atomic_score_graph_v1(pg_temp.ga_stage_id('l10', 2)) -> 'ok'
  )),
  '[true,true]'::jsonb,
  'later stage: atomic_score_graph_v1 accepts an uneven stage 2 without a draw (3/2/2 over 3,3,3; 2/2/3 over 4,3,3)'
);
select is(
  pg_temp.ga_score('10000000-0000-4000-8000-00000000fc07', pg_temp.ga_stage_id('l9', 2), 'gde:g1:wb:r1:m2'),
  'applied',
  'later stage: a stage-2 score is written with 3/2/2'
);
select is(
  pg_temp.ga_score('10000000-0000-4000-8000-00000000fc07', pg_temp.ga_stage_id('l10', 2), 'gde:g1:wb:r1:m1'),
  'applied',
  'later stage: a stage-2 score is written with 2/2/3 over groups of 4, 3, 3'
);
-- Regression for the entries snapshot fit check: without it the stage would be
-- scored although group 1 (4 teams) is cut at 3, beyond placementScope 2.
select isnt(
  private.atomic_score_graph_v1(pg_temp.ga_stage_id('l10bad', 2)) -> 'ok',
  'true'::jsonb,
  'later stage: 3/2/2 over entries in groups of 4, 3, 3 is rejected by the entries snapshot'
);
select is(
  private.group_double_elim_entries_snapshot_v1(
    (select config from public.stages where id = pg_temp.ga_stage_id('l10bad', 2)),
    (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
       'team_id', entry.team_id, 'group_no', entry.group_no, 'seed_in_stage', entry.seed_in_stage))
     from public.stage_entries as entry where entry.stage_id = pg_temp.ga_stage_id('l10bad', 2)),
    10
  ),
  null,
  'later stage: group_double_elim_entries_snapshot_v1 returns null for that layout'
);


-- 7. change_stage_structure and the structure lock ---------------------------
insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000fc09',
    '00000000-0000-4000-8000-00000000fc01',
    'Group advance counts change', 'group-advance-change'
  );
select pg_temp.ga_make_division('10000000-0000-4000-8000-00000000fc09', 'c9', 9,
  '[{"format":"round_robin","advance":6,"extra":{"groupCount":3}},{"format":"single_elim","advance":null}]'::jsonb);
select pg_temp.ga_make_division('10000000-0000-4000-8000-00000000fc09', 'c8', 8,
  '[{"format":"round_robin","advance":4,"extra":{"groupCount":2}},{"format":"single_elim","advance":null}]'::jsonb);
select pg_temp.ga_make_division('10000000-0000-4000-8000-00000000fc09', 'c7', 7,
  '[{"format":"round_robin","advance":6,"extra":{"groupCount":3}},{"format":"single_elim","advance":null}]'::jsonb);
select pg_temp.ga_make_division('10000000-0000-4000-8000-00000000fc09', 'c9b', 9,
  '[{"format":"round_robin","advance":9},{"format":"round_robin","advance":7,"extra":{"groupCount":3}},{"format":"single_elim","advance":null}]'::jsonb);

select is(
  pg_temp.ga_change('10000000-0000-4000-8000-00000000fc09', pg_temp.ga_div('c9'),
    pg_temp.ga_stage_id('c9', 1),
    pg_temp.ga_cfg('round_robin', 7, '{"groupCount":3,"groupAdvanceCounts":[3,2,2]}')) ->> 'ok',
  'true',
  'change_stage_structure: a round robin with 3/2/2 returns ok'
);
select is(
  pg_temp.ga_change('10000000-0000-4000-8000-00000000fc09', pg_temp.ga_div('c8'),
    pg_temp.ga_stage_id('c8', 1),
    pg_temp.ga_cfg('group_double_elim', 3, '{"groupAdvanceCounts":[2,1]}')) ->> 'ok',
  'true',
  'change_stage_structure: a group double elimination with 2/1 returns ok'
);
select is(
  pg_temp.ga_change('10000000-0000-4000-8000-00000000fc09', pg_temp.ga_div('c9b'),
    pg_temp.ga_stage_id('c9b', 2),
    pg_temp.ga_cfg('round_robin', 7, '{"groupCount":3,"groupAdvanceCounts":[2,3,2]}')) ->> 'ok',
  'true',
  'change_stage_structure: a later stage with 2/3/2 returns ok'
);
select is(
  pg_temp.ga_change('10000000-0000-4000-8000-00000000fc09', pg_temp.ga_div('c7'),
    pg_temp.ga_stage_id('c7', 1),
    pg_temp.ga_cfg('round_robin', 7, '{"groupCount":3,"groupAdvanceCounts":[3,3,1]}')) ->> 'code',
  'invalid_payload',
  'change_stage_structure: 3/3/1 over 7 teams (only one 3-team group) is invalid_payload'
);
select is(
  pg_temp.ga_change('10000000-0000-4000-8000-00000000fc09', pg_temp.ga_div('c7'),
    pg_temp.ga_stage_id('c7', 2),
    pg_temp.ga_cfg('round_robin', null, '{"groupCount":2,"groupAdvanceCounts":[3,3]}')) ->> 'code',
  'invalid_payload',
  'change_stage_structure: the last stage cannot carry groupAdvanceCounts'
);
select is(
  (select pg_catalog.jsonb_build_array(
    (select config -> 'groupAdvanceCounts' from public.stages where id = pg_temp.ga_stage_id('c9', 1)),
    (select config -> 'groupAdvanceCounts' from public.stages where id = pg_temp.ga_stage_id('c8', 1)),
    (select config -> 'groupAdvanceCounts' from public.stages where id = pg_temp.ga_stage_id('c9b', 2))
  )),
  '[[3,2,2],[2,1],[2,3,2]]'::jsonb,
  'change_stage_structure: the accepted counts were stored'
);

-- Once matches exist the counts are structure (stage_graph_locked); with only
-- a current draw on the stage they stay editable (not a draw input).
select pg_temp.begin_request('00000000-0000-4000-8000-00000000fc01');
set local role authenticated;
select throws_ok(
  format($$select pg_temp.owner_update_stage(%L, $c$config || '{"groupAdvanceCounts":[2,3,2]}'::jsonb$c$)$$,
    pg_temp.ga_stage_id('fit223', 1)),
  '55000', 'stage_graph_locked',
  'lock: groupAdvanceCounts cannot change once the stage has matches'
);
reset role;
select is(
  private.stage_draw_input_signature_v1('group_double_elim',
    pg_temp.ga_cfg('group_double_elim', 3, '{"groupAdvanceCounts":[2,1]}')),
  private.stage_draw_input_signature_v1('group_double_elim',
    pg_temp.ga_cfg('group_double_elim', 3, '{"groupAdvanceCounts":[1,2]}')),
  'lock: groupAdvanceCounts is not a draw input'
);

insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000fc0a',
    '00000000-0000-4000-8000-00000000fc01',
    'Group advance counts draw', 'group-advance-draw'
  );
select pg_temp.ga_make_division('10000000-0000-4000-8000-00000000fc0a', 'd8', 8,
  '[{"format":"group_double_elim","advance":3,"extra":{"groupAdvanceCounts":[2,1]}},{"format":"single_elim","advance":null,"extra":{"pairingRule":"avoid-v1"}}]'::jsonb);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000fc01');
select is(
  public.save_stage_draw_v1(
    '10000000-0000-4000-8000-00000000fc0a', pg_temp.ga_div('d8'), pg_temp.ga_stage_id('d8', 1),
    (select schedule_revision from public.tournaments where id = '10000000-0000-4000-8000-00000000fc0a'),
    'draw', null,
    pg_temp.ga_stage_payload(pg_temp.ga_stage_id('d8', 1)) -> 'draw_snapshot'
  ) ->> 'ok',
  'true',
  'lock: the 2/1 stage can be drawn before any match exists'
);
select pg_temp.begin_request('00000000-0000-4000-8000-00000000fc01');
set local role authenticated;
select lives_ok(
  format($$select pg_temp.owner_update_stage(%L, $c$config || '{"groupAdvanceCounts":[1,2]}'::jsonb$c$)$$,
    pg_temp.ga_stage_id('d8', 1)),
  'lock: with only a current draw the counts can still be edited'
);
reset role;

select * from finish();
rollback;
