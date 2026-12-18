-- ===========================================================================
-- Divisions (組別) — a layer between a tournament and everything that plays
--
-- What changes
-- ------------
-- Until now a tournament was a single competition held on a single day: one
-- roster, one set of stages, one schedule. A real event is not that. It runs
-- over several days, and inside it several *divisions* run side by side —
-- 男子雙人, 女子三人, 青少年 — each with its own roster, its own stages and its
-- own bracket, sharing only the venue and the courts.
--
-- So this migration inserts `divisions` between `tournaments` and the three
-- tables that describe play (`teams`, `stages`, `matches`, and `stage_entries`
-- which joins the first two), and adds the two event-level resources a division
-- draws on: `event_days` and `courts`.
--
--     tournaments ─┬─ divisions ─┬─ teams ─┐
--                  │             ├─ stages ─┼─ stage_entries
--                  │             └─ matches ┘
--                  ├─ event_days ─── division_days   (which days, what hours)
--                  └─ courts     ─── division_courts (which courts)
--
-- The five rules this schema is built to enforce, and where each one lands:
--
--   1. One tournament = one event, spanning several days, holding many
--      divisions.                                   → `divisions`, `event_days`
--   2. Courts are an event-level shared pool; each division picks the ones it
--      uses.                                        → `courts`, `division_courts`
--   3. A division may override the start and end time *per day*.
--                                                   → `division_days`
--   4. Teams never cross divisions: own roster, own seeds, own team numbers.
--                                                   → the uniqueness moves below
--   5. Divisions are fully independent — there is no such thing as a
--      cross-division stage. This is the one that is easy to state and easy to
--      violate later, so it is made a *database fact* rather than a convention:
--      see "Two hops, not three columns".
--
-- What deliberately does NOT change
-- ---------------------------------
-- `tournaments.event_date` survives this migration even though `event_days` now
-- holds the same information properly. A Supabase migration and a Vercel deploy
-- are not one atomic step: for the minutes between them the previous build is
-- still serving traffic and still selecting that column, and a column that
-- vanishes under running code is an outage. It is dropped in `0004`, after the
-- deploy that stops reading it. Same reasoning for `matches.court_no`, which
-- stays an `integer`: `courts` is the authority for *which* court numbers exist
-- in an event, not a foreign-key target for every scheduled match.
--
-- `matches unique (stage_id, match_key)` and `stage_entries unique (stage_id,
-- team_id)` are untouched. `stage_id` is division-scoped the moment `stages` is,
-- so both are already as narrow as they need to be — and leaving them alone is
-- what keeps `upsert(..., { onConflict: 'stage_id,match_key' })` matching the
-- same rows it always did, which is what preserves scores across a regeneration.
--
-- Every table added here carries a denormalised `tournament_id`, for the reason
-- `0001_init.sql` gives: `private.owns_tournament(tournament_id)` then applies
-- verbatim, one primary-key lookup, no join chain. Composite foreign keys keep
-- that column honest.
--
-- Re-running this file
-- --------------------
-- Not re-runnable, and deliberately not guarded — same position as
-- `0001_init.sql`. `if not exists` on a `create table` whose shape has since
-- diverged leaves a database that does not match the schema it claims to have,
-- which is worse than a loud failure. To re-apply, reset the database.
-- ===========================================================================


-- ---------------------------------------------------------------------------
-- Backfill helpers
--
-- Two functions used only by the backfill in this file and dropped at the
-- bottom of it. They live in `private` so that, for the seconds they exist,
-- PostgREST cannot publish them as RPC endpoints; nothing grants EXECUTE on
-- them, so nothing but this migration's own role can call them.
--
-- They exist because the backfill has to reproduce a rule that currently lives
-- in TypeScript — `readScheduleSettings` and `scheduleSettingsOf` in
-- `src/lib/stages/config.ts` / `src/lib/stages/repository.ts` — and reproducing
-- it inline would bury the two INSERTs it serves under its own parsing.
--
-- Both pin `search_path` (with `pg_temp` last, so it is searched last rather
-- than first) and both schema-qualify every reference, the same way
-- `0001_init.sql`'s helpers do. Neither is SECURITY DEFINER, so the argument is
-- weaker here — they run as whichever role applies the migration, which on
-- Supabase is a superuser. That is exactly why it is worth the two lines: a
-- superuser is the worst role to resolve an unqualified name for.
-- ---------------------------------------------------------------------------

-- `positiveInt` / `nonNegativeInt` from `src/lib/stages/config.ts`, in SQL:
-- a JSON *number* that is integral. NULL for anything else, which makes every
-- comparison against it NULL, which drops the row — the same outcome as the
-- TypeScript returning `null` and the caller bailing out.
--
-- The TypeScript ceiling is `Number.isSafeInteger` (2^53-1); this one is int4,
-- because every value it feeds ends up in an `integer` column and a number that
-- cannot fit one is not a value this migration can carry forward anyway.
create function private.migration_0003_int(value jsonb)
returns integer
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when value is null or jsonb_typeof(value) <> 'number' then null
    when value::numeric <> trunc(value::numeric) then null
    when abs(value::numeric) > 2147483647 then null
    else value::numeric::integer
  end;
$$;

-- `scheduleSettingsOf(listStages(t))`: the scheduling settings as last
-- submitted, taken from the *lowest-ordered stage that carries a readable
-- copy*. Every stage of a tournament is written the same blob on every save,
-- and reads walk stages in order and take the first non-null — so deleting a
-- stage cannot take the settings with it.
--
-- "Readable" is not "present". `readScheduleSettings` returns null unless
-- `courtCount` is a positive integer *and* `dayStartMinute` is an integer in
-- 0..1439, and a stage whose blob fails that is skipped in favour of the next
-- one. Filtering here rather than just taking `stage_order = 1` is what makes
-- this the same rule and not merely a similar one.
create function private.migration_0003_schedule(t uuid)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  select s.config -> 'schedule'
  from public.stages s
  where s.tournament_id = t
    and jsonb_typeof(s.config -> 'schedule') = 'object'
    and private.migration_0003_int(s.config -> 'schedule' -> 'courtCount') > 0
    and private.migration_0003_int(s.config -> 'schedule' -> 'dayStartMinute') between 0 and 1439
  order by s.stage_order
  limit 1;
$$;


-- ===========================================================================
-- Step 1 — the five new tables
--
-- Created without their foreign keys into `teams` and `stages`; those targets
-- (`unique (id, division_id)`) cannot exist until `division_id` does, which is
-- step 6. Nothing here references a column this file has not created yet.
--
-- Text bounds follow the note at the top of `0001_init.sql`: every free-text
-- column carries a `length(...) <= N` ceiling, because all of it is anonymously
-- fetchable once a tournament is published and `text` is otherwise unbounded.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- divisions
-- ---------------------------------------------------------------------------

create table public.divisions (
  id             uuid primary key default gen_random_uuid(),
  tournament_id  uuid not null references public.tournaments (id) on delete cascade,
  name           text not null check (length(btrim(name)) > 0 and length(name) <= 80),
  -- Display and running order, 1-based. Same shape as `stages.stage_order`, and
  -- reordered the same way: `unique (tournament_id, division_order)` makes a
  -- direct swap impossible, so a reorder parks one row out of the way first.
  division_order integer not null check (division_order > 0),
  created_at     timestamptz not null default now(),

  -- Both scoped to the event, not global. Two tournaments may each run a
  -- 男子雙人; one tournament may not run two.
  unique (tournament_id, name),
  unique (tournament_id, division_order),

  -- Target of the `(division_id, tournament_id)` composite foreign keys added
  -- to `teams`, `stages`, `stage_entries`, `matches`, `division_courts` and
  -- `division_days`. This is the key that makes those children's denormalised
  -- `tournament_id` unable to drift away from their division's.
  unique (id, tournament_id)
);

-- No `divisions_tournament_idx`. `unique (tournament_id, name)` already leads
-- with `tournament_id`, so it serves both the app's `where tournament_id = $1`
-- and the referencing side of the FK to `tournaments` — a second index on the
-- same leading column would be write cost for nothing. The same reasoning
-- applies to `courts` and `event_days` below.

-- ---------------------------------------------------------------------------
-- event_days — when the event runs
--
-- One row per day of the event. The venue's hours, not a division's: a division
-- narrows them per day in `division_days`.
-- ---------------------------------------------------------------------------

create table public.event_days (
  id            uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  day_date      date not null,
  day_order     integer not null check (day_order > 0),

  -- Wall clock as minutes from midnight, matching `ScheduleSettings` in
  -- `src/lib/stages/types.ts`. 09:00 = 540.
  start_minute  integer not null check (start_minute >= 0 and start_minute <= 1439),
  -- 1440 is midnight at the *end* of the day, so the range is half-open and a
  -- day that runs to the last minute is expressible. `> start_minute` rules out
  -- the zero-length and inverted day rather than leaving the scheduler to
  -- discover it.
  end_minute    integer not null,
  check (end_minute > start_minute and end_minute <= 1440),

  -- `[{ startMinute, durationMinutes, label }, ...]` — the lunch break and
  -- anything like it. On `event_days` and not on a division on purpose: the
  -- venue closing the piste for an hour is a fact about the venue, and a
  -- division that could opt out of it would schedule matches onto courts that
  -- are not there.
  --
  -- CONVENTION CHANGE: `startMinute` here is ABSOLUTE minutes from midnight.
  -- The old blob inside `stages.config` stored it relative to the day's start
  -- (`scheduler.ts` adds `dayStartMinute` back on), which only worked while
  -- there was exactly one day with exactly one start time. The backfill below
  -- rebases every existing break; the application side of the change is a
  -- separate step.
  --
  -- Left as unconstrained `jsonb` beyond "it is an array", exactly as
  -- `stages.config` is: the fields differ per break type, the app validates the
  -- shape, and pinning them in columns would mean a migration per option.
  breaks        jsonb not null default '[]'::jsonb
                  check (jsonb_typeof(breaks) = 'array'),

  -- A day is a date. Listing the same one twice is a data-entry mistake that
  -- would silently double every division's capacity.
  unique (tournament_id, day_date),
  unique (tournament_id, day_order),
  -- Target of `division_days (event_day_id, tournament_id)`.
  unique (id, tournament_id)
);

-- ---------------------------------------------------------------------------
-- courts — the shared pool
--
-- Rows, not a `tournaments.court_count` integer. Two reasons, and the first is
-- the binding one: `division_courts` has to reference *a court*, and an integer
-- is not a foreign-key target, so "division A uses courts 1-4" would be an
-- unvalidated number list. The second is that a court has an identity beyond
-- its number — 中央球場, 4 號場 — which a count cannot hold.
--
-- `matches.court_no` stays an `integer` and gains no foreign key. It is the
-- printed programme's court number, written by the scheduler for thousands of
-- rows; `courts` is the authority for which numbers exist, and that authority is
-- applied where courts are *allocated* (`division_courts`), not re-checked on
-- every match row.
-- ---------------------------------------------------------------------------

create table public.courts (
  id            uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  court_no      integer not null check (court_no > 0),
  -- Optional label. The number is what the programme prints; this is for a
  -- venue where the courts have names the players use.
  name          text check (name is null or length(name) <= 40),

  unique (tournament_id, court_no),
  -- Target of `division_courts (court_id, tournament_id)`.
  unique (id, tournament_id),
  -- Target of `division_courts (court_id, court_no)`. `id` is already the
  -- primary key, so this constraint adds no restriction whatsoever — it exists
  -- purely so that a foreign key can pin the denormalised `court_no` on
  -- `division_courts` to the number this court actually has, and so that
  -- renumbering a court propagates instead of silently disagreeing.
  unique (id, court_no)
);

-- ---------------------------------------------------------------------------
-- division_courts — which courts a division may use
-- ---------------------------------------------------------------------------

create table public.division_courts (
  tournament_id uuid not null,
  division_id   uuid not null,
  court_id      uuid not null,
  -- Denormalised from `courts`. The scheduler needs the *numbers* a division may
  -- place matches on, and it needs them alongside the division's days; carrying
  -- the number here makes that one scan of this table instead of a join back to
  -- `courts` on every generate.
  court_no      integer not null check (court_no > 0),

  -- A court is either allocated to a division or it is not; there is no second
  -- row to add. `(division_id, court_id)` rather than a surrogate id because
  -- that *is* the identity of the fact being recorded.
  primary key (division_id, court_id),

  -- Same discipline as `0001_init.sql`: the allocation, its division and its
  -- court must all belong to the same tournament, which is what lets the RLS
  -- policy trust `tournament_id`.
  foreign key (division_id, tournament_id)
    references public.divisions (id, tournament_id) on delete cascade,
  foreign key (court_id, tournament_id)
    references public.courts (id, tournament_id) on delete cascade,

  -- And the same discipline applied to the denormalised `court_no`. Without
  -- this, `court_no` is a copy nothing checks, and the first UPDATE that
  -- renumbers a court leaves this table pointing at a number that court no
  -- longer has — the scheduler would then place matches on a court that does
  -- not exist. `on update cascade` is the point: renumbering propagates here
  -- rather than being rejected or, worse, ignored.
  foreign key (court_id, court_no)
    references public.courts (id, court_no) on update cascade on delete cascade
);

-- Referencing side of both foreign keys into `courts`. The primary key already
-- leads with `division_id` and so covers the FK into `divisions`; nothing leads
-- with `court_id`, so deleting or renumbering a court would scan this table end
-- to end. Same reasoning as `0001_init.sql`'s `stage_entries_team_idx`.
create index division_courts_court_idx on public.division_courts (court_id, tournament_id);

-- The app reads a division's courts, but the *event* schedule page reads every
-- allocation in the tournament at once to lay out its court columns.
create index division_courts_tournament_idx on public.division_courts (tournament_id, court_no);

-- ---------------------------------------------------------------------------
-- division_days — which days a division runs on, and its hours that day
-- ---------------------------------------------------------------------------

create table public.division_days (
  tournament_id uuid not null,
  division_id   uuid not null,
  event_day_id  uuid not null,

  -- NULL means "inherit the day's own times". Not a copy of the day's values,
  -- because a copy cannot be told apart from a deliberate override that happens
  -- to match, and correcting the venue's opening time would then leave every
  -- division holding the old one.
  start_minute  integer check (start_minute is null or (start_minute >= 0 and start_minute <= 1439)),
  end_minute    integer check (end_minute is null or (end_minute > 0 and end_minute <= 1440)),
  -- Only checkable when both are overridden. One override plus one inherited
  -- value spans two tables, so the app is what refuses "starts at 18:00 on a day
  -- that ends at 17:00"; this constraint catches the half of it that is local.
  check (start_minute is null or end_minute is null or end_minute > start_minute),

  primary key (division_id, event_day_id),

  foreign key (division_id, tournament_id)
    references public.divisions (id, tournament_id) on delete cascade,
  foreign key (event_day_id, tournament_id)
    references public.event_days (id, tournament_id) on delete cascade
);

-- Referencing side of the FK into `event_days`; the primary key covers the one
-- into `divisions`.
create index division_days_event_day_idx on public.division_days (event_day_id, tournament_id);


-- ===========================================================================
-- Step 2 — one division per existing tournament
--
-- Everything that exists today was entered as a single competition, so it
-- becomes a single division. Named rather than left blank so the UI has
-- something to show in its switcher on day one.
-- ===========================================================================

insert into public.divisions (tournament_id, name, division_order)
select t.id, '預設組別', 1
from public.tournaments t;


-- ===========================================================================
-- Step 3 — one event day per tournament that has a date
--
-- A tournament with `event_date is null` gets no day at all. That is not a gap:
-- without a date the current app cannot generate a schedule either, so there is
-- no day to reconstruct and inventing one would put a fabricated date on a
-- public scoreboard.
--
-- `end_minute` backfills to 1440 — midnight — unconditionally, and that is a
-- deliberate choice rather than a placeholder. Today's scheduler has no concept
-- of a day ending: it starts at `dayStartMinute` and runs until the matches run
-- out. Backfilling anything narrower would retroactively declare an existing
-- tournament's evening matches out of bounds, which is a schema change silently
-- invalidating data that was legal when it was written.
-- ===========================================================================

with source as (
  select
    t.id                                    as tournament_id,
    t.event_date                            as day_date,
    private.migration_0003_schedule(t.id)   as schedule
  from public.tournaments t
  where t.event_date is not null
),
resolved as (
  select
    tournament_id,
    day_date,
    schedule,
    -- `DEFAULT_SCHEDULE_SETTINGS.dayStartMinute` is 9 * 60. Reached by a
    -- tournament with no stages yet, or none carrying a readable blob.
    coalesce(private.migration_0003_int(schedule -> 'dayStartMinute'), 540) as start_minute
  from source
)
insert into public.event_days (tournament_id, day_date, day_order, start_minute, end_minute, breaks)
select
  r.tournament_id,
  r.day_date,
  1,
  r.start_minute,
  1440,
  coalesce(
    (
      -- Every break the old blob holds, rebased from "minutes after the day
      -- starts" to "minutes after midnight" — see the CONVENTION CHANGE note on
      -- `event_days.breaks`. `scheduler.ts` computes `dayStartMinute +
      -- b.startMinute` at read time today; adding it once here is the same
      -- arithmetic done permanently.
      select jsonb_agg(
               jsonb_build_object(
                 'startMinute',
                   r.start_minute + private.migration_0003_int(b.value -> 'startMinute'),
                 'durationMinutes',
                   private.migration_0003_int(b.value -> 'durationMinutes'),
                 -- `readScheduleSettings` substitutes '休息' for a missing or
                 -- non-string label rather than dropping the break.
                 'label',
                   case when jsonb_typeof(b.value -> 'label') = 'string'
                        then b.value ->> 'label'
                        else '休息'
                   end
               )
               order by b.ord
             )
      from jsonb_array_elements(
             case when jsonb_typeof(r.schedule -> 'breaks') = 'array'
                  then r.schedule -> 'breaks'
                  else '[]'::jsonb
             end
           ) with ordinality as b(value, ord)
      -- The same three filters `readScheduleSettings` applies, in the same
      -- order: an entry that is not an object, or whose start or duration is
      -- unreadable, is dropped rather than defaulted.
      where jsonb_typeof(b.value) = 'object'
        and private.migration_0003_int(b.value -> 'startMinute') >= 0
        and private.migration_0003_int(b.value -> 'durationMinutes') > 0
    ),
    '[]'::jsonb
  )
from resolved r;


-- ===========================================================================
-- Step 4 — the court pool
--
-- `courtCount` from the same blob, defaulting to `DEFAULT_SCHEDULE_SETTINGS`'
-- 3. Every tournament gets courts, including one with no `event_date`: courts
-- are a property of the venue, not of a day, and a tournament that has not been
-- dated yet still has a pool to allocate from.
--
-- `least(..., 64)` is `LIMITS.courts.max` in `src/lib/stages/config.ts` — the
-- ceiling the form has always enforced. It is repeated here because
-- `readScheduleSettings` does not re-check it, so a hand-edited `config` blob
-- carrying `"courtCount": 5000000` would turn this one statement into five
-- million rows. A migration is not the place to discover that.
-- ===========================================================================

insert into public.courts (tournament_id, court_no)
select t.id, n
from public.tournaments t
cross join lateral generate_series(
  1,
  least(coalesce(private.migration_0003_int(private.migration_0003_schedule(t.id) -> 'courtCount'), 3), 64)
) as n;


-- ===========================================================================
-- Step 5 — the default division gets everything
--
-- Every day and every court, with no time overrides: the migrated tournament
-- must behave exactly as it did before, and "the whole event, whole days" is
-- what it did. There is exactly one division per tournament at this point, so
-- neither join can multiply rows.
-- ===========================================================================

insert into public.division_days (tournament_id, division_id, event_day_id)
select d.tournament_id, d.id, ed.id
from public.divisions d
join public.event_days ed on ed.tournament_id = d.tournament_id;

insert into public.division_courts (tournament_id, division_id, court_id, court_no)
select d.tournament_id, d.id, c.id, c.court_no
from public.divisions d
join public.courts c on c.tournament_id = d.tournament_id;


-- ===========================================================================
-- Step 6 — thread `division_id` through the four play tables
--
-- Added nullable, backfilled, then set NOT NULL. `add column ... not null`
-- without a default would fail on any non-empty table, and a default would
-- leave the column defaulted for every future insert, which is precisely the
-- mistake this layer exists to prevent: a team must be *put* in a division.
--
-- There is one division per tournament right now, so the backfill is a single
-- join on `tournament_id` and cannot be ambiguous.
-- ===========================================================================

alter table public.teams         add column division_id uuid;
alter table public.stages        add column division_id uuid;
alter table public.stage_entries add column division_id uuid;
alter table public.matches       add column division_id uuid;

update public.teams t
   set division_id = d.id
  from public.divisions d
 where d.tournament_id = t.tournament_id;

update public.stages s
   set division_id = d.id
  from public.divisions d
 where d.tournament_id = s.tournament_id;

update public.stage_entries e
   set division_id = d.id
  from public.divisions d
 where d.tournament_id = e.tournament_id;

update public.matches m
   set division_id = d.id
  from public.divisions d
 where d.tournament_id = m.tournament_id;

alter table public.teams         alter column division_id set not null;
alter table public.stages        alter column division_id set not null;
alter table public.stage_entries alter column division_id set not null;
alter table public.matches       alter column division_id set not null;


-- ===========================================================================
-- Step 7 — the new composite-key targets
--
-- Two hops, not three columns
-- ---------------------------
-- Requirement 5 is that a team, its stage and its match are all in the same
-- division — a database fact, not a convention the application maintains. The
-- obvious way to get it is to widen every composite key from `(x_id,
-- tournament_id)` to `(x_id, tournament_id, division_id)`. That works and it is
-- the wrong shape: it puts a redundant column in every key, and it lets the
-- three columns of one key disagree in ways no single constraint rejects.
--
-- What this file does instead is two hops:
--
--   1. every child carries `(division_id, tournament_id) → divisions
--      (id, tournament_id)`, so its tournament is its division's tournament;
--   2. the keys that used to run through the tournament —
--      `(stage_id, tournament_id)`, `(team_id, tournament_id)` — now run
--      through the division: `(stage_id, division_id)`, `(team_id, division_id)`.
--
-- Since `divisions.id` is a primary key, hop 1 means `division_id` determines
-- `tournament_id` exactly. So a match, its stage and its teams share a division
-- by hop 2, and therefore share a tournament by hop 1 — the old guarantee is
-- not weakened, it is derived. Nothing above the database has to agree to it.
-- ===========================================================================

-- Targets of `(stage_id, division_id)` and `(team_id, division_id)` below.
-- `id` is already the primary key of each, so neither of these constrains
-- anything on its own; they exist to be pointed at.
alter table public.teams  add unique (id, division_id);
alter table public.stages add unique (id, division_id);


-- ===========================================================================
-- Step 8 — the new child foreign keys
--
-- Added before the superseded ones are dropped, so the tables are never
-- momentarily unprotected.
-- ===========================================================================

-- Hop 1: this row's tournament is its division's tournament. `on delete
-- cascade` is what makes deleting a division take its whole competition with
-- it — roster, stages, entries and matches.
alter table public.teams
  add foreign key (division_id, tournament_id)
    references public.divisions (id, tournament_id) on delete cascade;

alter table public.stages
  add foreign key (division_id, tournament_id)
    references public.divisions (id, tournament_id) on delete cascade;

alter table public.stage_entries
  add foreign key (division_id, tournament_id)
    references public.divisions (id, tournament_id) on delete cascade;

alter table public.matches
  add foreign key (division_id, tournament_id)
    references public.divisions (id, tournament_id) on delete cascade;

-- Hop 2, on `stage_entries`: the entry, its stage and its team are all in one
-- division. Replaces the pair that ran through `tournament_id`.
alter table public.stage_entries
  add foreign key (stage_id, division_id)
    references public.stages (id, division_id) on delete cascade,
  add foreign key (team_id, division_id)
    references public.teams (id, division_id) on delete cascade;

-- Hop 2, on `matches`.
--
-- THE `(team_x_id)` COLUMN LIST ON SET NULL IS STILL NOT OPTIONAL, and it is
-- more load-bearing here than it was in `0001_init.sql`, not less. The reasoning
-- transfers exactly, with `division_id` in the place `tournament_id` held:
--
--   A bare `on delete set null` nulls *every* referencing column of the
--   constraint — here `team_a_id` AND `division_id`, which is NOT NULL. Deleting
--   a team that appears in any match would then abort. Deleting a division
--   cascades into `teams`, so deleting a division would abort. Deleting a
--   tournament cascades into `divisions`, so that would abort too — and so would
--   deleting the owning `auth.users` row. Account erasure would fail.
--
--   With the column list only the team slot is nulled, and since these are MATCH
--   SIMPLE constraints, `(NULL, division_id)` satisfies them.
--
--   (Column lists on referential actions require PostgreSQL 15 or later, and are
--   permitted on ON DELETE only.)
--
-- The extra reach is why it matters more: in 0001 the chain was
-- tournament → teams. It is now tournament → divisions → teams, so the same
-- omission would break deletion at three levels instead of two.
alter table public.matches
  add foreign key (stage_id, division_id)
    references public.stages (id, division_id) on delete cascade,
  add foreign key (team_a_id, division_id)
    references public.teams (id, division_id) on delete set null (team_a_id),
  add foreign key (team_b_id, division_id)
    references public.teams (id, division_id) on delete set null (team_b_id);


-- ===========================================================================
-- Step 9 — drop what these supersede, and move the uniqueness
--
-- Order within each pair is drop-then-add, and that is safe in the one
-- direction it needs to be: the division-scoped keys are *weaker* than the
-- tournament-scoped ones they replace — they permit exactly what the old ones
-- forbade — so adding one can never fail against existing rows, and dropping
-- first cannot lose an invariant the new one was going to keep.
--
-- No `if exists`: a constraint that is not there means this database is not the
-- one this file was written against, and that should stop the migration rather
-- than be skipped.
-- ===========================================================================

-- Superseded by the `(x_id, division_id)` pairs added in step 8. Names are
-- PostgreSQL's own, from the inline declarations in `0001_init.sql`.
alter table public.stage_entries drop constraint stage_entries_stage_id_tournament_id_fkey;
alter table public.stage_entries drop constraint stage_entries_team_id_tournament_id_fkey;

alter table public.matches drop constraint matches_stage_id_tournament_id_fkey;
alter table public.matches drop constraint matches_team_a_id_tournament_id_fkey;
alter table public.matches drop constraint matches_team_b_id_tournament_id_fkey;

-- Requirement 4: teams never cross divisions, so every rule about a team is a
-- rule inside one division. Two divisions of the same event routinely enter a
-- club's 一隊 in both, and both print a "第 1 隊"; under the old
-- tournament-scoped keys the second one was rejected.
alter table public.teams drop constraint teams_tournament_id_name_key;
alter table public.teams drop constraint teams_tournament_id_team_no_key;
alter table public.teams add unique (division_id, name);
alter table public.teams add unique (division_id, team_no);

-- Still a partial unique index and not a constraint, for the reason
-- `0001_init.sql` gives: unseeded teams all have `seed = NULL` and must not
-- collide with each other. Same name, so it stays the one place to look.
drop index public.teams_seed_idx;
create unique index teams_seed_idx
  on public.teams (division_id, seed)
  where seed is not null;

-- Stage order is per division: 男子雙人 and 女子三人 each have their own
-- 第 1 階段, and `deleteStage`'s renumbering and `moveStage`'s park-and-swap
-- both now operate inside a division.
alter table public.stages drop constraint stages_tournament_id_stage_order_key;
alter table public.stages add unique (division_id, stage_order);

-- KEPT: `teams unique (tournament_id, id)` and `stages unique (id,
-- tournament_id)`. `0001_init.sql` describes them as the targets of the
-- composite foreign keys, and after this migration they are no longer that —
-- those keys hang off `(id, division_id)` now. They are left in place rather
-- than dropped because each is also the index that makes `tournament_id` a
-- cheap lookup on its table, and because removing a key is a change with
-- nothing to gain from being bundled into this one. They constrain nothing:
-- `id` is a primary key, so both are trivially satisfied.


-- ===========================================================================
-- Step 10 — indexes
--
-- Same rationale as `0001_init.sql`: the RLS predicate is opaque to the planner
-- — `private.owns_tournament(...)` is SECURITY DEFINER and never inlined — so
-- what these do is let the app's own equality filter narrow the scan first, and
-- let the referential-integrity triggers find their rows without a seq scan.
--
-- Four of the indexes the division layer needs already exist as a side effect
-- of step 9, and are deliberately not created again:
--
--   * `teams (division_id, team_no)`   — the index behind `unique (division_id, team_no)`
--   * `teams (division_id, seed)`      — `teams_seed_idx`
--   * `stages (division_id, stage_order)` — behind `unique (division_id, stage_order)`
--
-- Each leads with `division_id`, so each also serves as the referencing-side
-- index for that table's FK into `divisions`. A duplicate would be write cost
-- for no read.
-- ===========================================================================

-- The app's own `where division_id = $1` on the two tables that have no
-- division-leading unique key.
create index stage_entries_division_idx on public.stage_entries (division_id, stage_id);
create index matches_division_idx       on public.matches (division_id, scheduled_at);

-- Referencing sides of the new `(team_id, division_id)` / `(team_x_id,
-- division_id)` foreign keys. Without them, deleting a team makes each
-- referential-integrity trigger scan the whole table — and deleting a team is an
-- operation that actually succeeds (see the SET NULL note in step 8), so it will
-- happen. These replace `stage_entries_team_idx`, `matches_team_a_idx` and
-- `matches_team_b_idx`, whose constraints step 9 dropped.
drop index public.stage_entries_team_idx;
create index stage_entries_team_idx on public.stage_entries (team_id, division_id);

drop index public.matches_team_a_idx;
drop index public.matches_team_b_idx;
create index matches_team_a_idx on public.matches (team_a_id, division_id);
create index matches_team_b_idx on public.matches (team_b_id, division_id);

-- KEPT, all four, because the event-level pages read across divisions and
-- because each is still the referencing-side index for that table's own FK:
--
--   * `matches_schedule_idx (tournament_id, scheduled_at)` — the schedule page
--     lays out one grid for the whole event, all divisions at once.
--   * `stage_entries_tournament_idx (tournament_id, stage_id)` — `listStageEntries`
--     still filters by tournament.
--   * `teams_tournament_idx (tournament_id, team_no)` — the roster import and
--     the event-level team list; also the referencing side of `teams →
--     tournaments`, which is what stops deleting a tournament scanning `teams`.
--   * `stages_tournament_idx (tournament_id, stage_order)` — same, for `stages`.
--
-- `matches_stage_idx (stage_id, round_no, match_key)` and
-- `stage_entries_stage_idx (stage_id, group_no)` are kept as they are: each
-- leads with `stage_id`, so each covers the referencing side of the new
-- `(stage_id, division_id)` foreign key as well as the read it was built for.


-- ===========================================================================
-- Step 11 — row level security
--
-- Deny by default, then exactly the two rules `0001_init.sql` states: the owner
-- may do anything to their own tournament's rows, and an anonymous visitor may
-- read the rows of a published tournament. One pair of policies per table,
-- written out rather than generated, so reading the file tells you what is
-- enforced.
--
-- All five carry `tournament_id`, so `private.owns_tournament` and
-- `private.tournament_is_public` apply unchanged — no new helper, no join.
-- ===========================================================================

alter table public.divisions       enable row level security;
alter table public.event_days      enable row level security;
alter table public.courts          enable row level security;
alter table public.division_courts enable row level security;
alter table public.division_days   enable row level security;

create policy divisions_owner_all on public.divisions
  for all to authenticated
  using (private.owns_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));

create policy divisions_public_read on public.divisions
  for select to anon, authenticated
  using (private.tournament_is_public(tournament_id));

create policy event_days_owner_all on public.event_days
  for all to authenticated
  using (private.owns_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));

create policy event_days_public_read on public.event_days
  for select to anon, authenticated
  using (private.tournament_is_public(tournament_id));

create policy courts_owner_all on public.courts
  for all to authenticated
  using (private.owns_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));

create policy courts_public_read on public.courts
  for select to anon, authenticated
  using (private.tournament_is_public(tournament_id));

create policy division_courts_owner_all on public.division_courts
  for all to authenticated
  using (private.owns_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));

create policy division_courts_public_read on public.division_courts
  for select to anon, authenticated
  using (private.tournament_is_public(tournament_id));

create policy division_days_owner_all on public.division_days
  for all to authenticated
  using (private.owns_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));

create policy division_days_public_read on public.division_days
  for select to anon, authenticated
  using (private.tournament_is_public(tournament_id));


-- ===========================================================================
-- Step 12 — grants
--
-- A table created by this migration arrives with NO privileges at all. That is
-- `0002_tighten_grants.sql` working as designed: it dropped the Supabase default
-- privileges on schema `public` precisely so the next table added does not
-- silently arrive with ALL granted to `anon`. The consequence is that without
-- the statements below, every query against these five tables — owner's and
-- visitor's alike — comes back `permission denied for table divisions`, and no
-- policy above ever runs.
--
-- The REVOKE first is belt and braces, and cheap. `alter default privileges` is
-- attached to the role that ran it; if a later migration is ever applied as a
-- different role, or 0002's revoke is reverted, these tables would come into
-- existence wide open and the grants below would not narrow them — granting can
-- only widen. One revoke removes that possibility entirely. `service_role` is
-- deliberately untouched, as in 0002.
--
-- `select, insert, update, delete` rather than `all`: `all` also carries
-- TRUNCATE, which RLS is not applied to, so a single authenticated call could
-- empty a table across every tenant. It would likewise hand out REFERENCES and
-- TRIGGER, which no API client needs.
--
-- `anon` gets plain table-level SELECT on all five. Unlike `tournaments`, none
-- of them has a column an anonymous visitor must not see — there is no
-- `owner_id` here, only names, dates, court numbers and times, all of which the
-- public scoreboard prints. `anon` needs `divisions` for the division switcher,
-- `event_days` and `division_days` for the day tabs, and `courts` /
-- `division_courts` to label the court columns of the schedule.
-- ===========================================================================

revoke all on public.divisions       from anon, authenticated;
revoke all on public.event_days      from anon, authenticated;
revoke all on public.courts          from anon, authenticated;
revoke all on public.division_courts from anon, authenticated;
revoke all on public.division_days   from anon, authenticated;

grant select
  on public.divisions, public.event_days, public.courts,
     public.division_courts, public.division_days
  to anon;

grant select, insert, update, delete
  on public.divisions, public.event_days, public.courts,
     public.division_courts, public.division_days
  to authenticated;


-- ===========================================================================
-- Realtime — verified, no change required
--
-- `supabase_realtime` publishes `public.matches` and `public.stages`, with
-- `publish = 'insert, update'`. Both are still the right members and the
-- setting is publication-scoped, so it already covers anything added later.
--
-- Adding `division_id` to those two tables changes their Realtime payloads (the
-- new column now appears in every insert/update event) but nothing about their
-- membership or their authorization: INSERT and UPDATE events are still
-- evaluated against each table's RLS policies per subscriber, and those policies
-- are unchanged.
--
-- The five new tables are NOT added to the publication. Nothing subscribes to a
-- division, a day or a court: they change when a director edits the event, not
-- during play, and the scoreboard refetches on navigation. Adding them would
-- publish rows nobody is listening for.
--
-- The two invariants `0001_init.sql` records still hold and still matter:
-- `replica identity full` must never be set on these tables, and the Realtime
-- client must never be constructed with the service-role key.
-- ===========================================================================


-- ---------------------------------------------------------------------------
-- Backfill helpers — gone
--
-- They existed for the four statements above and have no reason to outlive
-- them. Left in place they would be a permanent, undocumented pair of functions
-- in `private` whose names claim they belong to a migration that has finished.
-- ---------------------------------------------------------------------------

drop function private.migration_0003_schedule(uuid);
drop function private.migration_0003_int(jsonb);
