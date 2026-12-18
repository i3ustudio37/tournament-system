#!/usr/bin/env bash
set -euo pipefail
project=organizer_v2_throwaway
container="supabase_db_$project"
[[ "$(docker context show)" = colima || "$(docker context show)" = desktop-linux ]]
test -z "${DOCKER_HOST:-}${DOCKER_CONTEXT:-}"
grep -qx 'project_id = "organizer_v2_throwaway"' supabase/config.toml
grep -qx 'port = 55322' supabase/config.toml
[[ "$(docker inspect --type container --format '{{.Name}} {{.State.Running}} {{index .Config.Labels "com.supabase.cli.project"}} {{index .Config.Labels "com.supabase.cli.workdir"}}' "$container")" = "/$container true $project $PWD" ]]
[[ "$(docker port "$container" 5432/tcp | cut -d: -f2- | sort -u | tail -1)" = 55322 ]]

node --input-type=module -e '
  import { spawn } from "node:child_process";
  import { randomUUID } from "node:crypto";
  import { strict as assert } from "node:assert";
  const container = process.argv[1];
  const owner = randomUUID();
  const event = randomUUID();
  const quote = String.fromCharCode(39);
  const str = (s) => `${quote}${s}${quote}`;
  const digest = str("a".repeat(64));
  const slug = str(`l2-concurrency-${event}`);
  const e = str(event);
  const o = str(owner);
  function sql(query) {
    return new Promise((done, fail) => {
      const child = spawn("docker", ["exec", "-i", container, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres"]);
      let out = "";
      let error = "";
      child.stdout.on("data", (chunk) => { out += chunk; });
      child.stderr.on("data", (chunk) => { error += chunk; });
      child.once("error", fail);
      child.once("close", (status) => status === 0 ? done(out.trim()) : fail(new Error(error)));
      child.stdin.end(`set statement_timeout = ${str("10s")}; ${query}`);
    });
  }
  const reserve = (id) => `select public.reserve_tournament_intro_asset_v1(${e},${o},gen_random_uuid(),${str(id)});`;
  const count = () => sql(`select private.intro_asset_count(${e});`);
  const pass = (message) => console.log(`PASS ${message}`);
  try {
    await sql(`insert into auth.users(id) values (${o});
      insert into public.tournaments(id,owner_id,name,public_slug) values (${e},${o},${slug},${slug});
      select public.reserve_tournament_intro_asset_v1(${e},${o},gen_random_uuid(),gen_random_uuid()) from generate_series(1,19);`);
    const options = [randomUUID(), randomUUID()];
    const responses = (await Promise.all(options.map((id) => sql(reserve(id))))).map(JSON.parse);
    const won = responses.find((response) => response.assetId)?.assetId;
    assert(won);
    assert.equal(responses.filter((response) => response.code === "full").length, 1);
    assert.equal(await count(), "20");
    pass("19 to 20 slots under two simultaneous requests");

    const batch = str(randomUUID());
    const claim = `select public.claim_tournament_intro_asset_v1(${e},${o},${str(won)},${batch},${digest},${str("image/png")},7,1,1);`;
    const write = (await Promise.all([sql(claim), sql(claim)])).map(JSON.parse);
    assert.equal(write.filter((response) => response.result === "write").length, 1);
    assert.equal(write.filter((response) => response.code === "unavailable").length, 1);
    pass("only one concurrent write of a batch is admitted");

    await sql(`begin; set local role authenticated; select set_config(${str("request.jwt.claim.sub")},${o},true);
      select public.discard_tournament_intro_asset_v1(${e},${str(won)}); commit;`);
    const jobs = await Promise.all([0, 1].map(() => sql(`select row_to_json(j) from public.claim_tournament_intro_asset_deletes_v1() j where asset_id = ${str(won)};`)));
    const claimed = jobs.filter(Boolean).map(JSON.parse);
    assert.equal(claimed.length, 1);
    const confirm = `select public.confirm_tournament_intro_asset_delete_v1(${e},${str(won)},${str(claimed[0].claim_id)},${batch},true);`;
    assert.equal(await sql(confirm), "f");
    assert.equal(JSON.parse(await sql(reserve(randomUUID()))).code, "full");
    assert.equal(await count(), "20");
    pass("competing cleanup workers cannot free an uncertain slot");

    const report = `select public.report_tournament_intro_asset_write_v1(${e},${str(won)},${batch},${digest},${str("committed")});`;
    assert.equal(await sql(report), "t");
    const finalize = `select public.finalize_tournament_intro_asset_v1(${e},${o},${str(won)},${batch},${digest});`;
    assert.equal(JSON.parse(await sql(finalize)).code, "unavailable");
    assert.equal(await sql(confirm), "t");
    assert.equal(await count(), "19");
    assert.equal(JSON.parse(await sql(reserve(randomUUID()))).count, 20);
    pass("terminal late write remains canceled and frees its slot only after trusted deletion");
  } finally {
    // All objects in this SQL-only fixture are simulated. No Storage API writes occur.
    await sql(`delete from auth.users where id=${o}; delete from public.tournament_intro_asset_deletes where tournament_id=${e};`);
  }
' "$container"
