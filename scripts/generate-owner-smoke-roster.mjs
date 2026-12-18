import { createHash } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import ExcelJS from 'exceljs';

const OUTPUT_RELATIVE = 'outputs/owner-smoke/owner-smoke-roster.xlsx';
const HEADERS = ['組別', '隊名', '單位', '種子序'];
const ROWS = [
  ['演練 A 組', 'A01', '自用演練', 1],
  ['演練 A 組', 'A02', '自用演練', 2],
  ['演練 A 組', 'A03', '自用演練', 3],
  ['演練 A 組', 'A04', '自用演練', 4],
  ['演練 B 組', 'B01', '自用演練', 1],
  ['演練 B 組', 'B02', '自用演練', 2],
  ['演練 B 組', 'B03', '自用演練', 3],
  ['演練 B 組', 'B04', '自用演練', 4],
];
const SAFE_ERRORS = new Set([
  'OWNER_SMOKE_ARGUMENT_INVALID',
  'OWNER_SMOKE_GENERATION_FAILED',
  'OWNER_SMOKE_OUTPUT_EXISTS',
  'OWNER_SMOKE_PATH_INVALID',
  'OWNER_SMOKE_VERIFICATION_FAILED',
]);

class SafeFixtureError extends Error {
  constructor(code) {
    const safeCode = SAFE_ERRORS.has(code) ? code : 'OWNER_SMOKE_GENERATION_FAILED';
    super(safeCode);
    this.name = 'SafeFixtureError';
    this.code = safeCode;
  }
}

function fail(code) {
  throw new SafeFixtureError(code);
}

function isContained(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function checkedDirectory(directory, rootRealpath, expectedRelative, previous = null) {
  const metadata = await lstat(directory).catch(() => null);
  if (metadata === null || metadata.isSymbolicLink() || !metadata.isDirectory()) {
    fail('OWNER_SMOKE_PATH_INVALID');
  }
  const resolved = await realpath(directory).catch(() => null);
  const expected = path.resolve(rootRealpath, expectedRelative);
  if (resolved === null || resolved !== expected || !isContained(rootRealpath, resolved)) {
    fail('OWNER_SMOKE_PATH_INVALID');
  }
  if (previous !== null && (metadata.dev !== previous.dev || metadata.ino !== previous.ino)) {
    fail('OWNER_SMOKE_PATH_INVALID');
  }
  return { dev: metadata.dev, ino: metadata.ino };
}

async function ensureDirectory(directory, rootRealpath, expectedRelative) {
  const existing = await lstat(directory).catch(() => null);
  if (existing === null) {
    await mkdir(directory, { mode: 0o700 }).catch(() => fail('OWNER_SMOKE_PATH_INVALID'));
  }
  return checkedDirectory(directory, rootRealpath, expectedRelative);
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function makeVerifiedWorkbook() {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = '法式滾球賽事規劃系統 owner smoke';
  workbook.created = new Date('2026-08-29T00:00:00.000Z');

  const roster = workbook.addWorksheet('隊伍名單', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  roster.addRow(HEADERS);
  for (const row of ROWS) roster.addRow(row);
  for (const [index, width] of [18, 18, 18, 10].entries()) {
    roster.getColumn(index + 1).width = width;
  }

  const notes = workbook.addWorksheet('填寫說明');
  notes.addRow(['用途', 'Production 端到端 smoke；全部是假名，不含真實參賽者資料。']);
  notes.addRow(['預期', '匯入預覽顯示 2 個組別、每組 4 隊，共 8 隊。']);
  notes.addRow(['限制', '只能用於 PROD-SMOKE-* 測試賽事，不可當作真實比賽名單。']);
  notes.getColumn(1).width = 14;
  notes.getColumn(2).width = 72;

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const verification = new ExcelJS.Workbook();
  await verification.xlsx.load(buffer).catch(() => fail('OWNER_SMOKE_VERIFICATION_FAILED'));
  const verifiedRoster = verification.getWorksheet('隊伍名單');
  if (verifiedRoster === undefined || verifiedRoster.rowCount !== ROWS.length + 1) {
    fail('OWNER_SMOKE_VERIFICATION_FAILED');
  }
  const actualHeaders = HEADERS.map((_, index) => verifiedRoster.getRow(1).getCell(index + 1).text);
  if (actualHeaders.join('|') !== HEADERS.join('|')) fail('OWNER_SMOKE_VERIFICATION_FAILED');
  for (const [index, expected] of ROWS.entries()) {
    const actual = expected.map((_, column) => verifiedRoster.getRow(index + 2).getCell(column + 1).value);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) fail('OWNER_SMOKE_VERIFICATION_FAILED');
  }
  return buffer;
}

async function cleanupCreatedOutput(output, created) {
  if (created === null) return;
  const metadata = await lstat(output).catch(() => null);
  if (metadata === null || metadata.isSymbolicLink() || !metadata.isFile()) return;
  if (metadata.dev !== created.dev || metadata.ino !== created.ino) return;
  await unlink(output).catch(() => {});
}

async function main() {
  if (process.argv.length !== 2) fail('OWNER_SMOKE_ARGUMENT_INVALID');

  const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
  const repository = path.resolve(scriptDirectory, '..');
  const repositoryMetadata = await lstat(repository).catch(() => null);
  if (repositoryMetadata === null || repositoryMetadata.isSymbolicLink() || !repositoryMetadata.isDirectory()) {
    fail('OWNER_SMOKE_PATH_INVALID');
  }
  const repositoryRealpath = await realpath(repository).catch(() => null);
  if (repositoryRealpath === null) fail('OWNER_SMOKE_PATH_INVALID');
  const repositoryIdentity = { dev: repositoryMetadata.dev, ino: repositoryMetadata.ino };

  const outputs = path.join(repository, 'outputs');
  const ownerSmoke = path.join(outputs, 'owner-smoke');
  const output = path.join(ownerSmoke, 'owner-smoke-roster.xlsx');
  const outputsIdentity = await ensureDirectory(outputs, repositoryRealpath, 'outputs');
  const ownerSmokeIdentity = await ensureDirectory(ownerSmoke, repositoryRealpath, 'outputs/owner-smoke');

  const existingOutput = await lstat(output).catch(() => null);
  if (existingOutput !== null) {
    if (existingOutput.isSymbolicLink() || !existingOutput.isFile()) fail('OWNER_SMOKE_PATH_INVALID');
    fail('OWNER_SMOKE_OUTPUT_EXISTS');
  }

  const buffer = await makeVerifiedWorkbook();
  let handle = null;
  let created = null;
  try {
    try {
      handle = await open(output, 'wx', 0o600);
    } catch (error) {
      if (error?.code !== 'EEXIST') fail('OWNER_SMOKE_GENERATION_FAILED');
      const raced = await lstat(output).catch(() => null);
      if (raced?.isSymbolicLink() || (raced !== null && !raced.isFile())) fail('OWNER_SMOKE_PATH_INVALID');
      fail('OWNER_SMOKE_OUTPUT_EXISTS');
    }
    const opened = await handle.stat();
    if (!opened.isFile()) fail('OWNER_SMOKE_PATH_INVALID');
    created = { dev: opened.dev, ino: opened.ino };
    await handle.chmod(0o600);
    const secured = await handle.stat();
    if (secured.dev !== created.dev || secured.ino !== created.ino || (secured.mode & 0o777) !== 0o600) {
      fail('OWNER_SMOKE_PATH_INVALID');
    }
    await handle.writeFile(buffer);
    await handle.sync();
    await handle.close();
    handle = null;

    await checkedDirectory(repository, repositoryRealpath, '.', repositoryIdentity);
    await checkedDirectory(outputs, repositoryRealpath, 'outputs', outputsIdentity);
    await checkedDirectory(ownerSmoke, repositoryRealpath, 'outputs/owner-smoke', ownerSmokeIdentity);
    const completed = await lstat(output).catch(() => null);
    if (completed === null || completed.isSymbolicLink() || !completed.isFile()
        || completed.dev !== created.dev || completed.ino !== created.ino
        || completed.size !== buffer.length || (completed.mode & 0o777) !== 0o600) {
      fail('OWNER_SMOKE_VERIFICATION_FAILED');
    }
    const readback = await readFile(output);
    if (readback.length !== buffer.length || sha256(readback) !== sha256(buffer)) {
      fail('OWNER_SMOKE_VERIFICATION_FAILED');
    }
  } catch (error) {
    if (handle !== null) await handle.close().catch(() => {});
    await cleanupCreatedOutput(output, created);
    throw error;
  }

  console.log(OUTPUT_RELATIVE);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof SafeFixtureError ? error.code : 'OWNER_SMOKE_GENERATION_FAILED');
  process.exitCode = 1;
}
