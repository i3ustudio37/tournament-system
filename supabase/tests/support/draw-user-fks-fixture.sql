-- Isolated #384 fixture; payloads follow draw_snapshots_test.sql.
create function pg_temp.begin_request(p_user_id uuid)
returns void
language plpgsql
as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text,
    true
  );
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  perform pg_catalog.set_config('private.s9a_failpoint', '', true);
end;
$$;
grant execute on function pg_temp.begin_request(uuid) to authenticated;

-- Callers pass ids as untyped literals and CASE results (text); the payload
-- stores them as JSON strings either way.
create function pg_temp.match_json(
  p_stage_id text,
  p_key text,
  p_group integer,
  p_team_a text,
  p_team_b text
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'match_key', p_key,
    'round_no', coalesce(
      ((pg_catalog.regexp_match(p_key, ':r([0-9]+):'))[1])::integer,
      1
    ),
    'group_no', p_group,
    'team_a_id', p_team_a,
    'team_b_id', p_team_b,
    'court_no', null,
    'scheduled_at', null,
    'exact_time', true,
    'conditional', false,
    'match_no', null
  )
$$;

create function pg_temp.schedule_payload(p_extended boolean, p_redrawn boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'stages', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000e411',
        'matches', case when p_extended then pg_catalog.jsonb_build_array(
          pg_temp.match_json(
            '50000000-0000-4000-8000-00000000e411', 'rr:g1:r1:m1', 1,
            '60000000-0000-4000-8000-00000000e411',
            case when p_redrawn then '60000000-0000-4000-8000-00000000e413'
              else '60000000-0000-4000-8000-00000000e412' end
          ),
          pg_temp.match_json(
            '50000000-0000-4000-8000-00000000e411', 'rr:g2:r1:m1', 2,
            '60000000-0000-4000-8000-00000000e414',
            '60000000-0000-4000-8000-00000000e415'
          ),
          pg_temp.match_json(
            '50000000-0000-4000-8000-00000000e411', 'rr:g2:r2:m1', 2,
            case when p_redrawn then '60000000-0000-4000-8000-00000000e412'
              else '60000000-0000-4000-8000-00000000e413' end,
            '60000000-0000-4000-8000-00000000e415'
          ),
          pg_temp.match_json(
            '50000000-0000-4000-8000-00000000e411', 'rr:g2:r3:m1', 2,
            case when p_redrawn then '60000000-0000-4000-8000-00000000e412'
              else '60000000-0000-4000-8000-00000000e413' end,
            '60000000-0000-4000-8000-00000000e414'
          )
        ) else pg_catalog.jsonb_build_array(
          pg_temp.match_json(
            '50000000-0000-4000-8000-00000000e411', 'rr:g1:r1:m1', 1,
            '60000000-0000-4000-8000-00000000e411',
            case when p_redrawn then '60000000-0000-4000-8000-00000000e413'
              else '60000000-0000-4000-8000-00000000e412' end
          ),
          pg_temp.match_json(
            '50000000-0000-4000-8000-00000000e411', 'rr:g2:r1:m1', 2,
            case when p_redrawn then '60000000-0000-4000-8000-00000000e412'
              else '60000000-0000-4000-8000-00000000e413' end,
            '60000000-0000-4000-8000-00000000e414'
          )
        ) end,
        'replace_entries', true,
        'entries', case when p_extended then
          pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000e411', 'group_no', case when p_redrawn then 1 else 1 end, 'seed_in_stage', 1),
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000e412', 'group_no', case when p_redrawn then 2 else 1 end, 'seed_in_stage', 2),
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000e413', 'group_no', case when p_redrawn then 1 else 2 end, 'seed_in_stage', 3),
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000e414', 'group_no', case when p_redrawn then 2 else 2 end, 'seed_in_stage', 4),
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000e415', 'group_no', 2, 'seed_in_stage', 5)
          )
        else
          pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000e411', 'group_no', 1, 'seed_in_stage', 1),
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000e412', 'group_no', 1, 'seed_in_stage', 2),
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000e413', 'group_no', 2, 'seed_in_stage', 3),
            pg_catalog.jsonb_build_object('team_id', '60000000-0000-4000-8000-00000000e414', 'group_no', 2, 'seed_in_stage', 4)
          )
        end,
        'draw_snapshot', case
          when not p_extended then pg_catalog.jsonb_build_object(
            'version', 1, 'kind', 'groups',
            'method', coalesce((select stage.config ->> 'groupMethod' from public.stages as stage where stage.id = '50000000-0000-4000-8000-00000000e411'), 'random'),
            'sameUnit', coalesce((select stage.config ->> 'sameUnit' from public.stages as stage where stage.id = '50000000-0000-4000-8000-00000000e411'), 'separate'),
            'groupCount', 2,
            'inputTeamIds', pg_catalog.jsonb_build_array(
              '60000000-0000-4000-8000-00000000e411',
              '60000000-0000-4000-8000-00000000e412',
              '60000000-0000-4000-8000-00000000e413',
              '60000000-0000-4000-8000-00000000e414'
            ),
            'groups', pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_array(
                '60000000-0000-4000-8000-00000000e411',
                '60000000-0000-4000-8000-00000000e412'
              ),
              pg_catalog.jsonb_build_array(
                '60000000-0000-4000-8000-00000000e413',
                '60000000-0000-4000-8000-00000000e414'
              )
            )
          )
          when not p_redrawn then pg_catalog.jsonb_build_object(
            'version', 1, 'kind', 'groups',
            'method', coalesce((select stage.config ->> 'groupMethod' from public.stages as stage where stage.id = '50000000-0000-4000-8000-00000000e411'), 'random'),
            'sameUnit', coalesce((select stage.config ->> 'sameUnit' from public.stages as stage where stage.id = '50000000-0000-4000-8000-00000000e411'), 'separate'),
            'groupCount', 2,
            'inputTeamIds', pg_catalog.jsonb_build_array(
              '60000000-0000-4000-8000-00000000e411',
              '60000000-0000-4000-8000-00000000e412',
              '60000000-0000-4000-8000-00000000e413',
              '60000000-0000-4000-8000-00000000e414',
              '60000000-0000-4000-8000-00000000e415'
            ),
            'groups', pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_array(
                '60000000-0000-4000-8000-00000000e411',
                '60000000-0000-4000-8000-00000000e412'
              ),
              pg_catalog.jsonb_build_array(
                '60000000-0000-4000-8000-00000000e413',
                '60000000-0000-4000-8000-00000000e414',
                '60000000-0000-4000-8000-00000000e415'
              )
            )
          )
          else pg_catalog.jsonb_build_object(
            'version', 1, 'kind', 'groups',
            'method', coalesce((select stage.config ->> 'groupMethod' from public.stages as stage where stage.id = '50000000-0000-4000-8000-00000000e411'), 'random'),
            'sameUnit', coalesce((select stage.config ->> 'sameUnit' from public.stages as stage where stage.id = '50000000-0000-4000-8000-00000000e411'), 'separate'),
            'groupCount', 2,
            'inputTeamIds', pg_catalog.jsonb_build_array(
              '60000000-0000-4000-8000-00000000e411',
              '60000000-0000-4000-8000-00000000e412',
              '60000000-0000-4000-8000-00000000e413',
              '60000000-0000-4000-8000-00000000e414',
              '60000000-0000-4000-8000-00000000e415'
            ),
            'groups', pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_array(
                '60000000-0000-4000-8000-00000000e411',
                '60000000-0000-4000-8000-00000000e413'
              ),
              pg_catalog.jsonb_build_array(
                '60000000-0000-4000-8000-00000000e412',
                '60000000-0000-4000-8000-00000000e414',
                '60000000-0000-4000-8000-00000000e415'
              )
            )
          )
        end
      ),
      pg_catalog.jsonb_build_object(
        'stage_id', '50000000-0000-4000-8000-00000000e412',
        'matches', pg_catalog.jsonb_build_array(
          pg_temp.match_json(
            '50000000-0000-4000-8000-00000000e412', 'se:r1:m1', null,
            null, null
          )
        ),
        'replace_entries', false,
        'entries', '[]'::jsonb
      )
    )
  )
$$;

create function pg_temp.persist_current(p_extended boolean, p_redrawn boolean)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare revision bigint;
begin
  select tournament.schedule_revision into revision
  from public.tournaments as tournament
  where tournament.id = '10000000-0000-4000-8000-00000000e411';
  return public.persist_tournament_schedule(
    '10000000-0000-4000-8000-00000000e411', revision,
    pg_temp.schedule_payload(p_extended, p_redrawn)
  );
end;
$$;
create function pg_temp.redraw_current(p_snapshot jsonb, p_reason text)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare revision bigint;
begin
  select tournament.schedule_revision into revision
  from public.tournaments as tournament
  where tournament.id = '10000000-0000-4000-8000-00000000e411';
  return public.redraw_stage_v1(
    '10000000-0000-4000-8000-00000000e411',
    '50000000-0000-4000-8000-00000000e411',
    revision, p_reason, p_snapshot
  );
end;
$$;
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000e411', 'm41-owner@example.test'),
  ('00000000-0000-4000-8000-00000000e412', 'm41-other@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  ('10000000-0000-4000-8000-00000000e411', '00000000-0000-4000-8000-00000000e411', 'Draw snapshots', 'm41-draw-user-fks');
insert into public.divisions (id, tournament_id, name, division_order) values
  ('20000000-0000-4000-8000-00000000e411', '10000000-0000-4000-8000-00000000e411', 'Main', 1);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('50000000-0000-4000-8000-00000000e411', '10000000-0000-4000-8000-00000000e411', '20000000-0000-4000-8000-00000000e411', 1, 'Group', 'round_robin', '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('50000000-0000-4000-8000-00000000e412', '10000000-0000-4000-8000-00000000e411', '20000000-0000-4000-8000-00000000e411', 2, 'Final', 'single_elim', '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');
insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('60000000-0000-4000-8000-00000000e411', '10000000-0000-4000-8000-00000000e411', '20000000-0000-4000-8000-00000000e411', 'A', 1),
  ('60000000-0000-4000-8000-00000000e412', '10000000-0000-4000-8000-00000000e411', '20000000-0000-4000-8000-00000000e411', 'B', 2),
  ('60000000-0000-4000-8000-00000000e413', '10000000-0000-4000-8000-00000000e411', '20000000-0000-4000-8000-00000000e411', 'C', 3),
  ('60000000-0000-4000-8000-00000000e414', '10000000-0000-4000-8000-00000000e411', '20000000-0000-4000-8000-00000000e411', 'D', 4);


insert into public.tournaments(id,owner_id,name,public_slug) values
 ('10000000-0000-4000-8000-00000000e412','00000000-0000-4000-8000-00000000e412','Other owner','m41-other-owner');
create function pg_temp.draw_and_redraw() returns void language plpgsql as $$
declare result jsonb;
begin
 perform pg_temp.begin_request('00000000-0000-4000-8000-00000000e411');
 result:=pg_temp.persist_current(false,false);
 if result->>'ok' is distinct from 'true' then raise exception 'draw failed: %',result; end if;
 perform pg_temp.begin_request('00000000-0000-4000-8000-00000000e411');
 result:=pg_temp.redraw_current(pg_temp.schedule_payload(false,true)->'stages'->0->'draw_snapshot','M41 redraw');
 if result->>'ok' is distinct from 'true' then raise exception 'redraw failed: %',result; end if;
 -- Seed an audit record too: unpublished draw RPCs intentionally do not log.
 insert into public.operation_log(tournament_id,actor,action)
 values('10000000-0000-4000-8000-00000000e411','00000000-0000-4000-8000-00000000e411','redraw');
end; $$;
create function pg_temp.assert_deleted() returns setof text language plpgsql as $$
declare tab text; n bigint;
begin
 foreach tab in array array['tournaments','divisions','stages','matches','stage_draws','stage_draw_audits','operation_log'] loop
  execute format('select count(*) from public.%I where %I=$1',tab,case when tab='tournaments' then 'id' else 'tournament_id' end)
   into n using '10000000-0000-4000-8000-00000000e411'::uuid;
  return next is(n,0::bigint,tab||' owner cascade leaves no rows');
 end loop;
 return next is((select count(*) from public.tournaments where id='10000000-0000-4000-8000-00000000e412'),1::bigint,'other owner tournament preserved');
end; $$;
