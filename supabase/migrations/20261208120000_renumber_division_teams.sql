-- RN1: atomically renumber one division's roster in the requested order.
-- Contract: docs/roster-renumber-plan.md §2.1 (P3-a, P4-b, P4-c).
--
-- Adds only public.renumber_division_teams_v1(uuid, uuid, uuid[]).
-- Security: the definer bypasses RLS, so verify ownership before waiting for
-- the tournament lock and scope roster reads and writes to the verified division.
-- The published settings guard still applies to both updates.
set lock_timeout = '5s';

create function public.renumber_division_teams_v1(
  p_tournament_id uuid,
  p_division_id uuid,
  p_team_ids uuid[]
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  team_count integer := pg_catalog.cardinality(p_team_ids);
  locked_ids uuid[];
  max_team_no integer;
  base bigint;
  changed_ids uuid[];
begin
  if p_tournament_id is null or p_division_id is null or p_team_ids is null
    or pg_catalog.array_ndims(p_team_ids) is distinct from 1
    or team_count not between 1 and 200
    or exists (select 1 from pg_catalog.unnest(p_team_ids) as requested(id) where requested.id is null)
  then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  perform 1
  from public.divisions as division
  where division.id = p_division_id
    and division.tournament_id = p_tournament_id
  for key share;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.published_at is not null
  ) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'published');
  end if;

  select coalesce(pg_catalog.array_agg(locked.id), array[]::uuid[]), pg_catalog.max(locked.team_no)
    into locked_ids, max_team_no
  from (
    select team.id, team.team_no
    from public.teams as team
    where team.tournament_id = p_tournament_id and team.division_id = p_division_id
    for update
  ) as locked;

  if team_count <> pg_catalog.cardinality(locked_ids)
    or not (p_team_ids @> locked_ids and locked_ids @> p_team_ids)
  then
    -- The locked ids are unique, so equal cardinality and mutual containment
    -- also rule out duplicate inputs.
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'roster_changed');
  end if;

  base := greatest(max_team_no, team_count);
  if base + team_count > 2147483647 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid_state');
  end if;

  -- Move only changed rows above both the old and final number ranges.
  with moved as (
    update public.teams as team
    set team_no = base + requested.pos
    from pg_catalog.unnest(p_team_ids) with ordinality as requested(id, pos)
    where team.tournament_id = p_tournament_id
      and team.division_id = p_division_id
      and team.id = requested.id
      and team.team_no <> requested.pos
    returning team.id
  )
  select pg_catalog.array_agg(moved.id) into changed_ids from moved;

  if changed_ids is null then
    return pg_catalog.jsonb_build_object('ok', true, 'changed', 0);
  end if;

  update public.teams as team
  set team_no = requested.pos
  from pg_catalog.unnest(p_team_ids) with ordinality as requested(id, pos)
  where team.tournament_id = p_tournament_id
    and team.division_id = p_division_id
    and team.id = requested.id
    and team.id = any(changed_ids);

  return pg_catalog.jsonb_build_object('ok', true, 'changed', pg_catalog.cardinality(changed_ids));
end;
$$;

alter function public.renumber_division_teams_v1(uuid, uuid, uuid[]) owner to postgres;
revoke all on function public.renumber_division_teams_v1(uuid, uuid, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.renumber_division_teams_v1(uuid, uuid, uuid[]) to authenticated;

notify pgrst, 'reload schema';
reset lock_timeout;

-- Down: removes the RPC. Previously saved team numbers stay in place.
-- renumber-teams:down:begin
-- drop function if exists public.renumber_division_teams_v1(uuid, uuid, uuid[]);
-- renumber-teams:down:end
