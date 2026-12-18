-- M38: owner-only team withdrawal; matches use the existing scoring path.
set lock_timeout = '5s';
create table public.team_withdrawals (
 tournament_id uuid not null,
 team_id uuid not null,
 withdrawn_at timestamptz not null default now(),
 withdrawn_by uuid not null,
 primary key(tournament_id,team_id),
 foreign key(tournament_id,team_id) references public.teams(tournament_id,id) on delete cascade
);
alter table public.team_withdrawals owner to postgres;
alter table public.team_withdrawals enable row level security;
create policy team_withdrawals_owner_select on public.team_withdrawals for select to authenticated
 using(private.owns_tournament(tournament_id));
revoke all on public.team_withdrawals from public,anon,authenticated,service_role;
grant select on public.team_withdrawals to authenticated;

create function public.withdraw_team_v1(p_tournament_id uuid,p_team_id uuid,p_expected_revision bigint,p_forfeit_count integer) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare revision bigint; previous_revision bigint; team public.teams%rowtype; marker text;
begin
 if p_tournament_id is null or p_team_id is null or p_expected_revision is null
 or p_expected_revision < 0 or p_expected_revision >= 9007199254740991
 or p_forfeit_count is null or p_forfeit_count < 0 or p_forfeit_count > 200 then
  return jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
 end if;
 if (select auth.uid()) is null or not exists(select 1 from public.tournaments
 where id=p_tournament_id and owner_id=(select auth.uid())) then
  return jsonb_build_object('version',1,'ok',false,'code','not_owner');
 end if;
 if private.lock_owned_tournament(p_tournament_id) is distinct from true then
  return jsonb_build_object('version',1,'ok',false,'code','not_owner');
 end if;
 marker:=current_setting('private.schedule_revision_markers',true);
 if strpos(','||coalesce(marker,'')||',',','||p_tournament_id::text||',')<>0 then
  return jsonb_build_object('version',1,'ok',false,'code','invalid_transaction_state');
 end if;
 select schedule_revision into previous_revision from public.tournaments where id=p_tournament_id;
 if previous_revision >= 9007199254740991 then
  return jsonb_build_object('version',1,'ok',false,'code','version_exhausted');
 end if;
 if not exists(select 1 from public.tournaments where id=p_tournament_id and published_at is not null) then
  return jsonb_build_object('version',1,'ok',false,'code','not_published');
 end if;
 if p_expected_revision<>previous_revision then
  return jsonb_build_object('version',1,'ok',false,'code','stale_revision');
 end if;
 select * into team from public.teams where id=p_team_id and tournament_id=p_tournament_id;
 if not found then return jsonb_build_object('version',1,'ok',false,'code','invalid_team'); end if;
 if exists(select 1 from public.team_withdrawals where tournament_id=p_tournament_id and team_id=p_team_id) then
  return jsonb_build_object('version',1,'ok',false,'code','already_withdrawn');
 end if;
 insert into public.team_withdrawals(tournament_id,team_id,withdrawn_by)
 values(p_tournament_id,p_team_id,(select auth.uid()));
 revision:=private.ensure_schedule_revision_bumped(p_tournament_id);
 if revision is distinct from previous_revision+1 then
  raise exception using errcode='40001',message='team withdrawal revision invariant failed';
 end if;
 perform private.log_operation_v1(p_tournament_id,'withdraw',team.division_id,null,null,p_team_id,null,null,
 jsonb_build_object('team_name',team.name,'count',p_forfeit_count));
 return jsonb_build_object('version',1,'ok',true,'code','ok','revision',revision);
end; $$;
alter function public.withdraw_team_v1(uuid,uuid,bigint,integer) owner to postgres;
revoke all on function public.withdraw_team_v1(uuid,uuid,bigint,integer) from public,anon,authenticated,service_role;
grant execute on function public.withdraw_team_v1(uuid,uuid,bigint,integer) to authenticated;

create function public.reinstate_team_v1(p_tournament_id uuid,p_team_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare revision bigint; previous_revision bigint; team public.teams%rowtype; marker text;
begin
 if p_tournament_id is null or p_team_id is null then
  return jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
 end if;
 if (select auth.uid()) is null or not exists(select 1 from public.tournaments
 where id=p_tournament_id and owner_id=(select auth.uid())) then
  return jsonb_build_object('version',1,'ok',false,'code','not_owner');
 end if;
 if private.lock_owned_tournament(p_tournament_id) is distinct from true then
  return jsonb_build_object('version',1,'ok',false,'code','not_owner');
 end if;
 marker:=current_setting('private.schedule_revision_markers',true);
 if strpos(','||coalesce(marker,'')||',',','||p_tournament_id::text||',')<>0 then
  return jsonb_build_object('version',1,'ok',false,'code','invalid_transaction_state');
 end if;
 select schedule_revision into previous_revision from public.tournaments where id=p_tournament_id;
 if previous_revision >= 9007199254740991 then
  return jsonb_build_object('version',1,'ok',false,'code','version_exhausted');
 end if;
 select * into team from public.teams where id=p_team_id and tournament_id=p_tournament_id;
 if not found then return jsonb_build_object('version',1,'ok',false,'code','invalid_team'); end if;
 delete from public.team_withdrawals where tournament_id=p_tournament_id and team_id=p_team_id;
 if not found then return jsonb_build_object('version',1,'ok',false,'code','not_withdrawn'); end if;
 revision:=private.ensure_schedule_revision_bumped(p_tournament_id);
 if revision is distinct from previous_revision+1 then
  raise exception using errcode='40001',message='team withdrawal revision invariant failed';
 end if;
 perform private.log_operation_v1(p_tournament_id,'reinstate',team.division_id,null,null,p_team_id,null,null,
 jsonb_build_object('team_name',team.name));
 return jsonb_build_object('version',1,'ok',true,'code','ok','revision',revision);
end; $$;
alter function public.reinstate_team_v1(uuid,uuid) owner to postgres;
revoke all on function public.reinstate_team_v1(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.reinstate_team_v1(uuid,uuid) to authenticated;
notify pgrst,'reload schema';
reset lock_timeout;
