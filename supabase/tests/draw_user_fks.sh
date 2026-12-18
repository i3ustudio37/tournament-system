#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
bash scripts/pgtap-rollback-run.sh supabase/tests/support/shared-local-db-prelude.sql  supabase/tests/support/draw-user-fks-fixture.sql supabase/tests/draw_user_fks_test.sql
