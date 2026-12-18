import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

import ExcelJS from 'exceljs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SOURCE = path.join(REPO_ROOT, 'scripts/generate-owner-smoke-roster.mjs');

async function withCli(callback) {
  const root = await mkdtemp(path.join(tmpdir(), 'owner-smoke-cli-'));
  try {
    await mkdir(path.join(root, 'scripts'));
    await copyFile(SOURCE, path.join(root, 'scripts/generate-owner-smoke-roster.mjs'));
    await symlink(path.join(REPO_ROOT, 'node_modules'), path.join(root, 'node_modules'));
    await callback(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function runCli(root, args = [], cwd = root) {
  try {
    const result = await execFileAsync(
      process.execPath,
      [path.join(root, 'scripts/generate-owner-smoke-roster.mjs'), ...args],
      { cwd, encoding: 'utf8', timeout: 30_000 },
    );
    return { code: 0, stderr: result.stderr, stdout: result.stdout };
  } catch (error) {
    return {
      code: Number.isInteger(error.code) ? error.code : null,
      stderr: typeof error.stderr === 'string' ? error.stderr : '',
      stdout: typeof error.stdout === 'string' ? error.stdout : '',
    };
  }
}

test('CLI rejects an output argument before changing the named file', async () => {
  await withCli(async (root) => {
    const victim = path.join(root, 'victim.txt');
    await writeFile(victim, 'keep-me', { encoding: 'utf8', mode: 0o600 });

    const result = await runCli(root, [victim]);

    assert.notEqual(result.code, 0);
    assert.equal(result.stdout, '');
    assert.equal(await readFile(victim, 'utf8'), 'keep-me');
  });
});

test('CLI writes the fixed repository-relative workbook with verified contents and mode', async () => {
  await withCli(async (root) => {
    const unrelatedCwd = path.join(root, 'unrelated');
    await mkdir(unrelatedCwd);

    const result = await runCli(root, [], unrelatedCwd);

    assert.deepEqual(result, {
      code: 0,
      stderr: '',
      stdout: 'outputs/owner-smoke/owner-smoke-roster.xlsx\n',
    });
    const output = path.join(root, 'outputs/owner-smoke/owner-smoke-roster.xlsx');
    const metadata = await lstat(output);
    assert.equal(metadata.isFile(), true);
    assert.equal(metadata.isSymbolicLink(), false);
    assert.equal(metadata.mode & 0o777, 0o600);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(output);
    const roster = workbook.getWorksheet('隊伍名單');
    assert.ok(roster);
    assert.equal(roster.rowCount, 9);
    assert.deepEqual(
      [1, 2, 3, 4].map((column) => roster.getRow(1).getCell(column).text),
      ['組別', '隊名', '單位', '種子序'],
    );
    assert.deepEqual(
      [2, 3, 4, 5, 6, 7, 8, 9].map((row) => roster.getRow(row).getCell(1).text),
      ['演練 A 組', '演練 A 組', '演練 A 組', '演練 A 組', '演練 B 組', '演練 B 組', '演練 B 組', '演練 B 組'],
    );
  });
});

test('CLI refuses an existing output file without changing it', async () => {
  await withCli(async (root) => {
    const outputDirectory = path.join(root, 'outputs/owner-smoke');
    const output = path.join(outputDirectory, 'owner-smoke-roster.xlsx');
    await mkdir(outputDirectory, { recursive: true });
    await writeFile(output, 'existing-output', { encoding: 'utf8', mode: 0o600 });

    const result = await runCli(root);

    assert.notEqual(result.code, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'OWNER_SMOKE_OUTPUT_EXISTS\n');
    assert.equal(await readFile(output, 'utf8'), 'existing-output');
  });
});

test('CLI refuses ancestor and output symlinks without changing their targets', async (context) => {
  await context.test('ancestor symlink', async () => {
    await withCli(async (root) => {
      const linkTarget = path.join(root, 'linked-output');
      await mkdir(linkTarget);
      await symlink(linkTarget, path.join(root, 'outputs'));

      const result = await runCli(root);

      assert.notEqual(result.code, 0);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, 'OWNER_SMOKE_PATH_INVALID\n');
      assert.equal((await lstat(path.join(root, 'outputs'))).isSymbolicLink(), true);
      await assert.rejects(lstat(path.join(linkTarget, 'owner-smoke/owner-smoke-roster.xlsx')));
    });
  });

  await context.test('output symlink', async () => {
    await withCli(async (root) => {
      const outputDirectory = path.join(root, 'outputs/owner-smoke');
      const victim = path.join(root, 'victim.txt');
      const output = path.join(outputDirectory, 'owner-smoke-roster.xlsx');
      await mkdir(outputDirectory, { recursive: true });
      await writeFile(victim, 'keep-me', { encoding: 'utf8', mode: 0o600 });
      await symlink(victim, output);

      const result = await runCli(root);

      assert.notEqual(result.code, 0);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, 'OWNER_SMOKE_PATH_INVALID\n');
      assert.equal((await lstat(output)).isSymbolicLink(), true);
      assert.equal(await readFile(victim, 'utf8'), 'keep-me');
    });
  });
});
