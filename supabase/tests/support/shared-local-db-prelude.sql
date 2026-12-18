-- pgTAP prelude for the shared local database. Pass it as the FIRST argument
-- of scripts/pgtap-rollback-run.sh. Everything here runs inside the runner's
-- transaction, which always ends in ROLLBACK, so no local data is changed.
--
-- Why: manual runs leave rows behind. Whole-table assertions in
-- match_calls_test.sql assume an empty match_calls, and the M26 down data
-- guard refuses when a match already has more than one match_result row.
create extension if not exists pgtap with schema extensions;
set local session_replication_role=replica;
delete from public.match_calls;
delete from public.push_outbox;
set local session_replication_role=origin;
