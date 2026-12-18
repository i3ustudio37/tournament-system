#!/usr/bin/env bash
# M44 (G2) pgTAP, with M44 applied to the local DB. Rolled back.
set -euo pipefail
cd "$(dirname "$0")/../.."
bash scripts/pgtap-rollback-run.sh \
 supabase/tests/support/shared-local-db-prelude.sql \
 supabase/tests/group_confirmation_test.sql
