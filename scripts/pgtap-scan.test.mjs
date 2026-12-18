import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { buildPayload, checkSql, isTestFile, scanSql } from './pgtap-scan.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const TESTS_DIR = path.join(REPO_ROOT, 'supabase/tests');

const plain = (sql) => checkSql(sql, { test: false });
const asTest = (sql) => checkSql(sql, { test: true });

test('nested dollar quotes with different tags stay one quote', () => {
  const sql = "select throws_ok($q$do $do$ begin\n  update t set a = 1;\n  commit;\nend $do$$q$, 'x');\n";
  const result = plain(sql);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(scanSql(sql).statements.length, 1);
});

test('a top-level commit after a tagged quote that contains $$ is rejected', () => {
  const sql = 'select $a$ text with $$ inside; commit; $a$;\ncommit;\n';
  const result = plain(sql);
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /transaction control at top level: commit/);
  assert.equal(result.errors.length, 1);
});

test('commit inside strings, identifiers and comments is not top level', () => {
  const sql = [
    "select 'commit; rollback;';",
    "select E'it\\'s; commit;';",
    "select 'it''s; commit;';",
    'select 1 as "commit;end";',
    '-- commit;',
    '/* outer /* nested commit; */ still comment; rollback; */ select 2;',
    'do $$ begin perform 1; end $$;',
  ].join('\n');
  const result = plain(sql);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

for (const statement of ['commit;', 'end;', 'abort;', 'begin;', 'start transaction;', 'rollback;', 'COMMIT AND CHAIN;', 'rollback prepared \'x\';', "prepare transaction 'x';", 'begin work;']) {
  test(`top-level "${statement}" is rejected`, () => {
    const result = plain(`select 1;\n${statement}\nselect 2;\n`);
    assert.equal(result.ok, false);
    assert.match(result.errors[0].message, /transaction control/);
    assert.equal(result.errors[0].line, 2);
  });
}

for (const statement of ['savepoint s1;', 'rollback to savepoint s1;', 'rollback to s1;', 'release savepoint s1;', 'prepare q as select 1;']) {
  test(`top-level "${statement}" is allowed`, () => {
    assert.equal(plain(`select 1;\n${statement}\n`).ok, true);
  });
}

test('psql backslash commands at top level are rejected', () => {
  for (const meta of ['\\gexec', '\\i other.sql', '\\! ls', '\\c postgres', 'select 1 \\gset']) {
    const result = plain(`select 1;\n${meta}\n`);
    assert.equal(result.ok, false, meta);
    assert.match(result.errors[0].message, /backslash/);
  }
});

test('backslashes inside quotes are not commands', () => {
  assert.equal(plain("select E'\\\\gexec', $$\\i x$$, '\\c';\n").ok, true);
});

test('unterminated constructs fail closed', () => {
  for (const sql of ["select 'abc;", 'select $x$ abc;', 'select /* abc;', 'select "abc;']) {
    const result = plain(sql);
    assert.equal(result.ok, false, sql);
    assert.match(result.errors[0].message, /unterminated/);
  }
});

test('positional parameters and identifiers with $ are not dollar quotes', () => {
  assert.equal(plain('prepare p(int) as select $1;\nselect a$b$ from t;\ncommit;\n').ok, false);
  const ok = plain('prepare p(int) as select $1;\nselect 1 as a$b$c;\n');
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
});

test('test files must open with begin and close with rollback, which are stripped', () => {
  const result = asTest('-- header\nbegin;\nselect plan(1);\nselect ok(true);\nrollback;\n');
  assert.equal(result.ok, true);
  assert.equal(result.body.includes('begin'), false);
  assert.equal(result.body.includes('rollback'), false);
  assert.match(result.body, /select plan\(1\);\nselect ok\(true\);/);

  assert.equal(asTest('select 1;\nrollback;\n').ok, false);
  assert.equal(asTest('begin;\nselect 1;\n').ok, false);
  assert.equal(asTest('begin;\nselect 1;\ncommit;\nrollback;\n').ok, false);
  assert.equal(asTest('begin;\nrollback;\nselect 1;\n').ok, false);
});

test('test file naming', () => {
  assert.equal(isTestFile('supabase/tests/a_test.sql'), true);
  assert.equal(isTestFile('supabase/tests/pairing_rule.test.sql'), true);
  assert.equal(isTestFile('supabase/migrations/20261007090000_roster_and_units.sql'), false);
  assert.equal(isTestFile('docs/rollback/round-3-down-a.sql'), false);
});

test('payload wraps everything in one transaction and resets lock_timeout after each file', () => {
  const result = buildPayload([
    { path: 'm.sql', sql: "set lock_timeout = '5s';\nalter table t add column c text;\nreset lock_timeout;\n" },
    { path: 'x_test.sql', sql: 'begin;\nselect plan(1);\nselect ok(true);\nrollback;\n' },
  ]);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const { statements } = scanSql(result.payload);
  const words = statements.map((statement) => statement.words.join(' '));
  assert.equal(words[0], 'begin');
  assert.equal(words[words.length - 1], 'rollback');
  assert.equal(words.filter((w) => w === 'begin' || w === 'rollback' || w === 'commit').length, 2);
  assert.equal(result.payload.match(/set local lock_timeout = '5s';/g).length, 3);
  assert.match(result.payload, /set local statement_timeout = '300s';/);
});

test('payload requires exactly one test file, last', () => {
  const t = { path: 'x_test.sql', sql: 'begin;\nselect 1;\nrollback;\n' };
  const m = { path: 'm.sql', sql: 'select 1;\n' };
  assert.equal(buildPayload([m]).ok, false);
  assert.equal(buildPayload([t, m]).ok, false);
  assert.equal(buildPayload([t, t]).ok, false);
  assert.equal(buildPayload([m, t]).ok, true);
  assert.equal(buildPayload([{ path: 'm.sql', sql: 'commit;\n' }, t]).ok, false);
});

test('every existing supabase/tests/*.sql passes the scan', async () => {
  const names = (await readdir(TESTS_DIR)).filter((name) => name.endsWith('.sql')).sort();
  assert.ok(names.length >= 26, `expected at least 26 files, got ${names.length}`);
  for (const name of names) {
    const sql = await readFile(path.join(TESTS_DIR, name), 'utf8');
    const result = checkSql(sql, { test: isTestFile(name) });
    assert.equal(result.ok, true, `${name}: ${JSON.stringify(result.errors)}`);
    assert.equal(isTestFile(name), true, `${name} is not named like a test file`);
  }
});
