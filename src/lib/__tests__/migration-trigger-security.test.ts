import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase/migrations');

const TRIGGER_FN_RE =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([^\s(]+)\s*\([^)]*\)\s*RETURNS\s+trigger\b([\s\S]*?)(?:\$\$|\$func\$|\$body\$)([\s\S]*?)(?:\$\$|\$func\$|\$body\$)([\s\S]*?);/gi;

function findTriggersCallingPrivateWithoutDefiner(sql: string): string[] {
  const violations: string[] = [];
  for (const match of sql.matchAll(TRIGGER_FN_RE)) {
    const [, fnName, headerAttrs, body, footerAttrs] = match;
    const callsPrivate = /\bprivate\./i.test(body);
    const isSecurityDefiner = /\bSECURITY\s+DEFINER\b/i.test(`${headerAttrs}\n${footerAttrs}`);
    if (callsPrivate && !isSecurityDefiner) {
      violations.push(fnName);
    }
  }
  return violations;
}

describe('migration trigger functions calling private.* schema', () => {
  const migrationFiles = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => join(MIGRATIONS_DIR, name));

  it('scans SQL migration files (non-vacuous)', () => {
    expect(migrationFiles.length).toBeGreaterThan(20);
  });

  it('requires SECURITY DEFINER on every trigger function calling private.*', () => {
    const violations: string[] = [];
    for (const filePath of migrationFiles) {
      const badFns = findTriggersCallingPrivateWithoutDefiner(readFileSync(filePath, 'utf8'));
      for (const fn of badFns) {
        violations.push(`${filePath.slice(REPO_ROOT.length + 1)}: ${fn}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('flags a synthetic trigger calling private.* without SECURITY DEFINER', () => {
    const badSql = `
      CREATE FUNCTION public.bad_trigger() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM private.helper();
        RETURN NEW;
      END;
      $$;
    `;
    expect(findTriggersCallingPrivateWithoutDefiner(badSql)).toEqual(['public.bad_trigger']);
  });
});
