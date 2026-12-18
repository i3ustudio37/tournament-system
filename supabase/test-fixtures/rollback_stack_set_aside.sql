-- Runner input for rollback rehearsals that stack the newer down scripts
-- (44-down-m10 -> this file -> 67-down-m9 -> 14-down-m8 [-> 19-down-m7]) before
-- an older one.
--
-- 67-down-m9 and 14-down-m8 refuse by design while data that only the newer
-- migrations understand exists. The shared local DB keeps such rows from
-- browser checks, so set them aside here. The runner always ends in ROLLBACK,
-- so nothing is lost. Never pass this file to a real database.
set session_replication_role = replica;

-- 67-down-m9: Swiss ranking rules and tie resolutions.
update public.stages
set config = config - 'tiebreakRule'
where format = 'swiss' and config ? 'tiebreakRule';
delete from public.stage_tie_resolutions;

-- 14-down-m8: competition rules and per-division rules details.
delete from public.tournament_rules;
update public.divisions
set team_cap = null,
    play_format = null,
    play_format_custom = null,
    target_distance_min = null,
    target_distance_max = null
where team_cap is not null
   or play_format is not null
   or play_format_custom is not null
   or target_distance_min is not null
   or target_distance_max is not null;

-- 19-down-m7: every stage ranking rule (only needed when 19-down-m7 is stacked
-- too; the M7 rehearsal itself sets these aside again for its own fixture).
update public.stages
set config = config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']
where config ?| array['tiebreakRule', 'crossGroupRule', 'finalRankingRule'];

set session_replication_role = origin;
