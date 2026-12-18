begin;
select no_plan();
-- Full advancement (advanceCount = the stage's own entrant count) for every
-- stage format, through save, structure change, schedule generation and
-- scoring. M1 = 20261006090000_full_advancement.sql.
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

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000fa01', 'full-adv-owner@example.test');

insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000fa01',
    '00000000-0000-4000-8000-00000000fa01',
    'Full advancement save',
    'full-adv-save'
  );

-- Stage config in the canonical stored shape. p_extra overrides the defaults.
create function pg_temp.fa_cfg(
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

create function pg_temp.fa_item(
  p_name text,
  p_format text,
  p_advance integer,
  p_extra jsonb default '{}'::jsonb
)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'existing_stage_id', null,
    'name', p_name,
    'format', p_format,
    'config', pg_temp.fa_cfg(p_format, p_advance, p_extra)
  );
$$;

-- A division with p_team_count teams and directly inserted stages. Direct
-- inserts bypass the RPC validators, like data written before M1 would be.
-- p_stages is an array of {format, advance, extra}.
create function pg_temp.fa_make_division(
  p_tournament_id uuid,
  p_key text,
  p_team_count integer,
  p_stages jsonb
)
returns void language plpgsql set search_path = '' as $$
declare
  division_id uuid := pg_catalog.md5('fa:division:' || p_key)::uuid;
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
  select pg_catalog.md5('fa:team:' || p_key || ':' || n::text)::uuid,
         p_tournament_id, division_id, p_key || ' team ' || n::text, n
  from pg_catalog.generate_series(1, p_team_count) as g(n);
  for stage_item in select value from pg_catalog.jsonb_array_elements(p_stages)
  loop
    stage_no := stage_no + 1;
    insert into public.stages (
      id, tournament_id, division_id, stage_order, name, format, config
    ) values (
      pg_catalog.md5('fa:stage:' || p_key || ':' || stage_no::text)::uuid,
      p_tournament_id, division_id, stage_no, p_key || ' stage ' || stage_no::text,
      (stage_item ->> 'format')::public.stage_format,
      pg_temp.fa_cfg(
        stage_item ->> 'format',
        (stage_item ->> 'advance')::integer,
        coalesce(stage_item -> 'extra', '{}'::jsonb)
      )
    );
  end loop;
end;
$$;

create function pg_temp.fa_stage_id(p_key text, p_stage_no integer)
returns uuid language sql immutable set search_path = '' as $$
  select pg_catalog.md5('fa:stage:' || p_key || ':' || p_stage_no::text)::uuid;
$$;

create function pg_temp.fa_replace(
  p_tournament_id uuid, p_division_id uuid, p_items jsonb
)
returns jsonb language plpgsql volatile set search_path = '' as $$
begin
  perform pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
  return public.replace_division_stage_plan_v1(
    p_tournament_id,
    p_division_id,
    (select t.schedule_revision from public.tournaments as t
     where t.id = p_tournament_id),
    pg_catalog.jsonb_build_object('version', 1, 'stages', p_items)
  );
end;
$$;

create function pg_temp.fa_change(
  p_tournament_id uuid, p_division_id uuid, p_stage_id uuid,
  p_format text, p_config jsonb
)
returns jsonb language plpgsql volatile set search_path = '' as $$
begin
  perform pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
  return public.change_stage_structure(
    p_tournament_id,
    p_division_id,
    p_stage_id,
    (select t.schedule_revision from public.tournaments as t
     where t.id = p_tournament_id),
    pg_catalog.jsonb_build_object('format', p_format, 'config', p_config)
  );
end;
$$;

create function pg_temp.fa_div(p_key text)
returns uuid language sql immutable set search_path = '' as $$
  select pg_catalog.md5('fa:division:' || p_key)::uuid;
$$;


-- 1. Save: replace_division_stage_plan_v1 --------------------------------------
-- Cases marked (1.1) are the plan section 1.1 reproduction: before M1 the
-- 2 <= next < current entrant check rejects them with invalid_payload.
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'save4', 4, '[]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'save8', 8, '[]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'save10', 10, '[]'::jsonb);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('save4'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('RR full', 'round_robin', 4),
      pg_temp.fa_item('Final', 'single_elim', null)
    )
  ) ->> 'code',
  'applied',
  'replace (1.1): a round robin can advance every entrant'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('save4'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('Swiss full', 'swiss', 4),
      pg_temp.fa_item('Final', 'single_elim', null)
    )
  ) ->> 'code',
  'applied',
  'replace (1.1): a Swiss stage can advance every entrant'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('save8'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('RR full', 'round_robin', 8, '{"groupCount":2}'),
      pg_temp.fa_item('Final', 'single_elim', null)
    )
  ) ->> 'code',
  'applied',
  'replace: two round robin groups can advance all eight entrants'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('save8'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('SE full', 'single_elim', 8, '{"placementScope":4}'),
      pg_temp.fa_item('Final', 'round_robin', null)
    )
  ) ->> 'code',
  'applied',
  'replace: a single elimination can advance every entrant beyond its placementScope'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('save8'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('DE full', 'double_elim', 8, '{"placementRule":"band"}'),
      pg_temp.fa_item('Final', 'single_elim', null)
    )
  ) ->> 'code',
  'applied',
  'replace: a band double elimination can advance every entrant'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('save8'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('DE full', 'double_elim', 8, '{"placementScope":4}'),
      pg_temp.fa_item('Final', 'single_elim', null)
    )
  ) ->> 'code',
  'invalid_payload',
  'replace: a non-band double elimination cannot advance every entrant'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('save10'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('GDE full', 'group_double_elim', 10, '{"groupCount":3}'),
      pg_temp.fa_item('Final', 'single_elim', null)
    )
  ) ->> 'code',
  'applied',
  'replace: ten entrants in three unequal groups can all advance'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('save10'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('GDE 8 of 10', 'group_double_elim', 8, '{"groupCount":3}'),
      pg_temp.fa_item('Final', 'single_elim', null)
    )
  ) ->> 'code',
  'invalid_payload',
  'replace: a partial advanceCount still needs an equal split per group'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('save10'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('GDE scope 4', 'group_double_elim', 10,
        '{"groupCount":3,"placementScope":4}'),
      pg_temp.fa_item('Final', 'single_elim', null)
    )
  ) ->> 'code',
  'invalid_payload',
  'replace: full advancement still bounds placementScope by the smallest group'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('save8'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('SE 3 of 8', 'single_elim', 3),
      pg_temp.fa_item('Final', 'single_elim', null)
    )
  ) ->> 'code',
  'invalid_payload',
  'replace: a partial elimination advanceCount above placementScope is still rejected'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('save4'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('RR over', 'round_robin', 5),
      pg_temp.fa_item('Final', 'single_elim', null)
    )
  ) ->> 'code',
  'invalid_payload',
  'replace: advancing more teams than enter the stage is still rejected'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('save4'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('RR full', 'round_robin', 4),
      pg_temp.fa_item('RR over', 'round_robin', 5),
      pg_temp.fa_item('Final', 'single_elim', null)
    )
  ) ->> 'code',
  'invalid_payload',
  'replace: a later stage cannot advance more teams than the full-advancement stage before it sends'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('save8'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('RR full', 'round_robin', 8, '{"groupCount":2}'),
      pg_temp.fa_item('SE full', 'single_elim', 8, '{"placementScope":4}'),
      pg_temp.fa_item('Final', 'round_robin', null)
    )
  ) ->> 'code',
  'applied',
  'replace: consecutive full-advancement stages are accepted'
);

-- 2. Pairing rule after a full-advancement group double elimination -----------
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'pair8', 8, '[]'::jsonb);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('pair8'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('GDE full', 'group_double_elim', 8),
      pg_temp.fa_item('Final', 'single_elim', null, '{"pairingRule":"crossover-v1"}')
    )
  ) ->> 'code',
  'invalid_payload',
  'pairing: crossover-v1 after a full-advancement group double elimination is rejected'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('pair8'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('GDE full', 'group_double_elim', 8),
      pg_temp.fa_item('Final', 'single_elim', null, '{"pairingRule":"draw-v1"}')
    )
  ) ->> 'code',
  'invalid_payload',
  'pairing: draw-v1 after a full-advancement group double elimination is rejected'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('pair8'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('GDE full', 'group_double_elim', 8),
      pg_temp.fa_item('Final', 'single_elim', null, '{"pairingRule":"avoid-v1"}')
    )
  ) ->> 'code',
  'applied',
  'pairing: avoid-v1 after a full-advancement group double elimination is accepted'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('pair8'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('GDE 4 of 8', 'group_double_elim', 4),
      pg_temp.fa_item('Final', 'single_elim', null, '{"pairingRule":"crossover-v1"}')
    )
  ) ->> 'code',
  'applied',
  'pairing: crossover-v1 after a partial group double elimination is unchanged'
);

select is(
  pg_temp.fa_replace(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('pair8'),
    pg_catalog.jsonb_build_array(
      pg_temp.fa_item('RR full', 'round_robin', 8, '{"groupCount":2}'),
      pg_temp.fa_item('Final', 'single_elim', null, '{"pairingRule":"crossover-v1"}')
    )
  ) ->> 'code',
  'applied',
  'pairing: crossover-v1 after a full-advancement round robin is unchanged'
);

select is(
  (select pg_catalog.jsonb_build_array(
    private.stage_pairing_config_valid_v1(
      'group_double_elim', pg_temp.fa_cfg('group_double_elim', 8),
      'single_elim', pg_temp.fa_cfg('single_elim', null, '{"pairingRule":"crossover-v1"}'),
      8
    ),
    private.stage_pairing_config_valid_v1(
      'group_double_elim', pg_temp.fa_cfg('group_double_elim', 8),
      'single_elim', pg_temp.fa_cfg('single_elim', null, '{"pairingRule":"avoid-v1"}'),
      8
    ),
    private.stage_pairing_config_valid_v1(
      'group_double_elim', pg_temp.fa_cfg('group_double_elim', 8),
      'single_elim', pg_temp.fa_cfg('single_elim', null),
      8
    ),
    -- without the source entrant count full advancement is unknown (old behaviour)
    private.stage_pairing_config_valid_v1(
      'group_double_elim', pg_temp.fa_cfg('group_double_elim', 8),
      'single_elim', pg_temp.fa_cfg('single_elim', null, '{"pairingRule":"crossover-v1"}'),
      null::bigint
    ),
    private.stage_pairing_config_valid_v1(
      'group_double_elim', pg_temp.fa_cfg('group_double_elim', 8),
      'single_elim', pg_temp.fa_cfg('single_elim', null, '{"pairingRule":"crossover-v1"}')
    )
  )),
  '[false,true,true,true,true]'::jsonb,
  'pairing validator: crossover needs a partial source; avoid-v1, no rule, and a null count behave as before'
);

-- 3. Structure change: change_stage_structure ---------------------------------
-- Stages are written directly, so they behave like rows saved before M1.
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'chg-rr', 4,
  '[{"format":"round_robin","advance":2},{"format":"single_elim","advance":null}]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'chg-swiss', 4,
  '[{"format":"swiss","advance":2},{"format":"single_elim","advance":null}]'::jsonb);

select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('chg-rr'),
    pg_temp.fa_stage_id('chg-rr', 1), 'round_robin', pg_temp.fa_cfg('round_robin', 4)
  ) ->> 'ok',
  'true',
  'change (1.1): a round robin stage can be changed to advance every entrant'
);

select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('chg-swiss'),
    pg_temp.fa_stage_id('chg-swiss', 1), 'swiss', pg_temp.fa_cfg('swiss', 4)
  ) ->> 'ok',
  'true',
  'change (1.1): a Swiss stage can be changed to advance every entrant'
);

-- An earlier stage that advances everyone: editing the stage after it works.
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'cf-rr', 4,
  '[{"format":"round_robin","advance":4},{"format":"single_elim","advance":null}]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'cf-swiss', 4,
  '[{"format":"swiss","advance":4},{"format":"single_elim","advance":null}]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'cf-se', 8,
  '[{"format":"single_elim","advance":8,"extra":{"placementScope":4}},{"format":"round_robin","advance":null}]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'cf-de', 8,
  '[{"format":"double_elim","advance":8,"extra":{"placementRule":"band"}},{"format":"single_elim","advance":null}]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'cf-gde', 10,
  '[{"format":"group_double_elim","advance":10,"extra":{"groupCount":3}},{"format":"single_elim","advance":null}]'::jsonb);

select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('cf-rr'),
    pg_temp.fa_stage_id('cf-rr', 2), 'single_elim', pg_temp.fa_cfg('single_elim', null)
  ) ->> 'ok',
  'true',
  'change (1.1): the stage after a full-advancement round robin can be changed'
);
select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('cf-swiss'),
    pg_temp.fa_stage_id('cf-swiss', 2), 'single_elim', pg_temp.fa_cfg('single_elim', null)
  ) ->> 'ok',
  'true',
  'change: the stage after a full-advancement Swiss stage can be changed'
);
select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('cf-se'),
    pg_temp.fa_stage_id('cf-se', 2), 'round_robin', pg_temp.fa_cfg('round_robin', null)
  ) ->> 'ok',
  'true',
  'change: the stage after a full-advancement single elimination can be changed'
);
select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('cf-de'),
    pg_temp.fa_stage_id('cf-de', 2), 'single_elim', pg_temp.fa_cfg('single_elim', null)
  ) ->> 'ok',
  'true',
  'change: the stage after a full-advancement band double elimination can be changed'
);
select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('cf-gde'),
    pg_temp.fa_stage_id('cf-gde', 2), 'single_elim', pg_temp.fa_cfg('single_elim', null)
  ) ->> 'ok',
  'true',
  'change: the stage after a full-advancement group double elimination can be changed'
);

-- More teams than the stage before can send is still rejected.
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'cf-over', 4,
  '[{"format":"round_robin","advance":4},{"format":"round_robin","advance":2},{"format":"single_elim","advance":null}]'::jsonb);
select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('cf-over'),
    pg_temp.fa_stage_id('cf-over', 2), 'round_robin', pg_temp.fa_cfg('round_robin', 5)
  ) ->> 'code',
  'invalid_payload',
  'change: advancing more teams than the full-advancement stage before sends is rejected'
);
select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('cf-over'),
    pg_temp.fa_stage_id('cf-over', 1), 'round_robin', pg_temp.fa_cfg('round_robin', 5)
  ) ->> 'code',
  'invalid_payload',
  'change: advancing more teams than enter the stage is rejected'
);

-- Editing stage 1 while stage 2 advances everyone and stage 3 follows.
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'cd-rr2', 4,
  '[{"format":"round_robin","advance":4},{"format":"round_robin","advance":4},{"format":"single_elim","advance":null}]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'cd-se', 8,
  '[{"format":"round_robin","advance":8,"extra":{"groupCount":2}},{"format":"single_elim","advance":8,"extra":{"placementScope":4}},{"format":"round_robin","advance":null}]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'cd-de', 8,
  '[{"format":"round_robin","advance":8,"extra":{"groupCount":2}},{"format":"double_elim","advance":8,"extra":{"placementRule":"band"}},{"format":"round_robin","advance":null}]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'cd-gde', 10,
  '[{"format":"round_robin","advance":10},{"format":"group_double_elim","advance":10,"extra":{"groupCount":3}},{"format":"single_elim","advance":null}]'::jsonb);

select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('cd-rr2'),
    pg_temp.fa_stage_id('cd-rr2', 1), 'round_robin', pg_temp.fa_cfg('round_robin', 4)
  ) ->> 'ok',
  'true',
  'change (1.1): stage 1 can be edited while a full-advancement round robin is stage 2 with a stage 3 after it'
);
select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('cd-se'),
    pg_temp.fa_stage_id('cd-se', 1), 'round_robin', pg_temp.fa_cfg('round_robin', 8, '{"groupCount":2}')
  ) ->> 'ok',
  'true',
  'change: stage 1 can be edited while a full-advancement single elimination is stage 2 with a stage 3 after it'
);
select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('cd-de'),
    pg_temp.fa_stage_id('cd-de', 1), 'round_robin', pg_temp.fa_cfg('round_robin', 8, '{"groupCount":2}')
  ) ->> 'ok',
  'true',
  'change: stage 1 can be edited while a full-advancement band double elimination is stage 2'
);
select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('cd-gde'),
    pg_temp.fa_stage_id('cd-gde', 1), 'round_robin', pg_temp.fa_cfg('round_robin', 10)
  ) ->> 'ok',
  'true',
  'change: stage 1 can be edited while a full-advancement group double elimination is stage 2'
);
select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('cd-rr2'),
    pg_temp.fa_stage_id('cd-rr2', 1), 'round_robin', pg_temp.fa_cfg('round_robin', 3)
  ) ->> 'code',
  'invalid_payload',
  'change: lowering stage 1 below the full-advancement stage after it is rejected'
);

-- The edited stage itself advancing everyone, for each format.
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'ct-se', 8,
  '[{"format":"single_elim","advance":4},{"format":"round_robin","advance":null}]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'ct-de', 8,
  '[{"format":"double_elim","advance":2},{"format":"round_robin","advance":null}]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'ct-gde', 10,
  '[{"format":"group_double_elim","advance":6,"extra":{"groupCount":3}},{"format":"single_elim","advance":null}]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa01', 'ct-gde8', 8,
  '[{"format":"group_double_elim","advance":4},{"format":"single_elim","advance":null}]'::jsonb);

select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('ct-se'),
    pg_temp.fa_stage_id('ct-se', 1), 'single_elim', pg_temp.fa_cfg('single_elim', 8, '{"placementScope":4}')
  ) ->> 'ok',
  'true',
  'change: a single elimination can be changed to advance every entrant'
);
select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('ct-de'),
    pg_temp.fa_stage_id('ct-de', 1), 'double_elim', pg_temp.fa_cfg('double_elim', 8, '{"placementScope":4}')
  ) ->> 'code',
  'invalid_payload',
  'change: a non-band double elimination cannot be changed to advance every entrant'
);
select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('ct-de'),
    pg_temp.fa_stage_id('ct-de', 1), 'double_elim', pg_temp.fa_cfg('double_elim', 8, '{"placementRule":"band"}')
  ) ->> 'ok',
  'true',
  'change: a band double elimination can be changed to advance every entrant'
);
select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('ct-gde'),
    pg_temp.fa_stage_id('ct-gde', 1), 'group_double_elim', pg_temp.fa_cfg('group_double_elim', 10, '{"groupCount":3}')
  ) ->> 'ok',
  'true',
  'change: a group double elimination can be changed to advance all ten entrants in three groups'
);
select is(
  pg_temp.fa_change(
    '10000000-0000-4000-8000-00000000fa01', pg_temp.fa_div('ct-gde8'),
    pg_temp.fa_stage_id('ct-gde8', 1), 'group_double_elim', pg_temp.fa_cfg('group_double_elim', 9)
  ) ->> 'code',
  'invalid_payload',
  'change: a partial group double elimination advanceCount still needs an equal split'
);

-- 4. Validators: wrapper, tie boundary v1 and v2 -------------------------------
-- Expected values are what the pre-M1 functions return (read from a database
-- at migration 20261003090000 before M1 was written).
create temporary table fa_cfg_cases (
  n integer primary key, f text, adv integer, extra jsonb, last_stage boolean,
  expected boolean
);
insert into fa_cfg_cases values
  (1,  'round_robin',        2,    '{}',                                                              false, true),
  (2,  'round_robin',        4,    '{}',                                                              false, true),
  (3,  'single_elim',        4,    '{}',                                                              false, false),
  (4,  'single_elim',        4,    '{"placementScope":4}',                                            false, true),
  (5,  'double_elim',        8,    '{"placementScope":4}',                                            false, false),
  (6,  'double_elim',        8,    '{"placementRule":"band","placementScope":2}',                     false, false),
  (7,  'group_double_elim',  10,   '{"groupCount":3}',                                                false, false),
  (8,  'group_double_elim',  6,    '{"groupCount":3}',                                                false, true),
  (9,  'group_double_elim',  7,    '{"groupCount":3}',                                                false, false),
  (10, 'group_double_elim',  null, '{}',                                                              true,  false),
  (11, 'round_robin',        null, '{}',                                                              true,  true),
  (12, 'swiss',              null, '{}',                                                              false, false),
  (13, 'x',                  2,    '{}',                                                              false, false),
  (14, 'single_elim',        2,    '{}',                                                              false, true),
  (15, 'swiss',              4,    '{}',                                                              false, true);

select is(
  coalesce((
    select string_agg(c.n::text, ',' order by c.n)
    from fa_cfg_cases as c
    where private.stage_structure_change_config_valid_v1(
      c.f, pg_temp.fa_cfg(c.f, c.adv, c.extra), c.last_stage
    ) is distinct from c.expected
  ), ''),
  '',
  'the 3-argument validator returns what it returned before M1 for every case'
);

select is(
  coalesce((
    select string_agg(c.n::text, ',' order by c.n)
    from fa_cfg_cases as c
    where private.stage_structure_change_config_valid_v1(
      c.f, pg_temp.fa_cfg(c.f, c.adv, c.extra), c.last_stage, null::bigint
    ) is distinct from c.expected
  ), ''),
  '',
  'the 4-argument validator with a null entrant count equals the 3-argument one'
);

select is(
  (select pg_catalog.jsonb_agg(
    private.stage_structure_change_config_valid_v1(
      v.f, pg_temp.fa_cfg(v.f, v.adv, v.extra), false, v.cnt
    ) order by v.n)
  from (values
    (1, 'round_robin', 4, '{}'::jsonb, 4::bigint),
    (2, 'single_elim', 4, '{}'::jsonb, 4::bigint),
    (3, 'single_elim', 4, '{}'::jsonb, 8::bigint),
    (4, 'double_elim', 8, '{"placementScope":4}'::jsonb, 8::bigint),
    (5, 'double_elim', 8, '{"placementRule":"band"}'::jsonb, 8::bigint),
    (6, 'double_elim', 8, '{"placementRule":"band"}'::jsonb, 9::bigint),
    (7, 'group_double_elim', 10, '{"groupCount":3}'::jsonb, 10::bigint),
    (8, 'group_double_elim', 10, '{"groupCount":3}'::jsonb, 11::bigint),
    (9, 'swiss', 4, '{}'::jsonb, 4::bigint)
  ) as v(n, f, adv, extra, cnt)),
  '[true,true,false,false,true,false,true,false,true]'::jsonb,
  'the 4-argument validator accepts full advancement only when advanceCount equals the entrant count'
);

select is(
  (select pg_catalog.jsonb_agg(
    private.stage_group_double_elim_tie_boundary_valid_v1(
      pg_temp.fa_cfg('group_double_elim', v.adv, v.extra), v.cnt
    ) order by v.n)
  from (values
    (1, 4, '{}'::jsonb, 8::bigint),
    (2, 8, '{}'::jsonb, 8::bigint),
    (3, 10, '{"groupCount":3}'::jsonb, 10::bigint),
    (4, 6, '{"groupCount":3}'::jsonb, 10::bigint),
    (5, 6, '{"groupCount":3,"tieMode":"tie","placementScope":3}'::jsonb, 12::bigint),
    (6, 4, '{"tieMode":"tie","placementScope":4}'::jsonb, 8::bigint),
    (7, 8, '{"placementScope":4}'::jsonb, 8::bigint),
    (8, 4, '{}'::jsonb, 3::bigint),
    (9, null, '{}'::jsonb, 8::bigint)
  ) as v(n, adv, extra, cnt)),
  '[true,false,false,true,true,true,true,false,false]'::jsonb,
  'tie boundary v1 is unchanged: full advancement is still not valid there'
);

select is(
  (select pg_catalog.jsonb_agg(
    private.stage_group_double_elim_tie_boundary_valid_v2(
      pg_temp.fa_cfg('group_double_elim', v.adv, v.extra), v.cnt
    ) order by v.n)
  from (values
    (1, 4, '{}'::jsonb, 8::bigint),
    (2, 8, '{}'::jsonb, 8::bigint),
    (3, 10, '{"groupCount":3}'::jsonb, 10::bigint),
    (4, 6, '{"groupCount":3}'::jsonb, 10::bigint),
    (5, 6, '{"groupCount":3,"tieMode":"tie","placementScope":3}'::jsonb, 12::bigint),
    (6, 4, '{"tieMode":"tie","placementScope":4}'::jsonb, 8::bigint),
    (7, 8, '{"placementScope":4}'::jsonb, 8::bigint),
    (8, 4, '{}'::jsonb, 3::bigint),
    (9, null, '{}'::jsonb, 8::bigint),
    (10, 10, '{"groupCount":3,"placementScope":4}'::jsonb, 10::bigint),
    (11, 10, '{"groupCount":3}'::jsonb, 11::bigint)
  ) as v(n, adv, extra, cnt)),
  '[true,true,true,true,true,true,true,false,false,false,false]'::jsonb,
  'tie boundary v2 equals v1 except that full advancement is valid when the group shape is'
);

-- 5. Catalog: owner, SECURITY DEFINER, empty search_path and EXECUTE grants of
-- every function M1 rewrites or adds. The "before" values are the ones the
-- pre-M1 functions have in the local database (owner postgres, search_path "",
-- the two RPCs SECURITY DEFINER with EXECUTE for authenticated only, the
-- private functions invoker with no EXECUTE for PUBLIC/anon/authenticated/
-- service_role).
create function pg_temp.fa_shape(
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
  pg_temp.fa_shape('public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', 'v', true, true)
  and pg_temp.fa_shape('public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)', 'v', true, true),
  'both rewritten RPCs stay SECURITY DEFINER with an empty search_path and EXECUTE for authenticated only'
);
select ok(
  pg_temp.fa_shape('private.stage_structure_change_config_valid_v1(text,jsonb,boolean)', 'i', false, false)
  and pg_temp.fa_shape('private.stage_structure_change_config_valid_v1(text,jsonb,boolean,bigint)', 'i', false, false)
  and pg_temp.fa_shape('private.stage_group_double_elim_tie_boundary_valid_v1(jsonb,bigint)', 'i', false, false)
  and pg_temp.fa_shape('private.stage_group_double_elim_tie_boundary_valid_v2(jsonb,bigint)', 'i', false, false),
  'the validators, old and new, have no EXECUTE for PUBLIC, anon, authenticated or service_role'
);
select ok(
  pg_temp.fa_shape('private.group_double_elim_graph_v1(jsonb,jsonb,jsonb)', 'i', false, false)
  and pg_temp.fa_shape('private.group_double_elim_entries_snapshot_v1(jsonb,jsonb,bigint)', 'i', false, false)
  and pg_temp.fa_shape('private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb,bigint)', 'i', false, false)
  and pg_temp.fa_shape('private.stage_pairing_config_valid_v1(text,jsonb,text,jsonb)', 'i', false, false),
  'the graph, entries snapshot and pairing validators keep their volatility, search_path and revoked EXECUTE'
);
select ok(
  not exists (
    select 1
    from pg_catalog.pg_proc as procedure
    join pg_catalog.pg_namespace as namespace on namespace.oid = procedure.pronamespace
    cross join lateral pg_catalog.aclexplode(
      coalesce(procedure.proacl, pg_catalog.acldefault('f', procedure.proowner))
    ) as privilege
    where namespace.nspname = 'private'
      and procedure.proname in (
        'stage_structure_change_config_valid_v1',
        'stage_group_double_elim_tie_boundary_valid_v2'
      )
      and (
        privilege.grantee = 0
        or privilege.grantee in (
          select role.oid from pg_catalog.pg_roles as role
          where role.rolname in ('anon', 'authenticated', 'service_role')
        )
      )
  ),
  'no validator overload is executable by PUBLIC, anon, authenticated or service_role'
);

-- 6. Schedule generation and scoring ----------------------------------------
-- persist_tournament_schedule needs a payload for every stage of the
-- tournament, so each scenario gets its own tournament.
create function pg_temp.fa_seed_order(p_size integer)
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

create function pg_temp.fa_match(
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

-- Teams of a division in team_no order.
create function pg_temp.fa_teams(p_division_id uuid)
returns uuid[] language sql stable set search_path = '' as $$
  select coalesce(pg_catalog.array_agg(team.id order by team.team_no), array[]::uuid[])
  from public.teams as team
  where team.division_id = p_division_id;
$$;

-- Balanced group sizes, larger groups first (10 teams / 3 groups = 4, 3, 3).
create function pg_temp.fa_groups(p_teams uuid[], p_group_count integer)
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
create function pg_temp.fa_gde_matches(p_groups jsonb)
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
    seed_order := pg_temp.fa_seed_order(4);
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
      result := result || pg_catalog.jsonb_build_array(pg_temp.fa_match(
        pg_catalog.format('gde:g%s:%s', group_no, core), round_no, group_no,
        team_a, team_b
      ));
    end loop;
  end loop;
  return result;
end;
$$;

-- Payload entry for one stage: stage 1 gets a draw (group double elimination
-- or bracket), later stages carry placeholder matches only.
create function pg_temp.fa_stage_payload(p_stage_id uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  stage_row record;
  teams uuid[];
  group_count integer;
  groups jsonb;
  entries jsonb;
  snapshot jsonb;
  input_ids jsonb;
  bracket_size integer;
  seed_order integer[];
  matches jsonb := '[]'::jsonb;
  prefix text;
  round_no integer;
  match_no integer;
  team_count integer;
begin
  select stage.format::text as format, stage.stage_order, stage.division_id, stage.config
  into stage_row
  from public.stages as stage
  where stage.id = p_stage_id;

  if stage_row.stage_order > 1 then
    matches := pg_catalog.jsonb_build_array(
      pg_temp.fa_match(
        case stage_row.format when 'round_robin' then 'rr:g1:r1:m1' else 'se:r1:m1' end,
        1, case stage_row.format when 'round_robin' then 1 else null end,
        null, null
      )
    );
    return pg_catalog.jsonb_build_object(
      'stage_id', p_stage_id, 'matches', matches,
      'replace_entries', false, 'entries', '[]'::jsonb
    );
  end if;

  teams := pg_temp.fa_teams(stage_row.division_id);
  team_count := pg_catalog.cardinality(teams);
  select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(item.id) order by item.id)
  into input_ids
  from pg_catalog.unnest(teams) as item(id);

  if stage_row.format = 'group_double_elim' then
    group_count := (stage_row.config ->> 'groupCount')::integer;
    groups := pg_temp.fa_groups(teams, group_count);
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
    snapshot := pg_catalog.jsonb_build_object(
      'version', 1, 'kind', 'group_double_elim', 'method', 'seed',
      'sameUnit', 'separate', 'groupCount', group_count,
      'inputTeamIds', input_ids, 'groups', groups, 'bracketOrders', groups
    );
    return pg_catalog.jsonb_build_object(
      'stage_id', p_stage_id,
      'matches', pg_temp.fa_gde_matches(groups),
      'replace_entries', true, 'entries', entries, 'draw_snapshot', snapshot
    );
  end if;

  -- Bracket stage (single or double elimination): first round plus a few
  -- later rounds. Only the first round is checked against the draw.
  prefix := case stage_row.format when 'single_elim' then 'se' else 'de:wb' end;
  bracket_size := 1;
  while bracket_size < team_count loop bracket_size := bracket_size * 2; end loop;
  seed_order := pg_temp.fa_seed_order(bracket_size);
  for match_no in 1..bracket_size / 2 loop
    matches := matches || pg_catalog.jsonb_build_array(pg_temp.fa_match(
      pg_catalog.format('%s:r1:m%s', prefix, match_no), 1, null,
      case when seed_order[match_no * 2 - 1] <= team_count
        then teams[seed_order[match_no * 2 - 1]] end,
      case when seed_order[match_no * 2] <= team_count
        then teams[seed_order[match_no * 2]] end
    ));
  end loop;
  round_no := 2;
  while bracket_size / (2 ^ round_no)::integer >= 1 loop
    for match_no in 1..bracket_size / (2 ^ round_no)::integer loop
      matches := matches || pg_catalog.jsonb_build_array(pg_temp.fa_match(
        pg_catalog.format('%s:r%s:m%s', prefix, round_no, match_no),
        round_no, null, null, null
      ));
    end loop;
    round_no := round_no + 1;
  end loop;
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'team_id', item.id, 'group_no', null, 'seed_in_stage', item.ordinality
  ) order by item.ordinality)
  into entries
  from pg_catalog.unnest(teams) with ordinality as item(id, ordinality);
  return pg_catalog.jsonb_build_object(
    'stage_id', p_stage_id,
    'matches', matches,
    'replace_entries', true, 'entries', entries,
    'draw_snapshot', pg_catalog.jsonb_build_object(
      'version', 1, 'kind', 'bracket', 'inputTeamIds', input_ids,
      'order', pg_catalog.to_jsonb(teams)
    )
  );
end;
$$;

create function pg_temp.fa_persist(p_tournament_id uuid)
returns jsonb language plpgsql volatile set search_path = '' as $$
begin
  perform pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
  return public.persist_tournament_schedule(
    p_tournament_id,
    (select t.schedule_revision from public.tournaments as t where t.id = p_tournament_id),
    pg_catalog.jsonb_build_object(
      'version', 1,
      'stages', (
        select pg_catalog.jsonb_agg(
          pg_temp.fa_stage_payload(stage.id)
          order by stage.division_id, stage.stage_order
        )
        from public.stages as stage
        where stage.tournament_id = p_tournament_id
      )
    )
  );
end;
$$;

create function pg_temp.fa_score_payload(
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
create function pg_temp.fa_score(
  p_tournament_id uuid, p_stage_id uuid, p_match_key text
)
returns text language plpgsql volatile set search_path = '' as $$
declare
  target_id uuid;
begin
  select match.id into target_id
  from public.matches as match
  where match.stage_id = p_stage_id and match.match_key = p_match_key;
  perform pg_temp.begin_request('00000000-0000-4000-8000-00000000fa01');
  return public.correct_match_score_v1(
    p_tournament_id,
    (select t.schedule_revision from public.tournaments as t where t.id = p_tournament_id),
    pg_temp.fa_score_payload(target_id, 13, 7)
  ) ->> 'code';
end;
$$;

-- 6a. persist: group double elimination (10 teams / 3 groups and 8 teams /
-- 2 groups with placementScope 2), double elimination, and a single
-- elimination whose placementScope is below its entrant count.
insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000fa02',
    '00000000-0000-4000-8000-00000000fa01',
    'Full advancement schedule', 'full-adv-schedule'
  );
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa02', 'pg10', 10,
  '[{"format":"group_double_elim","advance":10,"extra":{"groupCount":3}},{"format":"single_elim","advance":null}]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa02', 'pg8', 8,
  '[{"format":"group_double_elim","advance":8},{"format":"single_elim","advance":null}]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa02', 'pde8', 8,
  '[{"format":"double_elim","advance":8,"extra":{"placementRule":"band"}},{"format":"single_elim","advance":null}]'::jsonb);
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa02', 'pse8', 8,
  '[{"format":"single_elim","advance":8},{"format":"round_robin","advance":null}]'::jsonb);

select is(
  pg_temp.fa_persist('10000000-0000-4000-8000-00000000fa02') ->> 'ok',
  'true',
  'persist_tournament_schedule accepts full advancement for group double elimination (10 teams in 3 groups, 8 teams in 2 groups with placementScope 2), double elimination and a single elimination with placementScope below its entrants'
);

select is(
  (select pg_catalog.jsonb_build_array(
    (select pg_catalog.count(*) from public.matches
     where stage_id = pg_temp.fa_stage_id('pg10', 1)),
    (select pg_catalog.count(*) from public.stage_entries
     where stage_id = pg_temp.fa_stage_id('pg10', 1)),
    (select pg_catalog.count(*) from public.matches
     where stage_id = pg_temp.fa_stage_id('pg8', 1)),
    (select pg_catalog.count(*) from public.stage_draws
     where tournament_id = '10000000-0000-4000-8000-00000000fa02' and is_current)
  )),
  '[15,10,10,4]'::jsonb,
  'the persisted schedule has 15 group matches and 10 entries for ten teams in three groups, 10 for eight in two, and four current draws'
);

-- 6b. scoring through atomic_score_graph_v1 (the first stage has a draw).
set local session_replication_role = replica;
update public.tournaments
set published_at = pg_catalog.now(), is_public = true
where id = '10000000-0000-4000-8000-00000000fa02';
set local session_replication_role = origin;

select is(
  (select pg_catalog.jsonb_build_array(
    private.atomic_score_graph_v1(pg_temp.fa_stage_id('pg10', 1)) -> 'ok',
    private.atomic_score_graph_v1(pg_temp.fa_stage_id('pg8', 1)) -> 'ok'
  )),
  '[true,true]'::jsonb,
  'atomic_score_graph_v1 accepts the full-advancement group double elimination stages (10 teams in 3 groups; 8 teams in 2 groups with placementScope 2)'
);

select is(
  pg_temp.fa_score(
    '10000000-0000-4000-8000-00000000fa02', pg_temp.fa_stage_id('pg10', 1), 'gde:g2:wb:r1:m2'
  ),
  'applied',
  'a score can be written in a three-team group of a full-advancement stage'
);
select is(
  pg_temp.fa_score(
    '10000000-0000-4000-8000-00000000fa02', pg_temp.fa_stage_id('pg10', 1), 'gde:g1:wb:r1:m1'
  ),
  'applied',
  'a score can be written in a four-team group of a full-advancement stage'
);
select is(
  pg_temp.fa_score(
    '10000000-0000-4000-8000-00000000fa02', pg_temp.fa_stage_id('pg8', 1), 'gde:g2:wb:r1:m1'
  ),
  'applied',
  'a score can be written in the 8-team, 2-group stage with placementScope 2'
);
select is(
  (select next_match.team_a_id is not null and next_match.team_b_id is not null
   from public.matches as next_match
   where next_match.stage_id = pg_temp.fa_stage_id('pg10', 1)
     and next_match.match_key = 'gde:g2:wb:r2:m1'),
  true,
  'score propagation fills the next winners round of the three-team group'
);

-- 6c. Stage 2 is a group double elimination with no current draw and a stage 3
-- after it, and stage 2 itself advances everyone (ten teams in groups of
-- 4, 3 and 3). Its entries come from the committed stage_entries, so scoring
-- goes through group_double_elim_entries_snapshot_v1 instead of a draw
-- snapshot. This case fails when that function is left unchanged.
insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000fa03',
    '00000000-0000-4000-8000-00000000fa01',
    'Full advancement later stage', 'full-adv-later'
  );
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa03', 's2', 10,
  '[{"format":"round_robin","advance":10},{"format":"group_double_elim","advance":10,"extra":{"groupCount":3}},{"format":"single_elim","advance":null}]'::jsonb);

insert into public.stage_entries (
  tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
)
select
  '10000000-0000-4000-8000-00000000fa03',
  pg_temp.fa_div('s2'),
  pg_temp.fa_stage_id('s2', 2),
  item.id,
  (select g.ordinality
   from pg_catalog.jsonb_array_elements(
     pg_temp.fa_groups(pg_temp.fa_teams(pg_temp.fa_div('s2')), 3)
   ) with ordinality as g(value, ordinality)
   where g.value @> pg_catalog.jsonb_build_array(item.id)),
  item.ordinality
from pg_catalog.unnest(pg_temp.fa_teams(pg_temp.fa_div('s2'))) with ordinality as item(id, ordinality);

insert into public.matches (
  tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, status
)
select
  '10000000-0000-4000-8000-00000000fa03',
  pg_temp.fa_div('s2'),
  pg_temp.fa_stage_id('s2', 2),
  match.value ->> 'match_key',
  (match.value ->> 'round_no')::integer,
  (match.value ->> 'group_no')::integer,
  (match.value ->> 'team_a_id')::uuid,
  (match.value ->> 'team_b_id')::uuid,
  'pending'
from pg_catalog.jsonb_array_elements(
  pg_temp.fa_gde_matches(pg_temp.fa_groups(pg_temp.fa_teams(pg_temp.fa_div('s2')), 3))
) as match(value);

set local session_replication_role = replica;
update public.tournaments
set published_at = pg_catalog.now(), is_public = true
where id = '10000000-0000-4000-8000-00000000fa03';
set local session_replication_role = origin;

select is(
  private.atomic_score_graph_v1(pg_temp.fa_stage_id('s2', 2)) -> 'ok',
  'true'::jsonb,
  'atomic_score_graph_v1 accepts a later-stage group double elimination that advances everyone (no draw, uneven groups)'
);
select is(
  pg_temp.fa_score(
    '10000000-0000-4000-8000-00000000fa03', pg_temp.fa_stage_id('s2', 2), 'gde:g2:wb:r1:m2'
  ),
  'applied',
  'a score can be written in a later-stage group double elimination that advances everyone'
);

-- 6d. Data written before M1, scheduled after M1. The runner applies M1 before
-- this file starts, so "before M1" is represented by rows that only use
-- configs the pre-M1 validators accept (group double elimination advancing 4
-- of 8, no full advancement anywhere), written directly like old data.
-- Scheduling that data must behave as it did before.
insert into public.tournaments (id, owner_id, name, public_slug) values
  (
    '10000000-0000-4000-8000-00000000fa04',
    '00000000-0000-4000-8000-00000000fa01',
    'Pre-M1 data', 'full-adv-pre-m1'
  );
select pg_temp.fa_make_division('10000000-0000-4000-8000-00000000fa04', 'old8', 8,
  '[{"format":"group_double_elim","advance":4},{"format":"single_elim","advance":null,"extra":{"placementScope":4}}]'::jsonb);

select ok(
  private.stage_structure_change_config_valid_v1(
    'group_double_elim', pg_temp.fa_cfg('group_double_elim', 4), false
  )
  and private.stage_group_double_elim_tie_boundary_valid_v1(
    pg_temp.fa_cfg('group_double_elim', 4), 8
  ),
  'the pre-M1 fixture config is valid under the unchanged 3-argument validator and tie boundary v1'
);
select is(
  pg_temp.fa_persist('10000000-0000-4000-8000-00000000fa04') ->> 'ok',
  'true',
  'persist_tournament_schedule schedules data created with pre-M1 configs after M1'
);

select * from finish();
rollback;
