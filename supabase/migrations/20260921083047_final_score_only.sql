-- Accept final-score-only writes for every scoring mode while preserving
-- legacy per-end score arrays for corrections and reopen operations.

create or replace function private.atomic_score_state_valid_v1(
  mode text,
  points_to_win integer,
  ends_limit integer,
  score_a integer,
  score_b integer,
  end_scores jsonb,
  match_status public.match_status,
  allow_complete_playing boolean default false
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  item jsonb;
  a integer;
  b integer;
  total_a integer := 0;
  total_b integer := 0;
  count_ends integer := 0;
begin
  if mode is null or mode not in ('timed', 'open', 'ends')
     or points_to_win is null or points_to_win <= 0
     or score_a is null or score_b is null
     or score_a < 0 or score_b < 0
     or score_a > points_to_win or score_b > points_to_win
     or match_status not in ('playing', 'done') then
    return false;
  end if;

  if mode <> 'ends' or end_scores is null then
    if end_scores is not null then return false; end if;
    return match_status = 'playing' or score_a <> score_b;
  end if;

  if ends_limit is null or ends_limit <= 0
     or pg_catalog.jsonb_typeof(end_scores) <> 'array'
     or pg_catalog.jsonb_array_length(end_scores) > 1024 then
    return false;
  end if;

  for item in select value from pg_catalog.jsonb_array_elements(end_scores) as entry(value) loop
    count_ends := count_ends + 1;
    if pg_catalog.jsonb_typeof(item) <> 'array'
       or pg_catalog.jsonb_array_length(item) <> 2 then
      return false;
    end if;
    a := private.atomic_score_int_v1(item -> 0);
    b := private.atomic_score_int_v1(item -> 1);
    if a is null or b is null
       or not ((a between 1 and 6 and b = 0) or (b between 1 and 6 and a = 0)) then
      return false;
    end if;
    -- Extra ends exist only to break a tie after the configured limit.
    if count_ends > ends_limit and total_a <> total_b then return false; end if;
    total_a := total_a + a;
    total_b := total_b + b;
    if total_a > points_to_win or total_b > points_to_win then return false; end if;
  end loop;

  if total_a <> score_a or total_b <> score_b then return false; end if;

  if count_ends < ends_limit or total_a = total_b then
    return match_status = 'playing';
  end if;
  if match_status = 'done' then return true; end if;
  return allow_complete_playing;
end;
$$;

revoke execute on function private.atomic_score_state_valid_v1(text,integer,integer,integer,integer,jsonb,public.match_status,boolean)
  from public, anon, authenticated, service_role;
