import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const FORBIDDEN_PUBLIC_ENV = /\b(?:NEXT|EXPO)_PUBLIC_[A-Z0-9_]*(?:SERVICE_ROLE|SECRET|PRIVATE_KEY)[A-Z0-9_]*\b/g;

function collectCodeFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectCodeFiles(fullPath));
    } else if (/\.(?:ts|tsx|mjs|js)$/.test(entry.name) && !/\.test\.(?:ts|tsx|mjs|js)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

describe('public env var security boundary', () => {
  const files = [
    ...collectCodeFiles(join(REPO_ROOT, 'src')),
    ...collectCodeFiles(join(REPO_ROOT, 'apps/participant/src')),
  ];

  it('scans both web and participant app source files (non-vacuous)', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('never embeds service-role, secret, or private-key names under NEXT_PUBLIC_ or EXPO_PUBLIC_', () => {
    const violations: string[] = [];
    for (const filePath of files) {
      const content = readFileSync(filePath, 'utf8');
      const matches = content.match(FORBIDDEN_PUBLIC_ENV);
      if (matches) {
        violations.push(`${filePath.slice(REPO_ROOT.length + 1)}: ${[...new Set(matches)].join(', ')}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('detects a synthetic NEXT_PUBLIC_SERVICE_ROLE_KEY leak (non-vacuous)', () => {
    const sample = 'const x = process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY;';
    expect(sample.match(FORBIDDEN_PUBLIC_ENV)).toEqual(['NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY']);
  });
});
