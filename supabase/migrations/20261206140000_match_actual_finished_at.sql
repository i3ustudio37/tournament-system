alter table public.matches add column actual_finished_at timestamptz;

create function private.set_match_actual_finished_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- Trust only the previous row and the server's clock.
  if new.status <> 'done' then
    new.actual_finished_at := null;
  elsif old.status = 'done' then
    new.actual_finished_at := old.actual_finished_at;
  elsif new.actual_started_at is not null then
    new.actual_finished_at := pg_catalog.now();
  else
    new.actual_finished_at := null;
  end if;
  return new;
end;
$$;
alter function private.set_match_actual_finished_at() owner to postgres;
revoke all on function private.set_match_actual_finished_at() from public, anon, authenticated, service_role;

create trigger matches_actual_finished_at
before update on public.matches
for each row execute function private.set_match_actual_finished_at();
