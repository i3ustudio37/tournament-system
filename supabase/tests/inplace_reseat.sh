#!/usr/bin/env bash
# M48 pgTAP, with 20261126090000_inplace_reseat.sql applied to the local DB.
# One transaction, always rolled back.
set -euo pipefail
cd "$(dirname "$0")/../.."
bash scripts/pgtap-rollback-run.sh \
 supabase/tests/support/shared-local-db-prelude.sql \
 supabase/tests/inplace_reseat_test.sql
