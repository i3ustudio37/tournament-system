#!/usr/bin/env node
// Turns the shared TS/SQL case tables into SQL fragments for pgTAP.
//
// The psql inside the DB container cannot read JSON files on the host, so the
// cases travel as SQL: scripts/pgtap-rollback-run.sh concatenates a generated
// fragment in front of its test file:
//   FRAGMENT           -> supabase/tests/roster_and_units_test.sql
//   OCCUPANCY_FRAGMENT -> supabase/tests/division_schedule_batches_test.sql
//   RULES_SECTIONS_FRAGMENT -> supabase/tests/competition_rules_test.sql
//   SWISS_RULE_FRAGMENT -> supabase/tests/swiss_tiebreak_rule_test.sql
//   MANUAL_RANKING_FRAGMENT -> supabase/tests/manual_ranking_test.sql
// src/lib/text/cases-sql.test.ts, src/lib/stages/occupancy.test.ts and
// src/lib/engine/swiss-ranking.test.ts check
// that the committed fragments match the JSON, so editing a case without
// regenerating fails `npm test`.
//
//   node scripts/pgtap-cases-sql.mjs          write the fragments
//   node scripts/pgtap-cases-sql.mjs --check  exit 1 if one is stale
//
// Every non-ASCII or unsafe character is written as an E'' escape, so the
// fragment is plain ASCII and no invisible character can hide in it. Cases
// marked tsOnly (U+0000, which text and jsonb cannot store) are left out.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const DRAWS_CASES = 'src/lib/engine/draws.cases.json';
export const DRAWS_FRAGMENT = 'supabase/test-fixtures/draws_cases.sql';

export const PUBLIC_TEXT_CASES = 'src/lib/text/public-text.cases.json';
export const UNITS_CASES = 'src/lib/tournaments/tournament-units.cases.json';
export const FRAGMENT = 'supabase/test-fixtures/roster_and_units_cases.sql';
export const OCCUPANCY_CASES = 'src/lib/stages/occupancy.cases.json';
export const OCCUPANCY_FRAGMENT = 'supabase/test-fixtures/division_schedule_batches_cases.sql';
export const F3C_OCCUPANCY_FRAGMENT = 'supabase/test-fixtures/f3c_occupancy_cases.sql';
export const RULES_SECTIONS_CASES = 'src/lib/rules/sections.cases.json';
export const RULES_URL_CASES = 'src/lib/rules/registration-url.cases.json';
export const RULES_SECTIONS_FRAGMENT = 'supabase/test-fixtures/competition_rules_cases.sql';
export const SWISS_RULE_CASES = 'src/lib/engine/swiss-rule.cases.json';
export const SWISS_RULE_FRAGMENT = 'supabase/test-fixtures/swiss_tiebreak_rule_cases.sql';
export const MANUAL_RANKING_CASES = 'src/lib/engine/manual-ranking.cases.json';
export const MANUAL_RANKING_FRAGMENT = 'supabase/test-fixtures/manual_ranking_cases.sql';
const ORDER_RULE_CASES = 'src/lib/engine/tiebreak-order-rule.cases.json';
export const ORDER_RANK_CASES = 'src/lib/engine/tiebreak-order-rank.cases.json';
const ORDER_RULE_FRAGMENT = 'supabase/test-fixtures/tiebreak_order_rule_cases.sql';
export const ORDER_RANK_FRAGMENT = 'supabase/test-fixtures/tiebreak_order_rank_cases.sql';

/**
 * Expands the two shorthands the case tables use for big inputs:
 * {"repeat": s, "times": n} → s repeated n times, and
 * {"fill": v, "count": n} → an array of n copies of v.
 */
export function expandCaseValue(value) {
  if (Array.isArray(value)) return value.map(expandCaseValue);
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort().join(',');
    if (keys === 'repeat,times') return String(value.repeat).repeat(value.times);
    if (keys === 'count,fill') {
      return Array.from({ length: value.count }, () => expandCaseValue(value.fill));
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, expandCaseValue(inner)]),
    );
  }
  return value;
}

/** A PostgreSQL E'' literal containing only printable ASCII. */
export function sqlEscapeLiteral(text) {
  let body = '';
  for (const char of text) {
    const code = char.codePointAt(0);
    if (char === '\\') body += '\\\\';
    else if (char === "'") body += "\\'";
    else if (code >= 0x20 && code <= 0x7e) body += char;
    else if (code <= 0xffff) body += `\\u${code.toString(16).toUpperCase().padStart(4, '0')}`;
    else body += `\\U${code.toString(16).toUpperCase().padStart(8, '0')}`;
  }
  return `E'${body}'`;
}

function valuesBlock(rows) {
  return rows.map((row) => `  (${row.join(', ')})`).join(',\n');
}

export function renderCasesFixture(publicTextCases, unitsCases) {
  const textRows = publicTextCases.cases
    .filter((testCase) => !testCase.tsOnly)
    .map((testCase) => [
      sqlEscapeLiteral(testCase.label),
      sqlEscapeLiteral(expandCaseValue(testCase.text)),
      String(testCase.max),
      testCase.valid ? 'true' : 'false',
    ]);
  const unitRows = unitsCases.cases
    .filter((testCase) => !testCase.tsOnly)
    .map((testCase) => [
      sqlEscapeLiteral(testCase.label),
      `${sqlEscapeLiteral(JSON.stringify(expandCaseValue(testCase.units)))}::jsonb`,
      testCase.valid ? 'true' : 'false',
    ]);

  return [
    '-- GENERATED by scripts/pgtap-cases-sql.mjs from',
    `-- ${PUBLIC_TEXT_CASES} and ${UNITS_CASES}.`,
    '-- Do not edit by hand. Run it only through scripts/pgtap-rollback-run.sh,',
    '-- in front of supabase/tests/roster_and_units_test.sql.',
    '',
    'create temporary table public_text_cases (',
    '  label text not null,',
    '  input text not null,',
    '  max_length integer not null,',
    '  expected boolean not null',
    ') on commit drop;',
    '',
    'insert into public_text_cases (label, input, max_length, expected) values',
    `${valuesBlock(textRows)};`,
    '',
    'create temporary table tournament_units_cases (',
    '  label text not null,',
    '  input jsonb not null,',
    '  expected boolean not null',
    ') on commit drop;',
    '',
    'insert into tournament_units_cases (label, input, expected) values',
    `${valuesBlock(unitRows)};`,
    '',
  ].join('\n');
}

/** JSON text of a case's config: rawConfig verbatim, else config re-encoded. */
export function occupancyConfigText(testCase) {
  return testCase.rawConfig !== undefined ? testCase.rawConfig : JSON.stringify(testCase.config);
}

export function renderOccupancyFixture(occupancyCases) {
  const rows = occupancyCases.cases.map((testCase) => [
    sqlEscapeLiteral(testCase.label),
    `${sqlEscapeLiteral(occupancyConfigText(testCase))}::jsonb`,
    String(testCase.sql),
  ]);

  return [
    '-- GENERATED by scripts/pgtap-cases-sql.mjs from',
    `-- ${OCCUPANCY_CASES} (the "sql" expectations).`,
    '-- Do not edit by hand. Run it only through scripts/pgtap-rollback-run.sh,',
    '-- in front of supabase/tests/division_schedule_batches_test.sql.',
    '',
    'create temporary table occupancy_cases (',
    '  label text not null,',
    '  input jsonb not null,',
    '  expected integer not null',
    ') on commit drop;',
    '',
    'insert into occupancy_cases (label, input, expected) values',
    `${valuesBlock(rows)};`,
    '',
  ].join('\n');
}

export function renderF3cOccupancyFixture({ pairedCases, playCases }) {
  const pairRows = pairedCases.map(({ label, minutes, buffer, offset, court, team }) =>
    [sqlEscapeLiteral(label), minutes, buffer, offset, court, team].map(String));
  const playRows = playCases.map(({ label, config, expected }) =>
    [sqlEscapeLiteral(label), `${sqlEscapeLiteral(JSON.stringify(config))}::jsonb`, String(expected)]);
  return [
    '-- GENERATED by scripts/pgtap-cases-sql.mjs from src/lib/stages/occupancy.cases.json.',
    '-- Run before supabase/tests/f3c_schedule_transactions_test.sql.',
    '',
    'create temporary table f3c_occupancy_pairs (',
    '  label text, minutes integer, buffer integer, start_offset integer, court boolean, team boolean',
    ') on commit drop;',
    'insert into f3c_occupancy_pairs values',
    `${valuesBlock(pairRows)};`,
    '',
    'create temporary table f3c_play_minutes (label text, config jsonb, expected integer) on commit drop;',
    'insert into f3c_play_minutes values',
    `${valuesBlock(playRows)};`,
    '',
  ].join('\n');
}

/**
 * A SQL expression building the same jsonb value as `expandCaseValue(value)`,
 * but keeping the two shorthands as `repeat()` / `generate_series` so a
 * 256 KiB case stays a one-line fragment instead of megabytes of escapes.
 */
export function sqlJsonbExpression(value) {
  if (value === null) return `'null'::jsonb`;
  if (typeof value === 'boolean' || typeof value === 'number') return `'${JSON.stringify(value)}'::jsonb`;
  if (typeof value === 'string') return `pg_catalog.to_jsonb(${sqlEscapeLiteral(value)}::text)`;
  if (Array.isArray(value)) {
    if (value.length === 0) return `'[]'::jsonb`;
    // jsonb_build_array takes at most 100 arguments: concatenate chunks.
    const chunks = [];
    for (let index = 0; index < value.length; index += 100) {
      chunks.push(`pg_catalog.jsonb_build_array(${value.slice(index, index + 100).map(sqlJsonbExpression).join(', ')})`);
    }
    return chunks.length === 1 ? chunks[0] : `(${chunks.join(' || ')})`;
  }
  const keys = Object.keys(value).sort().join(',');
  if (keys === 'repeat,times') {
    return `pg_catalog.to_jsonb(pg_catalog.repeat(${sqlEscapeLiteral(String(value.repeat))}::text, ${Number(value.times)}))`;
  }
  if (keys === 'count,fill') {
    return `(select pg_catalog.jsonb_agg(${sqlJsonbExpression(value.fill)}) from pg_catalog.generate_series(1, ${Number(value.count)}))`;
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return `'{}'::jsonb`;
  return `pg_catalog.jsonb_build_object(${entries
    .map(([key, inner]) => `${sqlEscapeLiteral(key)}::text, ${sqlJsonbExpression(inner)}`)
    .join(', ')})`;
}

/** A registration-url case value: a string, or {prefix, repeat, times}. */
export function expandUrlCase(value) {
  if (typeof value === 'string') return value;
  return `${value.prefix ?? ''}${String(value.repeat).repeat(value.times)}`;
}

export function renderRulesSectionsFixture(sectionsCases, urlCases) {
  const rows = sectionsCases.cases
    .filter((testCase) => !testCase.tsOnly)
    .map((testCase) => [
      sqlEscapeLiteral(testCase.label),
      sqlJsonbExpression(testCase.sections),
      testCase.valid ? 'true' : 'false',
    ]);
  const urlRows = urlCases.cases.map((testCase) => [
    sqlEscapeLiteral(testCase.label),
    sqlEscapeLiteral(expandUrlCase(testCase.url)),
    testCase.valid ? 'true' : 'false',
  ]);

  return [
    '-- GENERATED by scripts/pgtap-cases-sql.mjs from',
    `-- ${RULES_SECTIONS_CASES} and ${RULES_URL_CASES}.`,
    '-- Do not edit by hand. Run it only through scripts/pgtap-rollback-run.sh,',
    '-- in front of supabase/tests/competition_rules_test.sql.',
    '',
    'create temporary table rules_sections_cases (',
    '  label text not null,',
    '  input jsonb not null,',
    '  expected boolean not null',
    ') on commit drop;',
    '',
    'insert into rules_sections_cases (label, input, expected) values',
    `${valuesBlock(rows)};`,
    '',
    `-- From ${RULES_URL_CASES}.`,
    'create temporary table rules_url_cases (',
    '  label text not null,',
    '  input text not null,',
    '  expected boolean not null',
    ') on commit drop;',
    '',
    'insert into rules_url_cases (label, input, expected) values',
    `${valuesBlock(urlRows)};`,
    '',
  ].join('\n');
}

export function renderSwissRuleFixture(swissCases) {
  const rows = swissCases.cases.map((testCase) => [
    sqlEscapeLiteral(testCase.label),
    sqlEscapeLiteral(testCase.value),
    testCase.valid ? 'true' : 'false',
  ]);
  const byeRows = (swissCases.byeCases ?? []).map((testCase) => [
    sqlEscapeLiteral(testCase.label),
    `${sqlEscapeLiteral(JSON.stringify(testCase))}::jsonb`,
  ]);

  return [
    '-- GENERATED by scripts/pgtap-cases-sql.mjs from',
    `-- ${SWISS_RULE_CASES}.`,
    '-- Do not edit by hand. Run it only through scripts/pgtap-rollback-run.sh,',
    '-- in front of supabase/tests/swiss_tiebreak_rule_test.sql.',
    '',
    'create temporary table swiss_rule_cases (',
    '  label text not null,',
    '  value text not null,',
    '  valid boolean not null',
    ') on commit drop;',
    '',
    'insert into swiss_rule_cases (label, value, valid) values',
    `${valuesBlock(rows)};`,
    '',
    'create temporary table swiss_bye_cases (label text not null, data jsonb not null) on commit drop;',
    ...(byeRows.length === 0 ? [] : [
      'insert into swiss_bye_cases (label, data) values',
      `${valuesBlock(byeRows)};`,
    ]),
    '',
  ].join('\n');
}

/**
 * Stable test UUIDs shared with draws_test.sql; only JSON values are mapped.
 * Preserve optional allowDraws and resolutions (including nested teamIds) so
 * SQL and TypeScript consume exactly the same rule, capability and tie records.
 */
export function renderDrawsFixture(cases) {
  const ids = Object.fromEntries(['a', 'b', 'c', 'd'].map((id, i) => [id, `f3100000-0000-4000-8000-${String(501 + i).padStart(12, '0')}`]));
  const mapIds = (value) => Array.isArray(value) ? value.map(mapIds)
    : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapIds(v)]))
      : typeof value === 'string' && ids[value] ? ids[value] : value;
  const rows = Object.entries(cases).flatMap(([kind, entries]) => entries.map((entry) => [
    sqlEscapeLiteral(kind), sqlEscapeLiteral(entry.label),
    `${sqlEscapeLiteral(JSON.stringify(mapIds(entry)))}::jsonb`,
  ]));
  return [
    '-- GENERATED by scripts/pgtap-cases-sql.mjs from', `-- ${DRAWS_CASES}.`,
    '-- Run only through scripts/pgtap-rollback-run.sh before draws_test.sql.', '',
    'create temporary table draws_cases (kind text not null, label text not null, data jsonb not null) on commit drop;',
    'insert into draws_cases (kind, label, data) values', `${valuesBlock(rows)};`, '',
  ].join('\n');
}

/**
 * G4: every manual-ranking case verbatim (team ids are already UUIDs), one row
 * per case, numbered in file order so the test can give each its own stage.
 */
export function renderManualRankingFixture(manualCases) {
  const rows = [...manualCases.cases, ...manualCases.swissByeRankingCases].map((testCase, index) => [
    String(index + 1),
    sqlEscapeLiteral(testCase.label),
    `${sqlEscapeLiteral(JSON.stringify(testCase))}::jsonb`,
  ]);
  return [
    '-- GENERATED by scripts/pgtap-cases-sql.mjs from',
    `-- ${MANUAL_RANKING_CASES}.`,
    '-- Do not edit by hand. Run it in front of manual_ranking_test.sql',
    '-- or score_advancement_correction_test.sql using the pgTAP runner.',
    '',
    'create temporary table manual_ranking_cases (',
    '  case_no integer primary key,',
    '  label text not null,',
    '  data jsonb not null',
    ') on commit drop;',
    '',
    'insert into manual_ranking_cases (case_no, label, data) values',
    `${valuesBlock(rows)};`,
    '',
  ].join('\n');
}

function renderOrderRuleFixture({ cases }) {
  const rows = cases.map(({ value, format, valid }) => [
    sqlEscapeLiteral(format),
    sqlJsonbExpression(value),
    valid ? 'true' : 'false',
  ]);
  return [
    `-- GENERATED by scripts/pgtap-cases-sql.mjs from ${ORDER_RULE_CASES}.`,
    'create temporary table tiebreak_order_rule_cases (format text, input jsonb, expected boolean) on commit drop;',
    'insert into tiebreak_order_rule_cases values',
    `${valuesBlock(rows)};`,
    '',
  ].join('\n');
}

export function renderOrderRankFixture({ cases }) {
  const rows = cases.map(({ label, rule, entries, matches, tieResolutions, expected,
    allowDraws = false, pointsToWin = 13, byeWinScore, byeLoseScore }) => {
    const format = rule.startsWith('rr-v1:') ? 'round_robin' : 'swiss';
    const config = {
      format, pointsToWin, tiebreakRule: rule,
      ...(byeWinScore === undefined ? {} : { byeWinScore }),
      ...(byeLoseScore === undefined ? {} : { byeLoseScore }),
      ...(format === 'round_robin' ? { allowDraws } : {}),
    };
    const data = { config, entries, matches, tieResolutions, expected };
    return [sqlEscapeLiteral(label), `${sqlEscapeLiteral(JSON.stringify(data))}::jsonb`];
  });
  return [
    `-- GENERATED by scripts/pgtap-cases-sql.mjs from ${ORDER_RANK_CASES}.`,
    'create temporary table tiebreak_order_rank_cases (label text, data jsonb) on commit drop;',
    'insert into tiebreak_order_rank_cases values',
    `${valuesBlock(rows)};`,
    '',
  ].join('\n');
}

async function readJson(relativePath) {
  return JSON.parse(await readFile(path.join(REPO_ROOT, relativePath), 'utf8'));
}

async function main(argv) {
  const outputs = [
    [DRAWS_FRAGMENT, renderDrawsFixture(await readJson(DRAWS_CASES))],
    [FRAGMENT, renderCasesFixture(await readJson(PUBLIC_TEXT_CASES), await readJson(UNITS_CASES))],
    [OCCUPANCY_FRAGMENT, renderOccupancyFixture(await readJson(OCCUPANCY_CASES))],
    [F3C_OCCUPANCY_FRAGMENT, renderF3cOccupancyFixture(await readJson(OCCUPANCY_CASES))],
    [
      RULES_SECTIONS_FRAGMENT,
      renderRulesSectionsFixture(await readJson(RULES_SECTIONS_CASES), await readJson(RULES_URL_CASES)),
    ],
    [SWISS_RULE_FRAGMENT, renderSwissRuleFixture(await readJson(SWISS_RULE_CASES))],
    [MANUAL_RANKING_FRAGMENT, renderManualRankingFixture(await readJson(MANUAL_RANKING_CASES))],
    [ORDER_RULE_FRAGMENT, renderOrderRuleFixture(await readJson(ORDER_RULE_CASES))],
    [ORDER_RANK_FRAGMENT, renderOrderRankFixture(await readJson(ORDER_RANK_CASES))],
  ];

  if (argv.includes('--check')) {
    let status = 0;
    for (const [relative, fragment] of outputs) {
      const current = await readFile(path.join(REPO_ROOT, relative), 'utf8').catch(() => '');
      if (current !== fragment) {
        process.stderr.write(`${relative} is stale; run node scripts/pgtap-cases-sql.mjs\n`);
        status = 1;
      }
    }
    return status;
  }

  for (const [relative, fragment] of outputs) {
    await writeFile(path.join(REPO_ROOT, relative), fragment);
    process.stdout.write(`wrote ${relative}\n`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
