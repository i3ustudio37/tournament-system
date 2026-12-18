#!/usr/bin/env bash
# M47 pgTAP, with 20261125090000_void_match_result.sql applied to the local
# DB. One transaction, always rolled back.
set -euo pipefail
cd "$(dirname "$0")/../.."
bash scripts/pgtap-rollback-run.sh \
 supabase/tests/support/shared-local-db-prelude.sql \
 supabase/tests/void_match_result_test.sql
