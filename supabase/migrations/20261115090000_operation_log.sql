-- M37: owner-only operation history. Existing definitions remain unchanged.
set lock_timeout = '5s';
create table public.operation_log (
 id bigint generated always as identity primary key,
 tournament_id uuid not null references public.tournaments(id) on delete cascade,
 created_at timestamptz not null default clock_timestamp(),
 txid bigint not null default txid_current(), actor uuid,
 action text not null check(action in ('call','cancel_call','move_court','start','undo_start','score','forfeit','correct','void','court_disable','court_enable','announce','announce_delete','swiss_draw','advance','withdraw_advance','redraw','override','override_revert','withdraw','reinstate')),
 division_id uuid, stage_id uuid, match_id uuid, team_id uuid,
 match_no integer, court_no integer,
 detail jsonb not null default '{}' check(pg_column_size(detail)<=4096)
);
create index operation_log_tournament_time_idx on public.operation_log(tournament_id,created_at desc,id desc);
alter table public.operation_log enable row level security;
create policy operation_log_owner_select on public.operation_log for select to authenticated
 using(private.owns_tournament(tournament_id));
revoke all on public.operation_log from public,anon,authenticated,service_role;
grant select on public.operation_log to authenticated;

create function private.operation_log_guard_v1() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' and not exists(select 1 from public.tournaments where id=old.tournament_id) then return old; end if;
 raise exception using errcode='42501',message='operation_log is append only';
end; $$;
create trigger operation_log_guard_update before update on public.operation_log for each row execute function private.operation_log_guard_v1();
create trigger operation_log_guard_delete before delete on public.operation_log for each row execute function private.operation_log_guard_v1();
create trigger operation_log_guard_truncate before truncate on public.operation_log for each statement execute function private.operation_log_guard_v1();

create function private.log_operation_v1(
 p_tournament_id uuid,p_action text,p_division_id uuid,p_stage_id uuid,p_match_id uuid,p_team_id uuid,
 p_match_no integer,p_court_no integer,p_detail jsonb
) returns void language plpgsql security definer set search_path='' as $$
declare d jsonb;
begin
 if not exists(select 1 from public.tournaments where id=p_tournament_id and published_at is not null)
 or not private.owns_tournament(p_tournament_id) then return; end if;
 select coalesce(jsonb_object_agg(key,case when jsonb_typeof(value)='string' then to_jsonb(left(value#>>'{}',200)) else value end),'{}') into d
 from jsonb_each(p_detail) where key=any(array['score_a','score_b','old_score_a','old_score_b','from_court','to_court','round_no','match_count','team_count','kind','side','team_a_name','team_b_name','team_name','stage_name','division_name','body','reason','count']);
 if pg_column_size(d)>4096 then d:='{"truncated":true}'; end if;
 insert into public.operation_log(tournament_id,action,division_id,stage_id,match_id,team_id,match_no,court_no,detail,actor)
 values(p_tournament_id,p_action,p_division_id,p_stage_id,p_match_id,p_team_id,p_match_no,p_court_no,d,auth.uid());
end; $$;

-- One aggregate per top-level statement. Deferred readers never compare their
-- own statement timestamp (COMMIT / SET CONSTRAINTS) against this timestamp.
create function private.operation_log_collect_v1(p_kind text,p_value jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare m jsonb;
begin
 m:=nullif(current_setting('private.operation_log_advancement',true),'')::jsonb;
 if m->>'stamp' is distinct from statement_timestamp()::text then
  m:=jsonb_build_object('stamp',statement_timestamp()::text,'insert','[]'::jsonb,'delete','[]'::jsonb);
 end if;
 if p_kind in ('insert','delete') then
  m:=jsonb_set(m,array[p_kind],(m->p_kind)||jsonb_build_array(p_value));
 else m:=m||jsonb_build_object(p_kind,p_value); end if;
 perform set_config('private.operation_log_advancement',m::text,true);
end; $$;

create function private.operation_log_match_score_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare a text; mark jsonb; d jsonb; side text;
begin
 if (old.status,old.score_a,old.score_b) is not distinct from (new.status,new.score_a,new.score_b)
 or not exists(select 1 from public.tournaments where id=new.tournament_id and published_at is not null) then return new; end if;
 begin
  mark:=nullif(current_setting('private.operation_log_void',true),'')::jsonb;
  if mark->>'stamp'=statement_timestamp()::text and mark->>'match_id'=new.id::text and new.status='pending' then
   perform set_config('private.operation_log_void','',true); return new;
  end if;
  if old.status='done' then a:='correct';
  elsif new.status='done' then a:='score';
  elsif old.status='pending' and new.status='playing' then a:='start';
  elsif old.status='playing' and new.status='pending' then a:='undo_start';
  else return new; end if;
  if a in ('score','correct') then perform private.operation_log_collect_v1('score','true'); end if;
  mark:=nullif(current_setting('private.operation_log_forfeit',true),'')::jsonb;
  if a='score' and mark->>'stamp'=statement_timestamp()::text and mark->>'match_id'=new.id::text then
   side:=mark->>'side';
   if (side='a' and new.score_a=0) or (side='b' and new.score_b=0) then a:='forfeit'; end if;
   perform set_config('private.operation_log_forfeit','',true);
  end if;
  d:=jsonb_build_object('score_a',new.score_a,'score_b',new.score_b,'old_score_a',old.score_a,'old_score_b',old.score_b,'side',side,
   'team_a_name',(select name from public.teams where id=new.team_a_id),'team_b_name',(select name from public.teams where id=new.team_b_id));
  perform private.log_operation_v1(new.tournament_id,a,new.division_id,new.stage_id,new.id,null,new.match_no,new.court_no,d);
 exception when others then raise warning 'operation_log SQLSTATE %',SQLSTATE; end;
 return new;
end; $$;
create trigger zz_operation_log_matches_score after update of status,score_a,score_b on public.matches
 for each row execute function private.operation_log_match_score_v1();

create function private.operation_log_match_court_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare m jsonb;
begin
 if old.court_no is not distinct from new.court_no or not exists(select 1 from public.tournaments where id=new.tournament_id and published_at is not null) then return new; end if;
 begin
  m:=nullif(current_setting('private.operation_log_call',true),'')::jsonb;
  if m->>'stamp'=statement_timestamp()::text and (m#>>array['matches',new.id::text])::integer=new.court_no then
   perform set_config('private.operation_log_call',(m#-array['matches',new.id::text])::text,true); return new;
  end if;
  perform private.log_operation_v1(new.tournament_id,'move_court',new.division_id,new.stage_id,new.id,null,new.match_no,new.court_no,
   jsonb_build_object('from_court',old.court_no,'to_court',new.court_no));
 exception when others then raise warning 'operation_log SQLSTATE %',SQLSTATE; end;
 return new;
end; $$;
create trigger zz_operation_log_matches_court after update of court_no on public.matches
 for each row execute function private.operation_log_match_court_v1();

create function private.operation_log_call_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare r record; m public.matches%rowtype; marks jsonb;
begin
 if tg_op='DELETE' and pg_trigger_depth()<>1 then return old; end if;
 if tg_op='INSERT' then r:=new; else r:=old; end if;
 if not exists(select 1 from public.tournaments where id=r.tournament_id and published_at is not null) then return null; end if;
 begin
  select * into m from public.matches where id=r.match_id;
  if tg_op='INSERT' then
   marks:=nullif(current_setting('private.operation_log_call',true),'')::jsonb;
   if marks->>'stamp' is distinct from statement_timestamp()::text then marks:=jsonb_build_object('stamp',statement_timestamp()::text,'matches','{}'::jsonb); end if;
   perform set_config('private.operation_log_call',jsonb_set(marks,array['matches',r.match_id::text],to_jsonb(r.court_no))::text,true);
  end if;
  perform private.log_operation_v1(r.tournament_id,case when tg_op='INSERT' then 'call' else 'cancel_call' end,m.division_id,m.stage_id,m.id,null,m.match_no,r.court_no,'{}');
 exception when others then raise warning 'operation_log SQLSTATE %',SQLSTATE; end;
 return null;
end; $$;
create trigger zz_operation_log_match_calls after insert or delete on public.match_calls for each row execute function private.operation_log_call_v1();

create function private.operation_log_void_v1() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from public.tournaments where id=new.tournament_id and published_at is not null) then return new; end if;
 begin
  perform set_config('private.operation_log_void',jsonb_build_object('stamp',statement_timestamp()::text,'match_id',new.match_id)::text,true);
  perform private.log_operation_v1(new.tournament_id,'void',new.division_id,new.stage_id,new.match_id,null,new.match_no,new.court_no,
   jsonb_build_object('score_a',new.score_a,'score_b',new.score_b));
 exception when others then raise warning 'operation_log SQLSTATE %',SQLSTATE; end;
 return new;
end; $$;
create trigger zz_operation_log_match_score_voids after insert on public.match_score_voids for each row execute function private.operation_log_void_v1();

create function private.operation_log_court_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare r record;
begin
 if tg_op='DELETE' and pg_trigger_depth()<>1 then return old; end if;
 if tg_op='INSERT' then r:=new; else r:=old; end if;
 if not exists(select 1 from public.tournaments where id=r.tournament_id and published_at is not null) then return null; end if;
 begin
  perform private.log_operation_v1(r.tournament_id,case when tg_op='INSERT' then 'court_disable' else 'court_enable' end,null,null,null,null,null,r.court_no,'{}');
 exception when others then raise warning 'operation_log SQLSTATE %',SQLSTATE; end;
 return null;
end; $$;
create trigger zz_operation_log_court_disables after insert or delete on public.court_disables for each row execute function private.operation_log_court_v1();

create function private.operation_log_announcement_v1() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from public.tournaments where id=new.tournament_id and published_at is not null) then return new; end if;
 if tg_op='UPDATE' then
  if to_jsonb(old)->>'deleted_at' is not null or to_jsonb(new)->>'deleted_at' is null then return new; end if;
 end if;
 begin
  perform private.log_operation_v1(new.tournament_id,case when tg_op='INSERT' then 'announce' else 'announce_delete' end,null,null,null,null,null,null,jsonb_build_object('body',new.body));
 exception when others then raise warning 'operation_log SQLSTATE %',SQLSTATE; end;
 return new;
end; $$;
create trigger zz_operation_log_announcements after insert or update on public.announcements for each row execute function private.operation_log_announcement_v1();

create function private.operation_log_entries_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare r record;
begin
 if tg_op='INSERT' then r:=new; else r:=old; end if;
 if not exists(select 1 from public.tournaments where id=r.tournament_id and published_at is not null) then return null; end if;
 begin
  perform private.operation_log_collect_v1(lower(tg_op),to_jsonb(r.stage_id));
 exception when others then raise warning 'operation_log SQLSTATE %',SQLSTATE; end;
 return null;
end; $$;
create trigger zz_operation_log_stage_entries_collect after insert or delete on public.stage_entries for each row execute function private.operation_log_entries_v1();

create function private.operation_log_draw_v1() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from public.tournaments where id=new.tournament_id and published_at is not null) then return new; end if;
 begin
  if new.reason not in ('晉級時建立抽籤快照','晉級名單或名次變更','撤回晉級','比分更正更新晉級隊伍','賽制頁抽籤','賽制頁重新抽籤','賽制頁手動調整分組','賽制頁清除抽籤','賽制頁刪除階段清除抽籤','首次抽籤','名單或分組設定變更') then
   perform private.operation_log_collect_v1('reason',to_jsonb(new.reason));
  end if;
 exception when others then raise warning 'operation_log SQLSTATE %',SQLSTATE; end;
 return new;
end; $$;
create trigger zz_operation_log_stage_draw_audits after insert on public.stage_draw_audits for each row execute function private.operation_log_draw_v1();

create function private.operation_log_advancement_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare m jsonb; s public.stages%rowtype; a text; ids jsonb;
begin
 begin
  m:=nullif(current_setting('private.operation_log_advancement',true),'')::jsonb;
  perform set_config('private.operation_log_advancement','',true);
  if m is null or m->'score'='true'::jsonb then return null; end if;
  if jsonb_array_length(m->'insert')>0 then
   ids:=m->'insert'; a:=case when m ? 'reason' then 'redraw' else 'advance' end;
  else ids:=m->'delete'; a:='withdraw_advance'; end if;
  select * into s from public.stages where id in (select value::uuid from jsonb_array_elements_text(ids)) order by stage_order,id limit 1;
  if s.id is null then return null; end if;
  perform private.log_operation_v1(s.tournament_id,a,s.division_id,s.id,null,null,null,null,jsonb_build_object(
   'stage_name',s.name,'division_name',(select name from public.divisions where id=s.division_id),
   'team_count',(select count(*) from public.stage_entries where stage_id=s.id),'reason',m->>'reason'));
 exception when others then
  perform set_config('private.operation_log_advancement','',true);
  raise warning 'operation_log SQLSTATE %',SQLSTATE;
 end;
 return null;
end; $$;
create constraint trigger zz_operation_log_stage_entries_flush after insert or delete on public.stage_entries deferrable initially deferred for each row execute function private.operation_log_advancement_v1();

create function private.operation_log_swiss_collect_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare m jsonb;
begin
 if new.round_no<2 or new.match_key !~ '^swiss:r[0-9]+:m[0-9]+$'
 or new.team_a_id is null or new.team_b_id is null
 or not exists(select 1 from public.tournaments where id=new.tournament_id and published_at is not null)
 or not exists(select 1 from public.stages where id=new.stage_id and format='swiss') then return new; end if;
 begin
  m:=nullif(current_setting('private.operation_log_swiss',true),'')::jsonb;
  if m->>'stamp' is distinct from statement_timestamp()::text then m:=jsonb_build_object('stamp',statement_timestamp()::text,'rounds','{}'::jsonb); end if;
  m:=jsonb_set(m,array['rounds',new.stage_id::text||':'||new.round_no],jsonb_build_object('stage_id',new.stage_id,'round_no',new.round_no));
  perform set_config('private.operation_log_swiss',m::text,true);
 exception when others then raise warning 'operation_log SQLSTATE %',SQLSTATE; end;
 return new;
end; $$;
create trigger zz_operation_log_matches_swiss_insert after insert on public.matches for each row execute function private.operation_log_swiss_collect_v1();
create trigger zz_operation_log_matches_swiss_update after update of team_a_id,team_b_id on public.matches
 for each row when(old.team_a_id is null and old.team_b_id is null and new.team_a_id is not null and new.team_b_id is not null) execute function private.operation_log_swiss_collect_v1();

create function private.operation_log_swiss_flush_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare m jsonb; r jsonb; s public.stages%rowtype; n integer;
begin
 begin
  m:=nullif(current_setting('private.operation_log_swiss',true),'')::jsonb;
  perform set_config('private.operation_log_swiss','',true);
  for r in select value from jsonb_each(m->'rounds') loop
   select * into s from public.stages where id=(r->>'stage_id')::uuid;
   select count(*) into n from public.matches where stage_id=s.id and round_no=(r->>'round_no')::integer and team_a_id is not null and team_b_id is not null;
   perform private.log_operation_v1(s.tournament_id,'swiss_draw',s.division_id,s.id,null,null,null,null,jsonb_build_object(
    'stage_name',s.name,'division_name',(select name from public.divisions where id=s.division_id),'round_no',r->'round_no','match_count',n));
  end loop;
 exception when others then
  perform set_config('private.operation_log_swiss','',true);
  raise warning 'operation_log SQLSTATE %',SQLSTATE;
 end;
 return null;
end; $$;
create constraint trigger zz_operation_log_matches_swiss_flush_insert after insert on public.matches deferrable initially deferred for each row
 when(new.round_no>=2 and new.match_key ~ '^swiss:r[0-9]+:m[0-9]+$' and new.team_a_id is not null and new.team_b_id is not null) execute function private.operation_log_swiss_flush_v1();
create constraint trigger zz_operation_log_matches_swiss_flush_update after update on public.matches deferrable initially deferred for each row
 when(new.round_no>=2 and new.match_key ~ '^swiss:r[0-9]+:m[0-9]+$' and old.team_a_id is null and old.team_b_id is null and new.team_a_id is not null and new.team_b_id is not null) execute function private.operation_log_swiss_flush_v1();

create function private.operation_log_override_v1() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from public.tournaments where id=new.tournament_id and published_at is not null) then return new; end if;
 begin
  perform private.log_operation_v1(new.tournament_id,case when new.action='record' then 'override' else 'override_revert' end,(select division_id from public.stages where id=new.stage_id),new.stage_id,null,new.team_id,null,null,
   jsonb_build_object('kind',new.kind,'team_name',(select name from public.teams where id=new.team_id)));
 exception when others then raise warning 'operation_log SQLSTATE %',SQLSTATE; end;
 return new;
end; $$;
create trigger zz_operation_log_stage_advancement_override_audits after insert on public.stage_advancement_override_audits for each row execute function private.operation_log_override_v1();

create function public.forfeit_match_v1(p_tournament_id uuid,p_payload jsonb,p_side text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 if p_side is null or p_side not in ('a','b') or p_payload#>>'{target,next,status}' is distinct from 'done'
 or p_payload#>array['target','next','score_'||p_side] is distinct from '0'::jsonb then
  return jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
 end if;
 perform set_config('private.operation_log_forfeit',jsonb_build_object('stamp',statement_timestamp()::text,'match_id',p_payload#>>'{target,expected,id}','side',p_side)::text,true);
 return public.correct_match_score_v2(p_tournament_id,p_payload);
end; $$;
alter function private.operation_log_guard_v1() owner to postgres;
revoke all on function private.operation_log_guard_v1() from public,anon,authenticated,service_role;
alter function private.log_operation_v1(uuid,text,uuid,uuid,uuid,uuid,integer,integer,jsonb) owner to postgres;
revoke all on function private.log_operation_v1(uuid,text,uuid,uuid,uuid,uuid,integer,integer,jsonb) from public,anon,authenticated,service_role;
alter function private.operation_log_collect_v1(text,jsonb) owner to postgres;
revoke all on function private.operation_log_collect_v1(text,jsonb) from public,anon,authenticated,service_role;
alter function private.operation_log_match_score_v1() owner to postgres;
revoke all on function private.operation_log_match_score_v1() from public,anon,authenticated,service_role;
alter function private.operation_log_match_court_v1() owner to postgres;
revoke all on function private.operation_log_match_court_v1() from public,anon,authenticated,service_role;
alter function private.operation_log_call_v1() owner to postgres;
revoke all on function private.operation_log_call_v1() from public,anon,authenticated,service_role;
alter function private.operation_log_void_v1() owner to postgres;
revoke all on function private.operation_log_void_v1() from public,anon,authenticated,service_role;
alter function private.operation_log_court_v1() owner to postgres;
revoke all on function private.operation_log_court_v1() from public,anon,authenticated,service_role;
alter function private.operation_log_announcement_v1() owner to postgres;
revoke all on function private.operation_log_announcement_v1() from public,anon,authenticated,service_role;
alter function private.operation_log_entries_v1() owner to postgres;
revoke all on function private.operation_log_entries_v1() from public,anon,authenticated,service_role;
alter function private.operation_log_draw_v1() owner to postgres;
revoke all on function private.operation_log_draw_v1() from public,anon,authenticated,service_role;
alter function private.operation_log_advancement_v1() owner to postgres;
revoke all on function private.operation_log_advancement_v1() from public,anon,authenticated,service_role;
alter function private.operation_log_swiss_collect_v1() owner to postgres;
revoke all on function private.operation_log_swiss_collect_v1() from public,anon,authenticated,service_role;
alter function private.operation_log_swiss_flush_v1() owner to postgres;
revoke all on function private.operation_log_swiss_flush_v1() from public,anon,authenticated,service_role;
alter function private.operation_log_override_v1() owner to postgres;
revoke all on function private.operation_log_override_v1() from public,anon,authenticated,service_role;
alter function public.forfeit_match_v1(uuid,jsonb,text) owner to postgres;
revoke all on function public.forfeit_match_v1(uuid,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.forfeit_match_v1(uuid,jsonb,text) to authenticated;
notify pgrst,'reload schema';
reset lock_timeout;
