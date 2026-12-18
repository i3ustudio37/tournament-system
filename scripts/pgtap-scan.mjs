#!/usr/bin/env node
// Top-level SQL scanner for scripts/pgtap-rollback-run.sh.
//
// The rollback runner wraps every input in ONE transaction and ends it with
// ROLLBACK, so nothing reaches the shared local database. That guarantee only
// holds if no input can end the transaction early. This scanner walks each
// file once, character by character, following PostgreSQL's lexical rules for
// the parts that can hide a semicolon or a keyword:
//
//   * dollar quotes with any tag ($$...$$, $q$...$q$); only the exact opening
//     tag closes the quote, other tags inside it are plain text;
//   * single-quoted strings ('' escape; E'...' also honours backslash);
//   * double-quoted identifiers ("" escape);
//   * -- line comments and nestable /* */ block comments.
//
// What remains is "top level". There it rejects any transaction-control
// statement (BEGIN, START TRANSACTION, COMMIT, END, ROLLBACK, ABORT,
// PREPARE TRANSACTION, COMMIT/ROLLBACK PREPARED) and any psql backslash
// command. SAVEPOINT, RELEASE and ROLLBACK TO are allowed. A test file
// (*_test.sql or *.test.sql) may, and must, open with `begin;` and close with
// `rollback;`; the runner strips exactly those two statements.
//
// Anything the scanner cannot classify (an unterminated quote or comment)
// is rejected: fail closed.
//
// CLI:
//   node scripts/pgtap-scan.mjs check <file>...   scan only
//   node scripts/pgtap-scan.mjs emit <file>...    scan, then print the payload

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TRANSACTION_ERROR = 'transaction control at top level';

function isIdentStart(ch) {
  return /[A-Za-z_\u0080-\uFFFF]/.test(ch);
}

function isIdentChar(ch) {
  return ch !== undefined && /[A-Za-z0-9_$\u0080-\uFFFF]/.test(ch);
}

function lineOf(sql, index) {
  let line = 1;
  for (let i = 0; i < index && i < sql.length; i += 1) {
    if (sql[i] === '\n') line += 1;
  }
  return line;
}

// Reads a dollar-quote opening tag at `start` (sql[start] === '$').
// Returns the full tag including both dollars, or null when this `$` does
// not start a dollar quote (a positional parameter, part of an identifier).
function readDollarTag(sql, start) {
  if (isIdentChar(sql[start - 1])) return null;
  let i = start + 1;
  if (sql[i] === '$') return '$$';
  if (!isIdentStart(sql[i] ?? '')) return null;
  i += 1;
  while (i < sql.length && /[A-Za-z0-9_\u0080-\uFFFF]/.test(sql[i])) i += 1;
  if (sql[i] !== '$') return null;
  return sql.slice(start, i + 1);
}

function isEscapeStringPrefix(sql, quoteIndex) {
  const prefix = sql[quoteIndex - 1];
  return (prefix === 'e' || prefix === 'E') && !isIdentChar(sql[quoteIndex - 2]);
}

/**
 * Splits SQL into top-level statements.
 *
 * Each statement carries `words` (the first few top-level words, lower case,
 * with quoted and commented text removed), and `start`/`end` offsets into
 * the original text (`end` is just past the terminating `;`, or the end of
 * the text for an unterminated last statement). Blank or comment-only
 * segments are dropped.
 */
export function scanSql(sql) {
  const statements = [];
  const errors = [];
  let segmentStart = 0;
  let topText = '';
  let i = 0;

  const pushStatement = (endIndex) => {
    const words = topText.toLowerCase().match(/[a-z_]+/g) ?? [];
    if (topText.trim() !== '') {
      statements.push({ words: words.slice(0, 3), start: segmentStart, end: endIndex });
    }
    segmentStart = endIndex;
    topText = '';
  };

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === '-' && next === '-') {
      const newline = sql.indexOf('\n', i + 2);
      i = newline === -1 ? sql.length : newline + 1;
      topText += ' ';
      continue;
    }

    if (ch === '/' && next === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < sql.length && depth > 0) {
        if (sql[j] === '/' && sql[j + 1] === '*') {
          depth += 1;
          j += 2;
        } else if (sql[j] === '*' && sql[j + 1] === '/') {
          depth -= 1;
          j += 2;
        } else {
          j += 1;
        }
      }
      if (depth > 0) {
        errors.push({ line: lineOf(sql, i), message: 'unterminated block comment' });
        return { statements, errors };
      }
      i = j;
      topText += ' ';
      continue;
    }

    if (ch === "'") {
      const escapes = isEscapeStringPrefix(sql, i);
      let j = i + 1;
      let closed = false;
      while (j < sql.length) {
        if (escapes && sql[j] === '\\') {
          j += 2;
        } else if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            j += 2;
          } else {
            closed = true;
            j += 1;
            break;
          }
        } else {
          j += 1;
        }
      }
      if (!closed) {
        errors.push({ line: lineOf(sql, i), message: 'unterminated string literal' });
        return { statements, errors };
      }
      i = j;
      topText += ' ';
      continue;
    }

    if (ch === '"') {
      let j = i + 1;
      let closed = false;
      while (j < sql.length) {
        if (sql[j] === '"') {
          if (sql[j + 1] === '"') {
            j += 2;
          } else {
            closed = true;
            j += 1;
            break;
          }
        } else {
          j += 1;
        }
      }
      if (!closed) {
        errors.push({ line: lineOf(sql, i), message: 'unterminated quoted identifier' });
        return { statements, errors };
      }
      i = j;
      topText += ' ';
      continue;
    }

    if (ch === '$') {
      const tag = readDollarTag(sql, i);
      if (tag !== null) {
        const close = sql.indexOf(tag, i + tag.length);
        if (close === -1) {
          errors.push({ line: lineOf(sql, i), message: `unterminated dollar quote ${tag}` });
          return { statements, errors };
        }
        i = close + tag.length;
        topText += ' ';
        continue;
      }
    }

    if (ch === '\\') {
      errors.push({ line: lineOf(sql, i), message: 'psql backslash command at top level' });
      i += 1;
      continue;
    }

    if (ch === ';') {
      pushStatement(i + 1);
      i += 1;
      continue;
    }

    topText += ch;
    i += 1;
  }

  pushStatement(sql.length);
  return { statements, errors };
}

/** True when the statement ends or starts a transaction (savepoints excluded). */
export function isTransactionControl(words) {
  const [first, second] = words;
  switch (first) {
    case 'begin':
    case 'commit':
    case 'end':
    case 'abort':
      return true;
    case 'start':
      return second === 'transaction';
    case 'rollback':
      return second !== 'to';
    case 'prepare':
      return second === 'transaction';
    default:
      return false;
  }
}

export function isTestFile(filePath) {
  const base = path.basename(filePath);
  return base.endsWith('_test.sql') || base.endsWith('.test.sql');
}

function isExactly(statement, word) {
  return statement.words.length === 1 && statement.words[0] === word;
}

/**
 * Checks one file. A test file must open with `begin;` and close with
 * `rollback;`; `body` is the file without those two statements. Any other
 * input must contain no transaction control and is returned unchanged.
 */
export function checkSql(sql, { test }) {
  const { statements, errors } = scanSql(sql);
  const problems = [...errors];
  if (problems.length > 0) return { ok: false, errors: problems, body: null };

  let inner = statements;
  if (test) {
    const first = statements[0];
    const last = statements[statements.length - 1];
    if (statements.length < 2 || !isExactly(first, 'begin') || !isExactly(last, 'rollback')) {
      problems.push({ line: 1, message: 'test file must start with begin; and end with rollback;' });
      return { ok: false, errors: problems, body: null };
    }
    inner = statements.slice(1, -1);
  }

  for (const statement of inner) {
    if (isTransactionControl(statement.words)) {
      problems.push({
        line: lineOf(sql, statement.start + (sql.slice(statement.start).search(/\S/) || 0)),
        message: `${TRANSACTION_ERROR}: ${statement.words.join(' ')}`,
      });
    }
  }
  if (problems.length > 0) return { ok: false, errors: problems, body: null };

  if (!test) return { ok: true, errors: [], body: sql };
  const body = sql.slice(statements[0].end, statements[statements.length - 1].start);
  return { ok: true, errors: [], body };
}

const PAYLOAD_HEAD = [
  'begin;',
  "set local lock_timeout = '5s';",
  "set local statement_timeout = '300s';",
].join('\n');
// M4 ends with `reset lock_timeout`, which would drop the runner's setting.
const PER_FILE_TAIL = "\nset local lock_timeout = '5s';\n";

/**
 * Builds the single-transaction payload. Exactly one test file is required
 * and it must come last; one pgTAP plan per session.
 */
export function buildPayload(files) {
  const errors = [];
  const testIndexes = files.flatMap((file, index) => (isTestFile(file.path) ? [index] : []));
  if (testIndexes.length !== 1 || testIndexes[0] !== files.length - 1) {
    errors.push({ path: '(arguments)', line: 0, message: 'pass exactly one test file, as the last argument' });
  }

  const parts = [PAYLOAD_HEAD];
  for (const file of files) {
    const result = checkSql(file.sql, { test: isTestFile(file.path) });
    if (!result.ok) {
      for (const error of result.errors) errors.push({ path: file.path, ...error });
      continue;
    }
    parts.push(`\n-- >>> ${path.basename(file.path)}\n${result.body}\n;${PER_FILE_TAIL}`);
  }
  parts.push('rollback;\n');

  if (errors.length > 0) return { ok: false, errors, payload: null };
  return { ok: true, errors: [], payload: parts.join('\n') };
}

async function main(argv) {
  const [command, ...paths] = argv;
  if ((command !== 'check' && command !== 'emit') || paths.length === 0) {
    process.stderr.write('usage: pgtap-scan.mjs check|emit <file>...\n');
    return 2;
  }

  const files = [];
  for (const filePath of paths) {
    files.push({ path: filePath, sql: await readFile(filePath, 'utf8') });
  }

  if (command === 'check') {
    let failed = 0;
    for (const file of files) {
      const result = checkSql(file.sql, { test: isTestFile(file.path) });
      if (!result.ok) {
        failed += 1;
        for (const error of result.errors) {
          process.stderr.write(`${file.path}:${error.line}: ${error.message}\n`);
        }
      }
    }
    process.stdout.write(`scanned ${files.length} file(s), ${failed} rejected\n`);
    return failed === 0 ? 0 : 1;
  }

  const result = buildPayload(files);
  if (!result.ok) {
    for (const error of result.errors) {
      process.stderr.write(`${error.path}:${error.line}: ${error.message}\n`);
    }
    return 1;
  }
  process.stdout.write(result.payload);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
