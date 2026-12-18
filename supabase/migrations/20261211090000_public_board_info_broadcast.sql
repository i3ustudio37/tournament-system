-- Item 181 S2: broadcast changes to public board information.
-- Plan: docs/handoff/public-refresh-item181-s2-plan.md §2.
-- Rollback: docs/rollback/public-board-info-broadcast-down-s2.sql.

set local lock_timeout = '5s';

-- Tournament updates use the old topic to reach current viewers, including
-- on unpublish. Publishing or changing the code also notifies the new topic.
create or replace function private.notify_public_board_tournament()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    if old.is_public and old.public_slug is not null then
      perform private.public_board_send_v1('board:' || old.public_slug);
    end if;

    if new.is_public and new.public_slug is not null
       and (not old.is_public or new.public_slug is distinct from old.public_slug) then
      perform private.public_board_send_v1('board:' || new.public_slug);
    end if;
  exception when others then
    raise warning 'notify_public_board_tournament: % (SQLSTATE %)', sqlerrm, sqlstate;
  end;

  return null;
end;
$$;

alter function private.notify_public_board_tournament() owner to postgres;
revoke execute on function private.notify_public_board_tournament()
  from public, anon, authenticated, service_role;

-- Use the M18b sender and transition tables to send once per public
-- tournament affected by each statement.
drop trigger if exists announcements_notify_public_board_insert on public.announcements;
create trigger announcements_notify_public_board_insert
  after insert on public.announcements
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists announcements_notify_public_board_update on public.announcements;
create trigger announcements_notify_public_board_update
  after update on public.announcements
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists announcements_notify_public_board_delete on public.announcements;
create trigger announcements_notify_public_board_delete
  after delete on public.announcements
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists teams_notify_public_board_insert on public.teams;
create trigger teams_notify_public_board_insert
  after insert on public.teams
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists teams_notify_public_board_update on public.teams;
create trigger teams_notify_public_board_update
  after update on public.teams
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists teams_notify_public_board_delete on public.teams;
create trigger teams_notify_public_board_delete
  after delete on public.teams
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists divisions_notify_public_board_insert on public.divisions;
create trigger divisions_notify_public_board_insert
  after insert on public.divisions
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists divisions_notify_public_board_update on public.divisions;
create trigger divisions_notify_public_board_update
  after update on public.divisions
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists divisions_notify_public_board_delete on public.divisions;
create trigger divisions_notify_public_board_delete
  after delete on public.divisions
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists event_days_notify_public_board_insert on public.event_days;
create trigger event_days_notify_public_board_insert
  after insert on public.event_days
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists event_days_notify_public_board_update on public.event_days;
create trigger event_days_notify_public_board_update
  after update on public.event_days
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists event_days_notify_public_board_delete on public.event_days;
create trigger event_days_notify_public_board_delete
  after delete on public.event_days
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists courts_notify_public_board_insert on public.courts;
create trigger courts_notify_public_board_insert
  after insert on public.courts
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists courts_notify_public_board_update on public.courts;
create trigger courts_notify_public_board_update
  after update on public.courts
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists courts_notify_public_board_delete on public.courts;
create trigger courts_notify_public_board_delete
  after delete on public.courts
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists division_days_notify_public_board_insert on public.division_days;
create trigger division_days_notify_public_board_insert
  after insert on public.division_days
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists division_days_notify_public_board_update on public.division_days;
create trigger division_days_notify_public_board_update
  after update on public.division_days
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists division_days_notify_public_board_delete on public.division_days;
create trigger division_days_notify_public_board_delete
  after delete on public.division_days
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists division_courts_notify_public_board_insert on public.division_courts;
create trigger division_courts_notify_public_board_insert
  after insert on public.division_courts
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists division_courts_notify_public_board_update on public.division_courts;
create trigger division_courts_notify_public_board_update
  after update on public.division_courts
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists division_courts_notify_public_board_delete on public.division_courts;
create trigger division_courts_notify_public_board_delete
  after delete on public.division_courts
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists division_award_settings_notify_public_board_insert on public.division_award_settings;
create trigger division_award_settings_notify_public_board_insert
  after insert on public.division_award_settings
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists division_award_settings_notify_public_board_update on public.division_award_settings;
create trigger division_award_settings_notify_public_board_update
  after update on public.division_award_settings
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists division_award_settings_notify_public_board_delete on public.division_award_settings;
create trigger division_award_settings_notify_public_board_delete
  after delete on public.division_award_settings
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists tournament_rules_notify_public_board_insert on public.tournament_rules;
create trigger tournament_rules_notify_public_board_insert
  after insert on public.tournament_rules
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists tournament_rules_notify_public_board_update on public.tournament_rules;
create trigger tournament_rules_notify_public_board_update
  after update on public.tournament_rules
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists tournament_rules_notify_public_board_delete on public.tournament_rules;
create trigger tournament_rules_notify_public_board_delete
  after delete on public.tournament_rules
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_entries_notify_public_board_insert on public.stage_entries;
create trigger stage_entries_notify_public_board_insert
  after insert on public.stage_entries
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_entries_notify_public_board_update on public.stage_entries;
create trigger stage_entries_notify_public_board_update
  after update on public.stage_entries
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_entries_notify_public_board_delete on public.stage_entries;
create trigger stage_entries_notify_public_board_delete
  after delete on public.stage_entries
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_tie_resolutions_notify_public_board_insert on public.stage_tie_resolutions;
create trigger stage_tie_resolutions_notify_public_board_insert
  after insert on public.stage_tie_resolutions
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_tie_resolutions_notify_public_board_update on public.stage_tie_resolutions;
create trigger stage_tie_resolutions_notify_public_board_update
  after update on public.stage_tie_resolutions
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_tie_resolutions_notify_public_board_delete on public.stage_tie_resolutions;
create trigger stage_tie_resolutions_notify_public_board_delete
  after delete on public.stage_tie_resolutions
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_advancement_overrides_notify_public_board_insert on public.stage_advancement_overrides;
create trigger stage_advancement_overrides_notify_public_board_insert
  after insert on public.stage_advancement_overrides
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_advancement_overrides_notify_public_board_update on public.stage_advancement_overrides;
create trigger stage_advancement_overrides_notify_public_board_update
  after update on public.stage_advancement_overrides
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_advancement_overrides_notify_public_board_delete on public.stage_advancement_overrides;
create trigger stage_advancement_overrides_notify_public_board_delete
  after delete on public.stage_advancement_overrides
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_group_confirmations_notify_public_board_insert on public.stage_group_confirmations;
create trigger stage_group_confirmations_notify_public_board_insert
  after insert on public.stage_group_confirmations
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_group_confirmations_notify_public_board_update on public.stage_group_confirmations;
create trigger stage_group_confirmations_notify_public_board_update
  after update on public.stage_group_confirmations
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_group_confirmations_notify_public_board_delete on public.stage_group_confirmations;
create trigger stage_group_confirmations_notify_public_board_delete
  after delete on public.stage_group_confirmations
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_group_manual_rankings_notify_public_board_insert on public.stage_group_manual_rankings;
create trigger stage_group_manual_rankings_notify_public_board_insert
  after insert on public.stage_group_manual_rankings
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_group_manual_rankings_notify_public_board_update on public.stage_group_manual_rankings;
create trigger stage_group_manual_rankings_notify_public_board_update
  after update on public.stage_group_manual_rankings
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stage_group_manual_rankings_notify_public_board_delete on public.stage_group_manual_rankings;
create trigger stage_group_manual_rankings_notify_public_board_delete
  after delete on public.stage_group_manual_rankings
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists tournaments_notify_public_board_update on public.tournaments;
create trigger tournaments_notify_public_board_update
  after update of name, venue, units, is_public, public_slug, published_at on public.tournaments
  for each row
  when ((old.name, old.venue, old.units, old.is_public, old.public_slug, old.published_at)
        is distinct from (new.name, new.venue, new.units, new.is_public, new.public_slug, new.published_at))
  execute function private.notify_public_board_tournament();
