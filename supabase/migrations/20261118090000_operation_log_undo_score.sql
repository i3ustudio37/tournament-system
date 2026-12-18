-- M40: distinguish reopening a score without changing trigger names or ACL.
set lock_timeout = '5s';
alter table public.operation_log drop constraint operation_log_action_check;
alter table public.operation_log add constraint operation_log_action_check check(action in ('call','cancel_call','move_court','start','undo_start','score','forfeit','correct','void','court_disable','court_enable','announce','announce_delete','swiss_draw','advance','withdraw_advance','redraw','override','override_revert','withdraw','reinstate','undo_score'));
create or replace function private.operation_log_match_score_v1() returns trigger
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
  if old.status='done' and new.status='playing' then a:='undo_score';
  elsif old.status='done' then a:='correct';
  elsif new.status='done' then a:='score';
  elsif old.status='pending' and new.status='playing' then a:='start';
  elsif old.status='playing' and new.status='pending' then a:='undo_start';
  else return new; end if;
  if a in ('score','correct','undo_score') then perform private.operation_log_collect_v1('score','true'); end if;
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
notify pgrst,'reload schema';
reset lock_timeout;
