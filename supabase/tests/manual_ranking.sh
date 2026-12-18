#!/usr/bin/env bash
# G4 pgTAP, with 20261124090000_manual_group_ranking.sql applied to the local
# DB, behind the shared case fragment generated from
# src/lib/engine/manual-ranking.cases.json. Rolled back.
set -euo pipefail
cd "$(dirname "$0")/../.."
node scripts/pgtap-cases-sql.mjs --check
bash scripts/pgtap-rollback-run.sh \
 supabase/tests/support/shared-local-db-prelude.sql \
 supabase/test-fixtures/manual_ranking_cases.sql \
 supabase/tests/manual_ranking_test.sql
