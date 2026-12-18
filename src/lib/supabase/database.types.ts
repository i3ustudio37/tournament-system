/**
 * Database types — hand-derived from the migrations in `supabase/migrations`:
 * `0001_init.sql`, `0002_tighten_grants.sql`, `0003_divisions.sql`,
 * `20260804075834_expand_atomic_schedule.sql`,
 * `20260805003125_cleanup_divisions.sql` and
 * `20260925120000_publish_lifecycle.sql` and
 * `20260926110000_draw_snapshots.sql`.
 *
 * This is the single source of truth for query typing, so it is written to
 * match the migrations statement for statement rather than being approximated.
 * When a migration changes, change this file in the same commit. The shape
 * mirrors what `supabase gen types typescript` produces, so it can be replaced
 * by generated output later without touching a single call site.
 *
 * How nullability was decided, so the next reader can check the work:
 *
 *   * `Row`    — a column is `| null` exactly when the migration does not say
 *                `not null`.
 *   * `Insert` — a column is optional (`?`) when it is nullable *or* carries a
 *                `default`. `tournaments.owner_id` has neither, so it is
 *                required; `tournaments.id` has `default gen_random_uuid()`,
 *                so it is not.
 *   * `Update` — everything optional; that is what a PATCH is.
 *
 * Checks and triggers (length ceilings, `seed > 0`, the stage-aware draw guard,
 * `end_minute > start_minute`, ...) are deliberately not modelled. TypeScript
 * cannot express them, and pretending otherwise would be worse than leaving the
 * database to enforce them — which it does, unconditionally, on every write.
 *
 * Composite foreign keys are not modelled either, beyond being listed under
 * `Relationships`. The one that matters most is worth stating in prose: since
 * `0003_divisions.sql`, `teams`, `stages`, `stage_entries` and `matches` all
 * carry a NOT NULL `division_id`, and a row's `tournament_id` must be its
 * division's tournament. So `division_id` is *required* on every insert into
 * those four tables, and TypeScript will say so — but a `tournament_id` that
 * disagrees with it is rejected by the database, not by this file.
 */

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

/**
 * The tournament columns a public reader receives: exactly the columns
 * `public.get_public_tournament_v1(p_slug)` returns.
 *
 * READ THIS BEFORE WRITING A PUBLIC QUERY. Since M16b (#173,
 * `20261022120000_revoke_anon_tournaments.sql`) `anon` has **no** privilege on
 * `tournaments` at all and no RLS policy there: any anon `.from('tournaments')`
 * — `select('*')`, a named column list, `count`, a `public_slug` filter — fails
 * with 42501. That is what stops anyone with the (public) anon key from
 * listing every public tournament's code, including the ones left out of the
 * directory. Before M16b anon had a column-level grant on these columns, which
 * also kept `owner_id` (an `auth.users` id) away from anonymous visitors.
 *
 * A public read of one tournament goes through the exact-code RPC instead
 * (see `readPublishedTournament` in `src/lib/public/read.ts`):
 *
 * ```ts
 * const { data } = await supabase
 *   .rpc('get_public_tournament_v1', { p_slug: slug })
 *   .maybeSingle();
 * ```
 *
 * The RPC returns this column list, never `owner_id`, `published_at`,
 * `listed_in_directory` or any other organiser-only column
 * (pinned by `supabase/tests/public_tournament_rpc_test.sql`). Keep this
 * constant in step with the RPC's `returns table (...)` if it ever changes.
 *
 * The child tables — the four from `0001_init.sql` and the five added by
 * `0003_divisions.sql` — are still granted to `anon` at table level, with RLS
 * rows limited to public tournaments, but since #181 (M18a) the public board
 * no longer reads them: it calls the exact-code `get_public_board_v1`, so a
 * later migration can revoke those grants as well.
 */
export const PUBLIC_TOURNAMENT_COLUMNS =
  'id, name, venue, public_slug, is_public, created_at, units' as const;

export type Database = {
  public: {
    Tables: {
      stage_group_manual_rankings: {
        Row: { tournament_id: string; stage_id: string; group_no: number; team_ids: string[]; basis: Json; created_by: string; created_at: string };
        Insert: { tournament_id: string; stage_id: string; group_no: number; team_ids: string[]; basis: Json; created_by: string; created_at: string };
        Update: { team_ids?: string[]; basis?: Json; created_by?: string; created_at?: string };
        Relationships: [];
      };
      stage_group_confirmations: {
        Row: { tournament_id: string; stage_id: string; group_no: number; ranking: Json | null; legacy: boolean; confirmed_by: string | null; confirmed_at: string };
        Insert: { tournament_id: string; stage_id: string; group_no: number; ranking?: Json | null; legacy?: boolean; confirmed_by?: string | null; confirmed_at?: string };
        Update: { ranking?: Json | null; legacy?: boolean; confirmed_by?: string | null; confirmed_at?: string };
        Relationships: [];
      };
      team_withdrawals: {
        Row: { tournament_id: string; team_id: string; withdrawn_at: string; withdrawn_by: string };
        Insert: { tournament_id: string; team_id: string; withdrawn_at?: string; withdrawn_by: string };
        Update: { tournament_id?: string; team_id?: string; withdrawn_at?: string; withdrawn_by?: string };
        Relationships: [];
      };

      operation_log: {
        Row: { id: number; tournament_id: string; created_at: string; txid: number; actor: string | null; action: string; division_id: string | null; stage_id: string | null; match_id: string | null; team_id: string | null; match_no: number | null; court_no: number | null; detail: Json };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      /** M36 owner-only audit. No client write grant and no publication. */
      match_score_voids: {
        Row: {
          id: string; tournament_id: string; division_id: string; stage_id: string;
          match_id: string; match_key: string; match_no: number | null; batch_id: string; cause_match_id: string;
          team_a_id: string | null; team_b_id: string | null; team_a_name: string | null; team_b_name: string | null;
          score_a: number | null; score_b: number | null; end_scores: Json | null;
          prev_status: Database['public']['Enums']['match_status']; court_no: number | null;
          actual_started_at: string | null; voided_at: string; voided_by: string;
        };
        Insert: {
          tournament_id: string; division_id: string; stage_id: string; match_id: string; match_key: string;
          batch_id: string; cause_match_id: string; prev_status: Database['public']['Enums']['match_status']; voided_by: string;
          id?: string; match_no?: number | null; team_a_id?: string | null; team_b_id?: string | null;
          team_a_name?: string | null; team_b_name?: string | null; score_a?: number | null; score_b?: number | null;
          end_scores?: Json | null; court_no?: number | null; actual_started_at?: string | null; voided_at?: string;
        };
        Update: Partial<Database['public']['Tables']['match_score_voids']['Insert']>;
        Relationships: [];
      };
      tournaments: {
        Row: {
          id: string;
          /** `auth.users.id`. Withheld from `anon` — see PUBLIC_TOURNAMENT_COLUMNS. */
          owner_id: string;
          name: string;
          venue: string | null;
          public_slug: string;
          is_public: boolean;
          /** Null until the owner publishes through the lifecycle RPC. */
          published_at: string | null;
          created_at: string;
          /** Monotonic CAS token for schedule/resource writes. Withheld from `anon`. */
          schedule_revision: number;
          /**
           * 賽事單位（M4, `20261007090000_roster_and_units.sql`）。
           * `{ supervisor?, host?, executor?, coHost?, sponsor? }`, each 1-10
           * strings; checked by `private.tournament_units_valid_v1`. Read it
           * through `readTournamentUnits` (`@/lib/tournaments/units`).
           */
          units: Json;
          /**
           * 共用場地排法（M10, `20261012090000_court_sharing_policy.sql`）。
           * Existing rows were backfilled `'sequential'`; new rows default to
           * `'alternate'`. Withheld from `anon`; locked by trigger once published.
           * Read it through `readSchedulePolicy` (`@/lib/divisions/repository`).
           */
          court_sharing: 'sequential' | 'alternate';
          /** 空場往前補（M10）. Only matters when `court_sharing = 'alternate'`. */
          fill_idle_courts: boolean;
          /** M12：只在已發布時列於 App；既有 false、新列 true；anon 不可直接讀。 */
          listed_in_directory: boolean;
        };
        Insert: {
          id?: string;
          owner_id: string;
          name: string;
          venue?: string | null;
          public_slug: string;
          is_public?: boolean;
          published_at?: string | null;
          created_at?: string;
          schedule_revision?: number;
          /** No INSERT grant for authenticated: new rows take the `'{}'` default. */
          units?: Json;
          /** No INSERT grant for authenticated: new rows take the `'alternate'` default. */
          court_sharing?: 'sequential' | 'alternate';
          fill_idle_courts?: boolean;
          /** 無 authenticated INSERT grant；新列使用 true 預設。 */
          listed_in_directory?: boolean;
        };
        Update: {
          id?: string;
          owner_id?: string;
          name?: string;
          venue?: string | null;
          public_slug?: string;
          is_public?: boolean;
          published_at?: string | null;
          created_at?: string;
          schedule_revision?: number;
          units?: Json;
          court_sharing?: 'sequential' | 'alternate';
          fill_idle_courts?: boolean;
          listed_in_directory?: boolean;
        };
        /*
         * `tournaments.owner_id` references `auth.users (id)`. That table lives
         * in the `auth` schema, which this type does not describe and which the
         * Data API does not expose, so the relationship is deliberately absent:
         * listing it would advertise an embed (`select('*, users(*)')`) that
         * cannot resolve.
         */
        Relationships: [];
      };
      tournament_cancellations: {
        Row: {
          id: string;
          tournament_id: string;
          canceled_at: string;
          actor: string;
          cleared_match_count: number;
          scored_match_count: number;
          matches_snapshot: Json;
          entries_snapshot: Json;
        };
        Insert: {
          id?: string;
          tournament_id: string;
          canceled_at?: string;
          actor: string;
          cleared_match_count: number;
          scored_match_count: number;
          matches_snapshot: Json;
          entries_snapshot: Json;
        };
        Update: {
          id?: string;
          tournament_id?: string;
          canceled_at?: string;
          actor?: string;
          cleared_match_count?: number;
          scored_match_count?: number;
          matches_snapshot?: Json;
          entries_snapshot?: Json;
        };
        Relationships: [
          {
            foreignKeyName: 'tournament_cancellations_tournament_id_fkey';
            columns: ['tournament_id'];
            isOneToOne: false;
            referencedRelation: 'tournaments';
            referencedColumns: ['id'];
          },
        ];
      };
      divisions: {
        Row: {
          id: string;
          tournament_id: string;
          name: string;
          /** Display and running order within the tournament, 1-based. */
          division_order: number;
          created_at: string;
          /**
           * Rules details (#14, M8 `20261010090000_competition_rules.sql`); all
           * null until the owner fills them. Public once the tournament is
           * published (anon has table-level SELECT on divisions). Checked by
           * CHECKs: cap 2..512; format doubles|triples|custom; custom text only
           * for custom (public text <= 20); distance both-or-none, 1..20, min <= max.
           */
          team_cap: number | null;
          play_format: 'doubles' | 'triples' | 'custom' | null;
          play_format_custom: string | null;
          target_distance_min: number | null;
          target_distance_max: number | null;
        };
        Insert: {
          id?: string;
          tournament_id: string;
          name: string;
          division_order: number;
          created_at?: string;
          /** No INSERT grant for authenticated: new divisions take null. */
          team_cap?: number | null;
          play_format?: 'doubles' | 'triples' | 'custom' | null;
          play_format_custom?: string | null;
          target_distance_min?: number | null;
          target_distance_max?: number | null;
        };
        Update: {
          id?: string;
          tournament_id?: string;
          name?: string;
          division_order?: number;
          created_at?: string;
          team_cap?: number | null;
          play_format?: 'doubles' | 'triples' | 'custom' | null;
          play_format_custom?: string | null;
          target_distance_min?: number | null;
          target_distance_max?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'divisions_tournament_id_fkey';
            columns: ['tournament_id'];
            isOneToOne: false;
            referencedRelation: 'tournaments';
            referencedColumns: ['id'];
          },
        ];
      };
      event_days: {
        Row: {
          id: string;
          tournament_id: string;
          /** `date`, so `YYYY-MM-DD` with no time and no zone. */
          day_date: string;
          day_order: number;
          /** Wall clock as minutes from midnight. 09:00 = 540. */
          start_minute: number;
          /** Exclusive. 1440 is midnight at the end of the day. */
          end_minute: number;
          /**
           * `[{ startMinute, durationMinutes, label }, ...]`, and `startMinute`
           * is ABSOLUTE minutes from midnight — not relative to `start_minute`,
           * which is what the old blob inside `stages.config` stored. The
           * database checks only that this is a JSON array.
           */
          breaks: Json;
        };
        Insert: {
          id?: string;
          tournament_id: string;
          day_date: string;
          day_order: number;
          start_minute: number;
          end_minute: number;
          breaks?: Json;
        };
        Update: {
          id?: string;
          tournament_id?: string;
          day_date?: string;
          day_order?: number;
          start_minute?: number;
          end_minute?: number;
          breaks?: Json;
        };
        Relationships: [
          {
            foreignKeyName: 'event_days_tournament_id_fkey';
            columns: ['tournament_id'];
            isOneToOne: false;
            referencedRelation: 'tournaments';
            referencedColumns: ['id'];
          },
        ];
      };
      courts: {
        Row: {
          id: string;
          tournament_id: string;
          court_no: number;
          /** Optional label; the number is what the programme prints. */
          name: string | null;
        };
        Insert: {
          id?: string;
          tournament_id: string;
          court_no: number;
          name?: string | null;
        };
        Update: {
          id?: string;
          tournament_id?: string;
          court_no?: number;
          name?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'courts_tournament_id_fkey';
            columns: ['tournament_id'];
            isOneToOne: false;
            referencedRelation: 'tournaments';
            referencedColumns: ['id'];
          },
        ];
      };
      division_courts: {
        Row: {
          tournament_id: string;
          division_id: string;
          court_id: string;
          /**
           * Denormalised from `courts.court_no`, and pinned to it by a foreign
           * key with `on update cascade` — so it cannot be set to a number the
           * court does not have, and renumbering the court rewrites it.
           */
          court_no: number;
        };
        /** No `id`: the primary key is `(division_id, court_id)`. */
        Insert: {
          tournament_id: string;
          division_id: string;
          court_id: string;
          court_no: number;
        };
        Update: {
          tournament_id?: string;
          division_id?: string;
          court_id?: string;
          court_no?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'division_courts_court_id_court_no_fkey';
            columns: ['court_id', 'court_no'];
            isOneToOne: false;
            referencedRelation: 'courts';
            referencedColumns: ['id', 'court_no'];
          },
          {
            foreignKeyName: 'division_courts_court_id_tournament_id_fkey';
            columns: ['court_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'courts';
            referencedColumns: ['id', 'tournament_id'];
          },
          {
            foreignKeyName: 'division_courts_division_id_tournament_id_fkey';
            columns: ['division_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'divisions';
            referencedColumns: ['id', 'tournament_id'];
          },
        ];
      };
      division_days: {
        Row: {
          tournament_id: string;
          division_id: string;
          event_day_id: string;
          /** `null` means inherit `event_days.start_minute`. */
          start_minute: number | null;
          /** `null` means inherit `event_days.end_minute`. */
          end_minute: number | null;
          /**
           * 1-based window within the day (1..4). One row per window; with two
           * or more rows both minutes are set and windows are ordered by start.
           */
          window_no: number;
        };
        /** No `id`: the primary key is `(division_id, event_day_id, window_no)`. */
        Insert: {
          tournament_id: string;
          division_id: string;
          event_day_id: string;
          start_minute?: number | null;
          end_minute?: number | null;
          window_no?: number;
        };
        Update: {
          tournament_id?: string;
          division_id?: string;
          event_day_id?: string;
          start_minute?: number | null;
          end_minute?: number | null;
          window_no?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'division_days_division_id_tournament_id_fkey';
            columns: ['division_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'divisions';
            referencedColumns: ['id', 'tournament_id'];
          },
          {
            foreignKeyName: 'division_days_event_day_id_tournament_id_fkey';
            columns: ['event_day_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'event_days';
            referencedColumns: ['id', 'tournament_id'];
          },
        ];
      };
      teams: {
        Row: {
          id: string;
          tournament_id: string;
          /** A team belongs to exactly one division and never crosses. */
          division_id: string;
          name: string;
          org: string | null;
          seed: number | null;
          team_no: number;
          /** Staff and member names (M4); each 1-40 code points or null. */
          leader: string | null;
          manager: string | null;
          coach: string | null;
          member_1: string | null;
          member_2: string | null;
          member_3: string | null;
          member_4: string | null;
        };
        Insert: {
          id?: string;
          tournament_id: string;
          division_id: string;
          name: string;
          org?: string | null;
          seed?: number | null;
          team_no: number;
          leader?: string | null;
          manager?: string | null;
          coach?: string | null;
          member_1?: string | null;
          member_2?: string | null;
          member_3?: string | null;
          member_4?: string | null;
        };
        Update: {
          id?: string;
          tournament_id?: string;
          division_id?: string;
          name?: string;
          org?: string | null;
          seed?: number | null;
          team_no?: number;
          leader?: string | null;
          manager?: string | null;
          coach?: string | null;
          member_1?: string | null;
          member_2?: string | null;
          member_3?: string | null;
          member_4?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'teams_division_id_tournament_id_fkey';
            columns: ['division_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'divisions';
            referencedColumns: ['id', 'tournament_id'];
          },
          {
            foreignKeyName: 'teams_tournament_id_fkey';
            columns: ['tournament_id'];
            isOneToOne: false;
            referencedRelation: 'tournaments';
            referencedColumns: ['id'];
          },
        ];
      };
      stage_draws: {
        Row: {
          id: string;
          tournament_id: string;
          division_id: string;
          stage_id: string;
          version: number;
          is_current: boolean;
          snapshot: Json;
          created_at: string;
          created_by: string | null;
        };
        Insert: {
          id?: string;
          tournament_id: string;
          division_id: string;
          stage_id: string;
          version: number;
          is_current?: boolean;
          snapshot: Json;
          created_at?: string;
          created_by?: string | null;
        };
        Update: {
          id?: string;
          tournament_id?: string;
          division_id?: string;
          stage_id?: string;
          version?: number;
          is_current?: boolean;
          snapshot?: Json;
          created_at?: string;
          created_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'stage_draws_division_id_tournament_id_fkey';
            columns: ['division_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'divisions';
            referencedColumns: ['id', 'tournament_id'];
          },
          {
            foreignKeyName: 'stage_draws_stage_id_division_id_fkey';
            columns: ['stage_id', 'division_id'];
            isOneToOne: false;
            referencedRelation: 'stages';
            referencedColumns: ['id', 'division_id'];
          },
        ];
      };
      stage_draw_audits: {
        Row: {
          id: string;
          stage_id: string | null;
          tournament_id: string;
          stage_name: string;
          actor: string | null;
          reason: string;
          prev_version: number | null;
          next_version: number | null;
          prev_groups: Json | null;
          next_groups: Json | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          stage_id?: string | null;
          tournament_id: string;
          stage_name: string;
          actor?: string | null;
          reason: string;
          prev_version?: number | null;
          next_version?: number | null;
          prev_groups?: Json | null;
          next_groups?: Json | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          stage_id?: string | null;
          tournament_id?: string;
          stage_name?: string;
          actor?: string | null;
          reason?: string;
          prev_version?: number | null;
          next_version?: number | null;
          prev_groups?: Json | null;
          next_groups?: Json | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'stage_draw_audits_stage_id_tournament_id_fkey';
            columns: ['stage_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'stages';
            referencedColumns: ['id', 'tournament_id'];
          },
          {
            foreignKeyName: 'stage_draw_audits_tournament_id_fkey';
            columns: ['tournament_id'];
            isOneToOne: false;
            referencedRelation: 'tournaments';
            referencedColumns: ['id'];
          },
        ];
      };
      stages: {
        Row: {
          id: string;
          tournament_id: string;
          division_id: string;
          /** Unique within the division, not the tournament. */
          stage_order: number;
          name: string;
          format: Database['public']['Enums']['stage_format'];
          /** Shape validated by the app — see `StageConfig` in `src/lib/engine/types.ts`. */
          config: Json;
          status: Database['public']['Enums']['stage_status'];
        };
        Insert: {
          id?: string;
          tournament_id: string;
          division_id: string;
          stage_order: number;
          name: string;
          format: Database['public']['Enums']['stage_format'];
          config?: Json;
          status?: Database['public']['Enums']['stage_status'];
        };
        Update: {
          id?: string;
          tournament_id?: string;
          division_id?: string;
          stage_order?: number;
          name?: string;
          format?: Database['public']['Enums']['stage_format'];
          config?: Json;
          status?: Database['public']['Enums']['stage_status'];
        };
        Relationships: [
          {
            foreignKeyName: 'stages_division_id_tournament_id_fkey';
            columns: ['division_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'divisions';
            referencedColumns: ['id', 'tournament_id'];
          },
          {
            foreignKeyName: 'stages_tournament_id_fkey';
            columns: ['tournament_id'];
            isOneToOne: false;
            referencedRelation: 'tournaments';
            referencedColumns: ['id'];
          },
        ];
      };
      stage_entries: {
        Row: {
          id: string;
          tournament_id: string;
          division_id: string;
          stage_id: string;
          team_id: string;
          group_no: number | null;
          seed_in_stage: number | null;
        };
        Insert: {
          id?: string;
          tournament_id: string;
          division_id: string;
          stage_id: string;
          team_id: string;
          group_no?: number | null;
          seed_in_stage?: number | null;
        };
        Update: {
          id?: string;
          tournament_id?: string;
          division_id?: string;
          stage_id?: string;
          team_id?: string;
          group_no?: number | null;
          seed_in_stage?: number | null;
        };
        /*
         * Three composite foreign keys, in two hops. `(division_id,
         * tournament_id)` says this entry's tournament is its division's
         * tournament; `(stage_id, division_id)` and `(team_id, division_id)`
         * say the entry, its stage and its team are all in that one division.
         * Together they are what lets the RLS policy trust the denormalised
         * `tournament_id`. The constraint names are PostgreSQL's own
         * (`<table>_<columns>_fkey`), because the migrations declare these
         * without naming them.
         */
        Relationships: [
          {
            foreignKeyName: 'stage_entries_division_id_tournament_id_fkey';
            columns: ['division_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'divisions';
            referencedColumns: ['id', 'tournament_id'];
          },
          {
            foreignKeyName: 'stage_entries_stage_id_division_id_fkey';
            columns: ['stage_id', 'division_id'];
            isOneToOne: false;
            referencedRelation: 'stages';
            referencedColumns: ['id', 'division_id'];
          },
          {
            foreignKeyName: 'stage_entries_team_id_division_id_fkey';
            columns: ['team_id', 'division_id'];
            isOneToOne: false;
            referencedRelation: 'teams';
            referencedColumns: ['id', 'division_id'];
          },
        ];
      };
      /**
       * An off-schedule play-off or lot for a tie that outlasted every
       * tiebreaker (#19, M7 `20261009090000_stage_tiebreak_rules.sql`). Not a
       * match. Read-only to clients; written by `record_tie_resolution_v1` /
       * `delete_tie_resolution_v1`. `anon` cannot read `note` or `created_by`.
       */
      stage_tie_resolutions: {
        Row: {
          id: string;
          tournament_id: string;
          stage_id: string;
          /** Null for an ungrouped stage's table or a cross-group comparison. */
          group_no: number | null;
          scope: 'group' | 'cross_group';
          /** Finishing order after the play-off, 2–8 teams. */
          team_ids: string[];
          /** `team_ids` sorted; what a tie is matched against. */
          team_set: string[];
          method: 'playoff' | 'lot';
          note: string | null;
          created_at: string;
          created_by: string;
        };
        Insert: never;
        Update: never;
        Relationships: [
          {
            foreignKeyName: 'stage_tie_resolutions_stage_fk';
            columns: ['stage_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'stages';
            referencedColumns: ['id', 'tournament_id'];
          },
        ];
      };
      /**
       * Organiser advancement overrides (#168, M14
       * `20261021090000_advancement_overrides.sql`): one row per team removed
       * from the advancement out of `stage_id` (the SOURCE stage), with the
       * team seated in its place. No reason here (see the audit table).
       * Read-only to clients; written by `override_advancement_v1` /
       * `revert_advancement_override_v1`. `anon` cannot read `created_by`.
       */
      stage_advancement_overrides: {
        Row: {
          id: string;
          tournament_id: string;
          /** The source stage. */
          stage_id: string;
          team_id: string;
          kind: 'disqualified' | 'withdrawn';
          replacement_team_id: string;
          /** Latest write. */
          created_at: string;
          created_by: string;
        };
        Insert: never;
        Update: never;
        Relationships: [
          {
            foreignKeyName: 'stage_advancement_overrides_stage_fk';
            columns: ['stage_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'stages';
            referencedColumns: ['id', 'tournament_id'];
          },
          {
            foreignKeyName: 'stage_advancement_overrides_team_fk';
            columns: ['team_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'teams';
            referencedColumns: ['id', 'tournament_id'];
          },
          {
            foreignKeyName: 'stage_advancement_overrides_replacement_fk';
            columns: ['replacement_team_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'teams';
            referencedColumns: ['id', 'tournament_id'];
          },
        ];
      };
      /**
       * 頒獎名額 per division (M17 `20261022150000_division_award_settings.sql`):
       * "取 X 名頒獎，其餘名次僅供參考". No row = not set. Read-only to clients
       * (anon: public tournaments; authenticated: owned); written only by
       * `set_division_award_places_v1`.
       */
      division_award_settings: {
        Row: {
          division_id: string;
          tournament_id: string;
          /** 1..512. */
          award_places: number;
          updated_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [
          {
            foreignKeyName: 'division_award_settings_division_fk';
            columns: ['division_id', 'tournament_id'];
            isOneToOne: true;
            referencedRelation: 'divisions';
            referencedColumns: ['id', 'tournament_id'];
          },
        ];
      };
      /**
       * Append-only history of every override record and revert, with the
       * organiser's reason (M14). Owner only (RLS select); nothing for anon;
       * no client writes. The reason shown for an override is its team's
       * latest `record` row.
       */
      stage_advancement_override_audits: {
        Row: {
          id: string;
          tournament_id: string;
          /** The source stage; null once that stage is deleted. */
          stage_id: string | null;
          team_id: string;
          action: 'record' | 'revert';
          kind: 'disqualified' | 'withdrawn';
          replacement_team_id: string | null;
          /** Trimmed, 1–200 characters. */
          reason: string;
          actor: string;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [
          {
            foreignKeyName: 'stage_advancement_override_audits_tournament_fk';
            columns: ['tournament_id'];
            isOneToOne: false;
            referencedRelation: 'tournaments';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'stage_advancement_override_audits_stage_fk';
            columns: ['stage_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'stages';
            referencedColumns: ['id', 'tournament_id'];
          },
        ];
      };
      /**
       * Competition rules (#14, M8 `20261010090000_competition_rules.sql`): one
       * row per tournament. Owner only (RLS select/insert/update, no delete
       * policy, nothing for anon); non-owners read rules only through
       * `get_public_rules_v1`. `revision`, `published_at`, `created_at` and
       * `content_updated_at` are written by the database (trigger
       * `tournament_rules_touch`, RPC `set_rules_public_v1`), never by clients:
       * they are absent from Insert/Update on purpose.
       */
      tournament_rules: {
        Row: {
          tournament_id: string;
          /** `{ version: 1, sections: [...] }`; read through `normalizeRulesDocument`. */
          sections: Json;
          /** `date`, `YYYY-MM-DD`. */
          registration_deadline: string | null;
          registration_opens_at: string | null;
          registration_opens_immediately: boolean;
          registration_closes_at: string | null;
          registration_url: string | null;
          /** `[{ name, phone?, email? }]`, 0..3. */
          contacts: Json;
          entry_fee: string | null;
          /** `[{ minTeams, places }]`, 1..8, or null. */
          award_rule: Json | null;
          /** Save CAS token: +1 only when content changes. */
          revision: number;
          /** The rules' own public switch; null = not public. */
          published_at: string | null;
          created_at: string;
          content_updated_at: string;
        };
        Insert: {
          tournament_id: string;
          sections?: Json;
          registration_deadline?: string | null;
          registration_opens_at?: string | null;
          registration_opens_immediately?: boolean;
          registration_closes_at?: string | null;
          registration_url?: string | null;
          contacts?: Json;
          entry_fee?: string | null;
          award_rule?: Json | null;
        };
        Update: {
          sections?: Json;
          registration_deadline?: string | null;
          registration_opens_at?: string | null;
          registration_opens_immediately?: boolean;
          registration_closes_at?: string | null;
          registration_url?: string | null;
          contacts?: Json;
          entry_fee?: string | null;
          award_rule?: Json | null;
        };
        Relationships: [
          {
            foreignKeyName: 'tournament_rules_tournament_id_fkey';
            columns: ['tournament_id'];
            isOneToOne: true;
            referencedRelation: 'tournaments';
            referencedColumns: ['id'];
          },
        ];
      };
      tournament_intros: {
        Row: {
          content: Json;
          hero_asset_id: string | null;
          tournament_id: string;
          enabled: boolean;
          hide_at: string | null;
          revision: number;
          updated_at: string;
        };
        // Direct writes are revoked. The switch uses the revision CAS RPC.
        Insert: never;
        Update: never;
        Relationships: [{
          foreignKeyName: 'tournament_intros_tournament_id_fkey';
          columns: ['tournament_id'];
          isOneToOne: true;
          referencedRelation: 'tournaments';
          referencedColumns: ['id'];
        }];
      };
      matches: {
        Row: {
          id: string;
          tournament_id: string;
          division_id: string;
          stage_id: string;
          /** Stable key from the engine, e.g. `de:wb:r2:m1`. Unique per stage. */
          match_key: string;
          round_no: number;
          group_no: number | null;
          match_no: number | null;
          /** NULL until a bracket slot resolves, when the slot is a bye, or when the team was deleted. */
          team_a_id: string | null;
          team_b_id: string | null;
          score_a: number | null;
          score_b: number | null;
          /** Per-end scores: `[[a, b], ...]`. */
          end_scores: Json | null;
          /** A number from the tournament's `courts` pool, not a foreign key. */
          court_no: number | null;
          scheduled_at: string | null;
          actual_started_at: string | null;
          actual_finished_at: string | null;
          exact_time: boolean;
          status: Database['public']['Enums']['match_status'];
          conditional: boolean;
        };
        Insert: {
          id?: string;
          tournament_id: string;
          division_id: string;
          stage_id: string;
          match_key: string;
          round_no: number;
          group_no?: number | null;
          match_no?: number | null;
          team_a_id?: string | null;
          team_b_id?: string | null;
          score_a?: number | null;
          score_b?: number | null;
          end_scores?: Json | null;
          court_no?: number | null;
          scheduled_at?: string | null;
          actual_started_at?: string | null;
          actual_finished_at?: string | null;
          exact_time?: boolean;
          status?: Database['public']['Enums']['match_status'];
          conditional?: boolean;
        };
        Update: {
          id?: string;
          tournament_id?: string;
          division_id?: string;
          stage_id?: string;
          match_key?: string;
          round_no?: number;
          group_no?: number | null;
          match_no?: number | null;
          team_a_id?: string | null;
          team_b_id?: string | null;
          score_a?: number | null;
          score_b?: number | null;
          end_scores?: Json | null;
          court_no?: number | null;
          scheduled_at?: string | null;
          actual_started_at?: string | null;
          actual_finished_at?: string | null;
          exact_time?: boolean;
          status?: Database['public']['Enums']['match_status'];
          conditional?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: 'matches_division_id_tournament_id_fkey';
            columns: ['division_id', 'tournament_id'];
            isOneToOne: false;
            referencedRelation: 'divisions';
            referencedColumns: ['id', 'tournament_id'];
          },
          {
            foreignKeyName: 'matches_stage_id_division_id_fkey';
            columns: ['stage_id', 'division_id'];
            isOneToOne: false;
            referencedRelation: 'stages';
            referencedColumns: ['id', 'division_id'];
          },
          {
            foreignKeyName: 'matches_team_a_id_division_id_fkey';
            columns: ['team_a_id', 'division_id'];
            isOneToOne: false;
            referencedRelation: 'teams';
            referencedColumns: ['id', 'division_id'];
          },
          {
            foreignKeyName: 'matches_team_b_id_division_id_fkey';
            columns: ['team_b_id', 'division_id'];
            isOneToOne: false;
            referencedRelation: 'teams';
            referencedColumns: ['id', 'division_id'];
          },
        ];
      };
    };
    Views: Record<never, never>;
    Functions: {
      renumber_division_teams_v1: {
        Args: { p_tournament_id: string; p_division_id: string; p_team_ids: string[] };
        Returns: Json;
      };
      count_tournament_intro_assets_v1: { Args: { p_tournament_id: string }; Returns: number | null };
      discard_tournament_intro_asset_v1: { Args: { p_tournament_id: string; p_asset_id: string }; Returns: Json };
      save_tournament_intro_content_v1: { Args: { p_tournament_id: string; p_expected_revision: number; p_content: Json }; Returns: Json };
      set_tournament_intro_hero_v1: { Args: { p_tournament_id: string; p_expected_revision: number; p_asset_id: string | null }; Returns: Json };
      get_public_tournament_intro_og_v1: { Args: { p_slug: string }; Returns: Json };
      get_public_tournament_intro_v1: { Args: { p_slug: string }; Returns: Json };
      get_public_tournament_intro_path_v1: { Args: { p_tournament_id: string; p_slug: string }; Returns: string | null };
      get_public_tournament_join_v1: { Args: { p_slug: string }; Returns: Json };
      get_tournament_intro_preview_v1: { Args: { p_tournament_id: string }; Returns: Json };
      list_public_intro_codes_v1: { Args: Record<never, never>; Returns: Json };
      set_tournament_intro_public_v1: {
        Args: { p_tournament_id: string; p_expected_revision: number; p_enabled: boolean };
        Returns: Json;
      };
      get_stage_tiebreak_editable_v1: {
        Args: { p_tournament_id: string; p_division_id: string };
        Returns: { stage_id: string; editable: boolean }[];
      };
      set_stage_tiebreak_rule_v1: {
        Args: {
          p_tournament_id: string;
          p_division_id: string;
          p_stage_id: string;
          p_expected_revision: number;
          p_rule: string;
        };
        Returns: Json;
      };
      set_stage_group_manual_ranking_v1: {
        Args: { p_tournament_id: string; p_expected_revision: number; p_stage_id: string; p_group_no: number; p_team_ids: string[]; p_basis: Json };
        Returns: Json;
      };
      clear_stage_group_manual_ranking_v1: {
        Args: { p_tournament_id: string; p_expected_revision: number; p_stage_id: string; p_group_no: number };
        Returns: Json;
      };
      confirm_stage_group_v1: {
        Args: { p_tournament_id: string; p_expected_revision: number; p_stage_id: string; p_group_no: number; p_ranking: Json };
        Returns: Json;
      };
      unconfirm_stage_group_v1: {
        Args: { p_tournament_id: string; p_expected_revision: number; p_stage_id: string; p_group_no: number };
        Returns: Json;
      };
      rollback_correct_match_score_v1: {
        Args: { p_tournament_id: string; p_payload: Json };
        Returns: Json;
      };
      delete_stage_v1: {
        Args: { p_tournament_id: string; p_division_id: string; p_stage_id: string; p_expected_revision: number; p_clear_draw_stage_ids: string[] };
        Returns: Json;
      };
      move_stage_v1: {
        Args: { p_tournament_id: string; p_division_id: string; p_stage_id: string; p_direction: string; p_expected_revision: number; p_clear_draw_stage_ids: string[] };
        Returns: Json;
      };
      update_stage_v1: {
        Args: { p_tournament_id: string; p_division_id: string; p_stage_id: string; p_expected_revision: number; p_name: string; p_format: string; p_config: Json };
        Returns: Json;
      };
      register_push_v1: {
        Args: { gateway_secret: string; install_id: string; install_secret: string; expo_token: string; subscriptions: Json };
        Returns: Json;
      };
      register_push_v2: {
        /** M27: no defaults (avoids PGRST203); the route always sends all 9 keys. */
        Args: {
          gateway_secret: string;
          install_id: string;
          install_secret: string;
          expo_token: string;
          subscriptions: Json;
          contract_version: number | null;
          client_ip: string | null;
          previous_install_id: string | null;
          previous_install_secret: string | null;
        };
        Returns: Json;
      };
      unregister_push_v1: {
        Args: { gateway_secret: string; install_id: string; install_secret: string };
        Returns: Json;
      };
      post_announcement_v1: {
        /** M26 (H9): `client_key` makes a resubmit replay (`replayed: true`). */
        Args: { tournament_id: string; body: string; client_key?: string };
        Returns: Json;
      };
      delete_announcement_v1: {
        Args: { p_tournament_id: string; p_announcement_id: string };
        Returns: Json;
      };
      /** M42 (#410 P2): ok | unchanged | invalid | taken | rate_limited | not_found. */
      rename_tournament_slug_v1: {
        Args: { p_tournament_id: string; p_slug: string };
        Returns: string;
      };
      public_announcements_v1: {
        Args: { p_tournament_id: string };
        Returns: { id: string; body: string; created_at: string }[];
      };
      /** M12：只回已發布且列入的公開摘要；anon 可呼叫，無 cookie 或個資。 */
      list_tournament_directory_v1: {
        Args: { p_q?: string; p_when?: string; p_limit?: number; p_offset?: number };
        Returns: Json;
      };
      list_tournament_directory_v2: {
        Args: { p_query?: string; p_when?: string; p_limit?: number; p_offset?: number; p_include_registration?: boolean };
        Returns: Json;
      };
      adjust_match_v1: {
        Args: {
          p_tournament_id: string;
          p_division_id: string;
          p_match_id: string;
          p_expected_revision: number;
          p_court_no: number;
          p_scheduled_at: string;
          p_exact_time: boolean;
        };
        Returns: Json;
      };
      withdraw_advancement_v1: {
        Args: {
          p_tournament_id: string;
          p_target_stage_id: string;
          p_expected_revision: number;
        };
        Returns: Json;
      };
      apply_advancement_v1: {
        Args: {
          p_tournament_id: string;
          p_target_stage_id: string;
          p_expected_revision: number;
          p_entries: Json;
          p_fills: Json;
          p_advancement_snapshot: Json;
        };
        Returns: Json;
      };
      /**
       * M14 (#168). Owner only. Validates, then submits through
       * `apply_advancement_v1` and returns its response unchanged; records
       * the override only after that succeeds. Failure codes:
       * not_found | stale_revision | invalid_payload | blocked_dependency |
       * invalid_transaction_state, plus any code apply returns.
       */
      override_advancement_v1: {
        Args: {
          p_tournament_id: string;
          p_expected_revision: number;
          p_target_stage_id: string;
          p_team_id: string;
          p_kind: string;
          p_reason: string;
          p_replacement_team_id: string;
          p_entries: Json;
          p_fills: Json;
          p_advancement_snapshot: Json;
        };
        Returns: Json;
      };
      /** M14 (#168). Same contract as `override_advancement_v1`; drops the override. */
      revert_advancement_override_v1: {
        Args: {
          p_tournament_id: string;
          p_expected_revision: number;
          p_target_stage_id: string;
          p_team_id: string;
          p_reason: string;
          p_entries: Json;
          p_fills: Json;
          p_advancement_snapshot: Json;
        };
        Returns: Json;
      };
      /**
       * M17. Owner only. `p_award_places` 1..512 upserts, null clears. Returns
       * `{version:1, ok, code: ok | invalid | not_found}`.
       */
      set_division_award_places_v1: {
        Args: {
          p_division_id: string;
          p_award_places: number | null;
        };
        Returns: Json;
      };
      cancel_tournament: {
        Args: {
          p_tournament_id: string;
          p_expected_revision: number;
          p_confirm_name: string;
        };
        Returns: Json;
      };
      record_tie_resolution_v1: {
        Args: {
          p_tournament_id: string;
          p_expected_revision: number;
          p_stage_id: string;
          p_scope: string;
          p_group_no: number | null;
          p_team_ids: string[];
          p_method: string;
          p_note: string | null;
        };
        Returns: Json;
      };
      /** Owner only. `{ok:true, publishedAt}` or `{ok:false, code: invalid|not_found|no_rules|empty_rules}`. */
      set_rules_public_v1: {
        Args: {
          p_tournament_id: string;
          p_public: boolean;
        };
        Returns: Json;
      };
      /**
       * anon and authenticated. The whitelisted public rules JSON, or null for
       * a malformed or unknown slug and for rules that are not public. Parse
       * with `parsePublicRulesJson` (`@/lib/rules/public-input`).
       */
      get_public_rules_v1: {
        Args: {
          p_slug: string;
        };
        Returns: Json | null;
      };
      /**
       * M16a (#173). anon and authenticated. The one public tournament whose
       * code is exactly `p_slug` and `is_public`, in the
       * `PUBLIC_TOURNAMENT_COLUMNS` columns; no row for a malformed, unknown or
       * non-public code. Read it through `getPublicTournament` /
       * `readPublicBoard` (`@/lib/public/read`).
       */
      get_public_tournament_v1: {
        Args: {
          p_slug: string;
        };
        Returns: {
          id: string;
          name: string;
          venue: string | null;
          public_slug: string;
          is_public: boolean;
          created_at: string;
          units: Json;
        }[];
      };
      /**
       * M18a (#181): one public tournament's board by its exact code — ten
       * arrays of the public read columns, or `null` for any miss. Read by
       * `readPublicBoard` in `src/lib/public/read.ts`; key sets pinned by
       * `supabase/tests/public_board_rpc_test.sql`.
       */
      get_public_board_v1: {
        Args: {
          p_slug: string;
        };
        Returns: Json | null;
      };
      delete_tie_resolution_v1: {
        Args: {
          p_tournament_id: string;
          p_expected_revision: number;
          p_resolution_id: string;
        };
        Returns: Json;
      };
      withdraw_team_v1: {
        Args: { p_tournament_id: string; p_team_id: string; p_expected_revision: number; p_forfeit_count: number };
        Returns: Json;
      };
      reinstate_team_v1: {
        Args: { p_tournament_id: string; p_team_id: string };
        Returns: Json;
      };
      forfeit_match_v1: {
        Args: { p_tournament_id: string; p_payload: Json; p_side: string };
        Returns: Json;
      };
      correct_match_score_v2: {
        Args: { p_tournament_id: string; p_payload: Json };
        Returns: Json;
      };
      /** M48 (U2): read-only dry run of correct_match_score_v2, bound to p_revision. */
      preview_score_advancement_v1: {
        Args: { p_tournament_id: string; p_payload: Json; p_revision: number };
        Returns: Json;
      };
      /** M48 (U2): correct_match_score_v2 refused with stale_revision unless p_revision is current. */
      correct_match_score_at_revision_v1: {
        Args: { p_tournament_id: string; p_payload: Json; p_revision: number };
        Returns: Json;
      };
      set_match_start_v2: {
        Args: { p_tournament_id: string; p_payload: Json };
        Returns: Json;
      };
      correct_match_score_v1: {
        Args: {
          p_tournament_id: string;
          p_expected_revision: number;
          p_payload: Json;
        };
        Returns: Json;
      };
      set_match_start_v1: {
        Args: {
          p_tournament_id: string;
          p_expected_revision: number;
          p_payload: Json;
        };
        Returns: Json;
      };
      delete_court: {
        Args: {
          p_tournament_id: string;
          p_court_id: string;
          p_expected_revision: number;
        };
        Returns: Json;
      };
      delete_division: {
        Args: {
          p_tournament_id: string;
          p_division_id: string;
          p_expected_revision: number;
          p_confirmation_name: string;
        };
        Returns: Json;
      };
      delete_last_event_day: {
        Args: {
          p_tournament_id: string;
          p_event_day_id: string;
          p_expected_revision: number;
        };
        Returns: Json;
      };
      delete_event_day_v1: {
        Args: { p_tournament_id: string; p_event_day_id: string; p_expected_revision: number };
        Returns: Json;
      };
      edit_event_day: {
        Args: {
          p_tournament_id: string;
          p_event_day_id: string;
          p_expected_revision: number;
          p_start_minute: number;
          p_end_minute: number;
          p_breaks: Json;
        };
        Returns: Json;
      };
      edit_event_day_v2: {
        Args: {
          p_tournament_id: string;
          p_event_day_id: string;
          p_expected_revision: number;
          p_day_date: string;
          p_start_minute: number;
          p_end_minute: number;
          p_breaks: Json;
        };
        Returns: Json;
      };
      insert_event_day_v1: {
        Args: {
          p_tournament_id: string;
          p_expected_revision: number;
          p_day_date: string;
          p_start_minute: number;
          p_end_minute: number;
          p_breaks: Json;
        };
        Returns: Json;
      };
      persist_division_schedules_v1: {
        Args: {
          p_tournament_id: string;
          p_expected_revision: number;
          p_payload: Json;
        };
        Returns: Json;
      };
      persist_tournament_schedule: {
        Args: {
          p_tournament_id: string;
          p_expected_revision: number;
          p_payload: Json;
        };
        Returns: Json;
      };
      redraw_stage_v1: {
        Args: {
          p_tournament_id: string;
          p_stage_id: string;
          p_expected_revision: number;
          p_reason: string;
          p_snapshot: Json;
        };
        Returns: Json;
      };
      redraw_advancement_v1: {
        Args: {
          p_tournament_id: string;
          p_target_stage_id: string;
          p_expected_revision: number;
          p_reason: string;
          p_entries: Json;
          p_fills: Json;
          p_advancement_snapshot: Json;
        };
        Returns: Json;
      };
      publish_tournament: {
        Args: {
          p_tournament_id: string;
          p_expected_revision: number;
        };
        Returns: Json;
      };
      replace_division_resources: {
        Args: {
          p_tournament_id: string;
          p_division_id: string;
          p_expected_revision: number;
          p_court_ids: string[];
          p_day_windows: Json;
        };
        Returns: Json;
      };
      reorder_division: {
        Args: {
          p_tournament_id: string;
          p_division_id: string;
          p_expected_revision: number;
          p_direction: string;
        };
        Returns: Json;
      };
      replace_division_stage_plan_v1: {
        Args: {
          p_tournament_id: string;
          p_division_id: string;
          p_expected_revision: number;
          p_payload: Json;
        };
        Returns: Json;
      };
    };
    Enums: {
      stage_format: 'round_robin' | 'swiss' | 'single_elim' | 'double_elim' | 'group_double_elim';
      stage_status: 'draft' | 'active' | 'complete';
      match_status: 'pending' | 'playing' | 'done';
    };
    CompositeTypes: Record<never, never>;
  };
};

// ---------------------------------------------------------------------------
// Convenience aliases
//
// The same helpers the Supabase generator emits, so call sites read as
// `Tables<'matches'>` rather than the full index chain.
// ---------------------------------------------------------------------------

type PublicSchema = Database['public'];

export type Tables<T extends keyof PublicSchema['Tables']> =
  PublicSchema['Tables'][T]['Row'];

export type TablesInsert<T extends keyof PublicSchema['Tables']> =
  PublicSchema['Tables'][T]['Insert'];

export type TablesUpdate<T extends keyof PublicSchema['Tables']> =
  PublicSchema['Tables'][T]['Update'];

export type Enums<T extends keyof PublicSchema['Enums']> = PublicSchema['Enums'][T];
