#!/usr/bin/env bash
# M42 pgTAP. The migration is re-runnable, so it is applied inside the runner's
# rolled-back transaction whether or not the local DB already has it.
set -euo pipefail
cd "$(dirname "$0")/../.."
bash scripts/pgtap-rollback-run.sh \
 supabase/tests/support/shared-local-db-prelude.sql \
 supabase/migrations/20261120090000_rename_tournament_slug.sql \
 supabase/tests/rename_tournament_slug_test.sql
