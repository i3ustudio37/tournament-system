#!/usr/bin/env bash

# Build the full fixture and parity graph while unpublished, then mark it
# published before score RPC races. Published settings RPCs must reject, and
# authenticated direct match writes must stay closed by the S11a-2 ACL.

set -u -o pipefail

readonly owner_id='00000000-0000-4000-8000-00000000ac01'
readonly tournament_id='10000000-0000-4000-8000-00000000ac01'
readonly division_id='20000000-0000-4000-8000-00000000ac01'
readonly stage_id='50000000-0000-4000-8000-00000000ac01'
readonly match_id='70000000-0000-4000-8000-00000000ac01'
readonly email='atomic-score-concurrency@example.test'
readonly slug='atomic-score-concurrency'
service_probe_granted=0

fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }

script_dir="$(CDPATH= cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(CDPATH= cd -P -- "$script_dir/../.." && pwd)"
[[ -f "$repo_root/supabase/config.toml" ]] || fail 'supabase/config.toml is missing'
project_id="$(awk -F '"' '/^[[:space:]]*project_id[[:space:]]*=/{print $2; exit}' "$repo_root/supabase/config.toml")"
[[ "$project_id" =~ ^[A-Za-z0-9_]+$ ]] || fail 'invalid project_id'
docker_bin="$(command -v docker)" || fail 'docker is unavailable'
db_container="$($docker_bin ps --format '{{.Names}}' | awk -v n="supabase_db_${project_id}" '$0==n{print; exit}')"
[[ "$db_container" == "supabase_db_${project_id}" ]] || fail 'local Supabase database container is not running'
tmp_dir="$(mktemp -d /tmp/stm-atomic-score.XXXXXX)" || fail 'cannot create temp directory'
[[ "$tmp_dir" =~ ^/tmp/stm-atomic-score\.[A-Za-z0-9]{6}$ ]] || fail 'unexpected temp path'

run_psql() {
  "$docker_bin" exec -i "$db_container" psql -X --no-password -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM HUP
  if [[ "$service_probe_granted" == '1' ]]; then
    run_psql -c 'revoke select (id), update (score_a) on public.matches from service_role' \
      >/dev/null 2>&1 || status=1
    service_probe_granted=0
  fi
  run_psql >/dev/null 2>&1 <<SQL
select pg_catalog.pg_terminate_backend(pid)
from pg_catalog.pg_stat_activity
where application_name like 'stm_atomic_score_%' and pid <> pg_catalog.pg_backend_pid();
set session_replication_role = replica;
update public.tournaments
set is_public = false, published_at = null
where id = '$tournament_id' and public_slug = '$slug';
set session_replication_role = origin;
delete from public.tournaments where id='$tournament_id' and public_slug='$slug';
delete from auth.users where id='$owner_id' and email='$email';
SQL
  if [[ "$tmp_dir" =~ ^/tmp/stm-atomic-score\.[A-Za-z0-9]{6}$ ]]; then rm -rf -- "$tmp_dir"; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

run_psql <<SQL
insert into auth.users(id,email) values('$owner_id','$email');
insert into public.tournaments(id,owner_id,name,public_slug)
values('$tournament_id','$owner_id','Atomic concurrency','$slug');
insert into public.divisions(id,tournament_id,name,division_order)
values('$division_id','$tournament_id','Open',1);
insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute,breaks)
values('30000000-0000-4000-8000-00000000ac01','$tournament_id','2026-08-30',1,540,1080,'[]');
insert into public.teams(id,tournament_id,division_id,name,team_no) values
('60000000-0000-4000-8000-00000000ac01','$tournament_id','$division_id','A',1),
('60000000-0000-4000-8000-00000000ac02','$tournament_id','$division_id','B',2);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
values('$stage_id','$tournament_id','$division_id',1,'RR','round_robin',
'{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.matches(
 id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,court_no,scheduled_at
) values(
 '$match_id','$tournament_id','$division_id','$stage_id','rr:g1:r1:m1',1,
 '60000000-0000-4000-8000-00000000ac01','60000000-0000-4000-8000-00000000ac02',1,'2026-08-30 09:00+08');
SQL

# Full supported-domain graph parity.  This is a deliberately independent,
# dependency-free JavaScript port of the frozen v1 engine shape, embedded in
# this manifest-owned harness so no shared fixture file or package install is
# needed.  It keeps the default-scope 2..256 sweep for single elimination and
# all three double-elimination grand-final modes, then adds scope 4/8 cases at
# 4, 5, 8, 11, 16, and 256 entrants.  Each case compares the complete canonical
# key set and every winner/loser feed side; malformed/high-component and
# state/outcome behavior remain covered by pgTAP.
node >"$tmp_dir/parity.sql" <<'NODE'
const tid = '10000000-0000-4000-8000-00000000ac01';
const did = '20000000-0000-4000-8000-00000000ac01';
const sid = '51000000-0000-4000-8000-00000000ac01';
const q = (v) => `'${String(v).replaceAll("'", "''")}'`;
const teamId = (n) => `61000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const seedOrder = (size) => {
  let order = [1];
  while (order.length < size) {
    const next = [], n = order.length * 2;
    for (const seed of order) next.push(seed, n + 1 - seed);
    order = next;
  }
  return order;
};
const nextPower = (n) => { let size = 1; while (size < n) size *= 2; return size; };
const buildWinners = (count, prefix) => {
  const size = nextPower(count), rounds = Math.log2(size), matches = [];
  const positions = seedOrder(size).map((seed) =>
    seed <= count ? { kind: 'team', id: teamId(seed) } : { kind: 'bye' });
  for (let i = 0; i < size / 2; i++) matches.push({
    key: `${prefix}:r1:m${i + 1}`, a: positions[i * 2], b: positions[i * 2 + 1]
  });
  for (let r = 2; r <= rounds; r++) for (let i = 0; i < size / 2 ** r; i++) matches.push({
    key: `${prefix}:r${r}:m${i + 1}`,
    a: { kind: 'winner_of', from: `${prefix}:r${r - 1}:m${i * 2 + 1}` },
    b: { kind: 'winner_of', from: `${prefix}:r${r - 1}:m${i * 2 + 2}` }
  });
  return { matches, rounds, size };
};
const prune = (matches) => {
  const byKey = new Map(matches.map((m) => [m.key, m]));
  const winners = new Map(), losers = new Map();
  const empty = (slot) => {
    if (slot.kind === 'team') return false;
    if (slot.kind === 'bye') return true;
    const source = byKey.get(slot.from);
    return !source || (slot.kind === 'winner_of' ? !pw(source) : !pl(source));
  };
  const pw = (m) => {
    if (winners.has(m.key)) return winners.get(m.key);
    winners.set(m.key, true);
    const value = !empty(m.a) || !empty(m.b);
    winners.set(m.key, value); return value;
  };
  const pl = (m) => {
    if (losers.has(m.key)) return losers.get(m.key);
    losers.set(m.key, false);
    const value = !empty(m.a) && !empty(m.b);
    losers.set(m.key, value); return value;
  };
  return matches.filter((m) => !empty(m.a) || !empty(m.b)).map((m) => ({
    ...m,
    a: empty(m.a) ? { kind: 'bye' } : m.a,
    b: empty(m.b) ? { kind: 'bye' } : m.b
  }));
};
const applyGlobalRounds = (matches) => {
  const byKey = new Map(matches.map((m) => [m.key, m])), depths = new Map();
  const resolve = (match, seen = new Set()) => {
    if (depths.has(match.key)) return depths.get(match.key);
    if (seen.has(match.key)) throw new Error(`cyclic bracket dependency at ${match.key}`);
    seen.add(match.key);
    let depth = 1;
    for (const slot of [match.a, match.b]) {
      if (slot.kind !== 'winner_of' && slot.kind !== 'loser_of') continue;
      const source = byKey.get(slot.from);
      if (!source) throw new Error(`${match.key} references unknown match ${slot.from}`);
      depth = Math.max(depth, resolve(source, seen) + 1);
    }
    seen.delete(match.key);
    depths.set(match.key, depth);
    return depth;
  };
  return matches.map((match) => ({ ...match, round: resolve(match) }));
};
const placementPath = (championship, scope, isDouble) => {
  if (scope === 2) return [];
  const maxRound = Math.max(...championship.map((m) => m.round));
  const frontier = championship
    .filter((m) => (isDouble ? m.key.startsWith('de:lb:') : m.key.startsWith('se:') && m.round < maxRound))
    .filter((m) => m.a.kind !== 'bye' && m.b.kind !== 'bye')
    .sort((a, b) => b.round - a.round || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  if (frontier.length < (scope === 8 ? 6 : 2)) return [];
  const loser = (match) => ({ kind: 'loser_of', from: match.key });
  const matches = [{ key: 'pl:p3-4', a: loser(frontier[0]), b: loser(frontier[1]) }];
  if (scope === 8) matches.push(
    { key: 'pl:p5-8:s1', a: loser(frontier[2]), b: loser(frontier[5]) },
    { key: 'pl:p5-8:s2', a: loser(frontier[3]), b: loser(frontier[4]) },
    { key: 'pl:p5-6', a: { kind: 'winner_of', from: 'pl:p5-8:s1' }, b: { kind: 'winner_of', from: 'pl:p5-8:s2' } },
    { key: 'pl:p7-8', a: { kind: 'loser_of', from: 'pl:p5-8:s1' }, b: { kind: 'loser_of', from: 'pl:p5-8:s2' } }
  );
  return matches;
};
const single = (count, scope) => {
  const championship = applyGlobalRounds(prune(buildWinners(count, 'se').matches));
  return applyGlobalRounds(prune([...championship, ...placementPath(championship, scope, false)]));
};
const double = (count, mode, scope) => {
  const built = buildWinners(count, 'de:wb'), losers = [];
  const wb = (r, i) => `de:wb:r${r}:m${i}`;
  const lb = (r, i) => `de:lb:r${r}:m${i}`;
  if (built.rounds >= 2) {
    for (let i = 1; i <= built.size / 4; i++) losers.push({
      key: lb(1, i), side: 'losers',
      a: { kind: 'loser_of', from: wb(1, i * 2 - 1) },
      b: { kind: 'loser_of', from: wb(1, i * 2) }
    });
    for (let i = 1; i <= built.rounds - 1; i++) {
      const minor = 2 * i, countInRound = built.size / 2 ** (i + 1);
      for (let j = 1; j <= countInRound; j++) losers.push({
        key: lb(minor, j), side: 'losers',
        a: { kind: 'winner_of', from: lb(minor - 1, j) },
        b: { kind: 'loser_of', from: wb(i + 1, countInRound + 1 - j) }
      });
      if (i > built.rounds - 2) continue;
      for (let j = 1; j <= countInRound / 2; j++) losers.push({
        key: lb(minor + 1, j), side: 'losers',
        a: { kind: 'winner_of', from: lb(minor, j * 2 - 1) },
        b: { kind: 'winner_of', from: lb(minor, j * 2) }
      });
    }
  }
  const finals = [], lbFinal = built.rounds >= 2 ? 2 * (built.rounds - 1) : 0;
  if (mode !== 'none' && lbFinal > 0) {
    finals.push({ key: 'de:gf:1',
      a: { kind: 'winner_of', from: wb(built.rounds, 1) },
      b: { kind: 'winner_of', from: lb(lbFinal, 1) } });
    if (mode === 'reset') finals.push({ key: 'de:gf:2', conditional: true,
      a: { kind: 'winner_of', from: 'de:gf:1' },
      b: { kind: 'loser_of', from: 'de:gf:1' } });
  }
  const championship = applyGlobalRounds(prune([
    ...built.matches.map((match) => ({ ...match, side: 'winners' })),
    ...losers,
    ...finals
  ]));
  for (const match of championship.filter((m) =>
    m.key.startsWith('de:lb:') && m.a.kind !== 'bye' && m.b.kind !== 'bye')) {
    const keyRound = Number(/^de:lb:r(\d+):/.exec(match.key)[1]);
    if (match.round !== keyRound + 1) {
      throw new Error(`unexpected losers depth at ${match.key}: ${match.round}`);
    }
  }
  return applyGlobalRounds(prune([
    ...championship,
    ...placementPath(championship, scope, true)
  ]));
};
const feedMap = (matches) => {
  const present = new Set(matches.map((m) => m.key)), feeds = {};
  for (const m of matches) {
    const one = (slot) =>
      (slot.kind === 'winner_of' || slot.kind === 'loser_of') && present.has(slot.from)
        ? { from: slot.from, kind: slot.kind === 'winner_of' ? 'winner' : 'loser' }
        : null;
    const a = one(m.a), b = one(m.b);
    if (a || b) feeds[m.key] = { a, b };
  }
  return feeds;
};
const json = (v) => q(JSON.stringify(v));
console.log("set statement_timeout='5s';");
console.log("insert into public.teams(id,tournament_id,division_id,name,team_no) values");
console.log(Array.from({ length: 256 }, (_, i) =>
  `(${q(teamId(i + 1))},${q(tid)},${q(did)},${q(`Parity ${i + 1}`)},${1000 + i + 1})`).join(',\n') + ';');
let cases = 0;
const formats = [['single_elim', null], ['double_elim', 'none'], ['double_elim', 'single'], ['double_elim', 'reset']];
const parityCases = [];
for (let count = 2; count <= 256; count++) parityCases.push([count, undefined]);
for (const count of [4, 5, 8, 11, 16, 256]) {
  parityCases.push([count, 4]);
  if (count >= 8) parityCases.push([count, 8]);
}
for (const [count, placementScope] of parityCases) {
  for (const [format, mode] of formats) {
    const scope = placementScope ?? 2;
    const matches = format === 'single_elim' ? single(count, scope) : double(count, mode, scope);
    const config = { format, pointsToWin: 13, time: { mode: 'timed', minutes: 30, bufferMinutes: 5 }, ...(mode ? { grandFinal: mode } : {}), ...(placementScope ? { placementScope } : {}) };
    console.log(`insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values(${q(sid)},${q(tid)},${q(did)},99,${q(`Parity ${count} ${format} ${mode ?? ''}`)},${q(format)},${json(config)}::jsonb);`);
    console.log('insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,court_no,scheduled_at,conditional) values');
    console.log(matches.map((m) => {
      const a = m.a.kind === 'team' ? q(m.a.id) : 'null';
      const b = m.b.kind === 'team' ? q(m.b.id) : 'null';
      const walkover = m.a.kind === 'bye' || m.b.kind === 'bye';
      return `(${q(tid)},${q(did)},${q(sid)},${q(m.key)},1,${a},${b},${walkover ? 'null' : '1'},${walkover ? 'null' : q('2026-08-30 12:00+08')},${m.conditional ? 'true' : 'false'})`;
    }).join(',\n') + ';');
    const expected = { ok: true, feeds: feedMap(matches) };
    console.log(`do $case$ begin if private.atomic_score_graph_v1(${q(sid)}) is distinct from ${json(expected)}::jsonb then raise exception 'parity mismatch: entrants=${count} format=${format} mode=${mode ?? 'n/a'} placementScope=${placementScope ?? 'default'}'; end if; end $case$;`);
    // Fixture churn only: S9a refuses deleting a scheduled stage, so remove the
    // case's matches first and bypass the stage-delete guard for this cleanup.
    console.log(`set session_replication_role = replica; delete from public.matches where stage_id=${q(sid)}; delete from public.stages where id=${q(sid)}; set session_replication_role = origin;`);
    cases++;
  }
}
console.log(`select 'PARITY_OK cases=${cases}';`);
NODE
run_psql <"$tmp_dir/parity.sql" >"$tmp_dir/parity.out" 2>"$tmp_dir/parity.err" \
  || fail "full-domain parity failed: $(tail -20 "$tmp_dir/parity.err" | tr '\n' ' ')"
grep -q 'PARITY_OK cases=1060' "$tmp_dir/parity.out" \
  || fail 'default-domain and targeted placement parity did not complete all 1060 cases'

# The fixture is complete. This postgres-only transition models publication
# without running publishing validations against the synthetic parity rows.
run_psql <<SQL
set session_replication_role = replica;
update public.tournaments
set published_at = pg_catalog.now(), is_public = true
where id = '$tournament_id';
set session_replication_role = origin;
SQL

revision="$(run_psql -Atc "select schedule_revision from public.tournaments where id='$tournament_id'")"
[[ "$revision" =~ ^[0-9]+$ ]] || fail 'cannot read fixture revision'

payload="$(run_psql -Atc "select jsonb_build_object('version',1,'target',jsonb_build_object('expected',jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status),'next',jsonb_build_object('score_a',13,'score_b',7,'end_scores',null,'status','done'))) from public.matches where id='$match_id'")"
[[ "$payload" == *'"version": 1'* ]] || fail 'cannot build fixture payload'

# A applies and holds the transaction lock; B has the same token and must wait,
# then return stale after A commits.  Both client processes are reaped below.
run_psql >"$tmp_dir/a.out" 2>"$tmp_dir/a.err" <<SQL &
set application_name='stm_atomic_score_A';
begin;
set local statement_timeout='20s';
select set_config('request.jwt.claim.sub','$owner_id',true);
select set_config('request.jwt.claims','{"sub":"$owner_id","role":"authenticated"}',true);
set local role authenticated;
select public.correct_match_score_v1('$tournament_id',$revision,'$payload'::jsonb);
select pg_catalog.pg_sleep(3);
commit;
SQL
a_pid=$!
sleep 1
run_psql >"$tmp_dir/b.out" 2>"$tmp_dir/b.err" <<SQL &
set application_name='stm_atomic_score_B';
begin;
set local statement_timeout='20s';
select set_config('request.jwt.claim.sub','$owner_id',true);
select set_config('request.jwt.claims','{"sub":"$owner_id","role":"authenticated"}',true);
set local role authenticated;
select public.correct_match_score_v1('$tournament_id',$revision,'$payload'::jsonb);
commit;
SQL
b_pid=$!
wait "$a_pid" || fail "session A failed: $(tr '\n' ' ' <"$tmp_dir/a.err")"
wait "$b_pid" || fail "session B failed: $(tr '\n' ' ' <"$tmp_dir/b.err")"
grep -q '"code": "applied"' "$tmp_dir/a.out" || fail 'session A did not apply'
grep -q '"code": "stale_revision"' "$tmp_dir/b.out" || fail 'session B was not stale after waiting'
final_revision="$(run_psql -Atc "select schedule_revision from public.tournaments where id='$tournament_id'")"
[[ "$final_revision" == "$((revision + 1))" ]] || fail 'two corrections changed revision by more than one'
final_match_state="$(run_psql -Atc "select pg_catalog.concat_ws('|', status::text, score_a, score_b) from public.matches where id='$match_id'")"
[[ "$final_match_state" == 'done|13|7' ]] || fail "score race left an unexpected match state: $final_match_state"

# A published score correction and an event-day resource RPC contend for the
# same lock. The correction commits; the resource RPC then rejects the
# published tournament and cannot partially change the event day.
revision="$final_revision"
payload="$(run_psql -Atc "select jsonb_build_object('version',1,'target',jsonb_build_object('expected',jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'status',status),'next',jsonb_build_object('score_a',13,'score_b',6,'end_scores',null,'status','done'))) from public.matches where id='$match_id'")"
run_psql >"$tmp_dir/correction.out" 2>"$tmp_dir/correction.err" <<SQL &
set application_name='stm_atomic_score_correction';
begin;
set local statement_timeout='20s';
select set_config('request.jwt.claim.sub','$owner_id',true);
select set_config('request.jwt.claims','{"sub":"$owner_id","role":"authenticated"}',true);
set local role authenticated;
select public.correct_match_score_v1('$tournament_id',$revision,'$payload'::jsonb);
select pg_catalog.pg_sleep(3);
commit;
SQL
correction_pid=$!
sleep 1
run_psql >"$tmp_dir/resource.out" 2>"$tmp_dir/resource.err" <<SQL &
set application_name='stm_atomic_score_resource';
begin;
set local statement_timeout='20s';
select set_config('request.jwt.claim.sub','$owner_id',true);
select set_config('request.jwt.claims','{"sub":"$owner_id","role":"authenticated"}',true);
set local role authenticated;
select public.edit_event_day(
  '$tournament_id','30000000-0000-4000-8000-00000000ac01',$revision,550,1080,'[]'::jsonb);
commit;
SQL
resource_pid=$!
observed_resource_wait=0
for _attempt in {1..15}; do
  wait_state="$(run_psql -Atc "select coalesce(wait_event_type||':'||wait_event,'') from pg_catalog.pg_stat_activity where application_name='stm_atomic_score_resource' and state='active'")"
  if [[ "$wait_state" == 'Lock:advisory' ]]; then
    observed_resource_wait=1
    break
  fi
  sleep 0.1
done
[[ "$observed_resource_wait" == '1' ]] \
  || fail 'resource RPC was not observed waiting on the score correction lock'
wait "$correction_pid" || fail "correction session failed: $(tr '\n' ' ' <"$tmp_dir/correction.err")"
resource_status=0
wait "$resource_pid" || resource_status=$?
grep -q '"code": "applied"' "$tmp_dir/correction.out" || fail 'correction did not apply against resource race'
[[ "$resource_status" != '0' ]] || fail 'resource RPC unexpectedly modified a published event day'
grep -q 'tournament_published' "$tmp_dir/resource.err" || fail 'resource RPC did not reject the published tournament'
[[ "$(run_psql -Atc "select start_minute from public.event_days where id='30000000-0000-4000-8000-00000000ac01'")" == '540' ]] \
  || fail 'rejected resource RPC partially changed the event day'
final_revision="$(run_psql -Atc "select schedule_revision from public.tournaments where id='$tournament_id'")"
[[ "$final_revision" == "$((revision + 1))" ]] || fail 'correction/resource race changed revision incorrectly'
final_match_state="$(run_psql -Atc "select pg_catalog.concat_ws('|', status::text, score_a, score_b) from public.matches where id='$match_id'")"
[[ "$final_match_state" == 'done|13|6' ]] || fail "correction/resource race left an unexpected match state: $final_match_state"

# S11a-2 removes authenticated direct match writes. Verify that an owner cannot
# bypass correct_match_score_v1 even while the tournament lock is held. A
# service-role/BYPASSRLS write reaches the trigger's try-lock path and must fail
# fast while that same lock is still held.
direct_revision="$final_revision"
run_psql >"$tmp_dir/lock.out" 2>"$tmp_dir/lock.err" <<SQL &
set application_name='stm_atomic_score_lock';
begin;
select set_config('request.jwt.claim.sub','$owner_id',true);
select set_config('request.jwt.claims','{"sub":"$owner_id","role":"authenticated"}',true);
set local role authenticated;
select private.lock_owned_tournament('$tournament_id');
select pg_catalog.pg_sleep(8);
rollback;
SQL
lock_pid=$!
sleep 1
direct_status=0
run_psql >"$tmp_dir/direct.out" 2>"$tmp_dir/direct.err" <<SQL &
set application_name='stm_atomic_score_direct';
set statement_timeout='20s';
select set_config('request.jwt.claim.sub','$owner_id',false);
select set_config('request.jwt.claims','{"sub":"$owner_id","role":"authenticated"}',false);
set role authenticated;
update public.matches set score_a=12 where id='$match_id';
SQL
direct_pid=$!
wait "$direct_pid" || direct_status=$?
[[ "$direct_status" != '0' ]] || fail 'authenticated direct match update unexpectedly succeeded'
grep -Eq 'permission denied for table matches|permission denied for relation matches' "$tmp_dir/direct.err" \
  || fail "authenticated direct match update lacked ACL denial evidence: $(tr '\n' ' ' <"$tmp_dir/direct.err")"

# This local probe requires a closed 0:0 ACL before adding two temporary column
# grants. Production table DML cannot be inferred from the public RPC ACL test:
# the 2026-09-06 catalog observed service_role SELECT/INSERT/UPDATE on all 13
# protected columns. Cleanup always revokes this probe's two temporary grants.
service_acl="$(run_psql -Atc "select has_column_privilege('service_role','public.matches','id','SELECT')::int||':'||has_column_privilege('service_role','public.matches','score_a','UPDATE')::int")"
[[ "$service_acl" == '0:0' ]] || fail 'service_role matches ACL precondition is not closed'
run_psql -c 'grant select (id), update (score_a) on public.matches to service_role' \
  >/dev/null || fail 'cannot install the bounded local service_role trigger probe'
service_probe_granted=1
service_started=$SECONDS
service_status=0
run_psql >"$tmp_dir/service.out" 2>"$tmp_dir/service.err" <<SQL || service_status=$?
set application_name='stm_atomic_score_service';
set statement_timeout='5s';
set role service_role;
update public.matches set score_a=11 where id='$match_id';
SQL
service_elapsed=$((SECONDS - service_started))
run_psql -c 'revoke select (id), update (score_a) on public.matches from service_role' \
  >/dev/null || fail 'cannot restore the closed service_role matches ACL'
service_probe_granted=0
service_error="$(tr '\n' ' ' <"$tmp_dir/service.err" | sed 's/[[:space:]][[:space:]]*/ /g' | cut -c1-500)"
[[ "$service_status" != '0' ]] \
  || fail 'service-role trigger probe crossed the held owner lock'
[[ "$service_elapsed" -lt 4 ]] \
  || fail "service-role trigger probe was not fail-fast (elapsed=${service_elapsed}s; stderr=${service_error})"
grep -Eq 'tournament schedule is being changed concurrently|SQLSTATE[ =:]40001|SQL state: 40001' "$tmp_dir/service.err" \
  || fail "service-role trigger probe lacked concurrency evidence (elapsed=${service_elapsed}s; stderr=${service_error})"
wait "$lock_pid" || fail 'owner lock session failed'
[[ "$(run_psql -Atc "select pg_catalog.concat_ws('|', status::text, score_a, score_b) from public.matches where id='$match_id'")" == 'done|13|6' ]] \
  || fail 'rejected authenticated direct write changed the match state'
final_revision="$(run_psql -Atc "select schedule_revision from public.tournaments where id='$tournament_id'")"
[[ "$final_revision" == "$direct_revision" ]] \
  || fail 'rejected authenticated direct write changed the tournament revision'

printf '%s\n' \
  'A applied and held the transaction advisory lock' \
  '2..256 default plus targeted 4/8 placement key/feed parity passed' \
  'B waited and returned stale_revision' \
  'final revision advanced exactly once' \
  'resource RPC waited, rejected the published tournament, and left its row unchanged' \
  'authenticated direct match write was denied and left match state and revision unchanged' \
  'service_role writer failed fast' \
  'PASS'
