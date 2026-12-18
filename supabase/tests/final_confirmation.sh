#!/usr/bin/env bash
# M46 (G5) pgTAP, with M44 and M46 applied to the local DB. Rolled back.
set -euo pipefail
cd "$(dirname "$0")/../.."
bash scripts/pgtap-rollback-run.sh \
 supabase/tests/support/shared-local-db-prelude.sql \
 supabase/tests/final_confirmation_test.sql
