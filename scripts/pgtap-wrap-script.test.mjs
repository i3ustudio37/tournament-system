import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { checkSql } from './pgtap-scan.mjs';
import { wrapScript } from './pgtap-wrap-script.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

test('wraps a script as one ASCII string literal the scanner accepts', () => {
  const sql = "set lock_timeout = '5s';\ndo $x$ begin raise notice '時段'; end $x$;\n";
  const wrapped = wrapScript('demo', sql);
  assert.match(wrapped, /^-- GENERATED/);
  assert.equal(/[^\x09\x0A\x20-\x7E]/.test(wrapped), false, 'output is plain ASCII');
  assert.match(wrapped, /\\u6642\\u6BB5/);
  assert.match(wrapped, /\\'5s\\'/);
  assert.equal(checkSql(wrapped, { test: false }).ok, true);
});

test('refuses a script with top-level transaction control', () => {
  assert.throws(() => wrapScript('demo', 'select 1;\ncommit;\n'), /transaction control at top level: commit/);
  assert.throws(() => wrapScript('demo', 'select 1;\n\\i other.sql\n'), /demo/);
});

test('refuses an unsafe script name', () => {
  assert.throws(() => wrapScript("x'); drop table t; --", 'select 1;'), /invalid script name/);
  assert.throws(() => wrapScript('Down', 'select 1;'), /invalid script name/);
});

test('the round 4 rollback scripts can be wrapped', async () => {
  const sql = await readFile(path.join(REPO_ROOT, 'docs/rollback/round-4-down-m5.sql'), 'utf8');
  assert.match(wrapScript('down_m5', sql), /insert into pgtap_scripts \(name, body\) values \('down_m5', E'/);
  const m6 = await readFile(path.join(REPO_ROOT, 'docs/rollback/round-4-down-m6.sql'), 'utf8');
  assert.match(wrapScript('down_m6', m6), /insert into pgtap_scripts \(name, body\) values \('down_m6', E'/);
});
