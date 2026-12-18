/**
 * `contract/` 的執行期匯入閉包（規格 §5）。
 *
 * 參賽者 App 以 path alias 引用這個目錄，網站的 API 也在伺服器上執行它，所以它的
 * 執行期匯入（`import type` 不算，編譯後會消失）一路追下去，都不能碰到
 * `server-only`、`next`、`@supabase/*`、`react`。另外 `v1.ts` 本身不得有任何匯入：
 * App 沒有 `@/` 別名，型別檔一有匯入就無法編譯。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '../../..');
const FORBIDDEN = /^(server-only|next|next\/.*|@supabase\/.*|react|react\/.*|react-dom|react-dom\/.*)$/;

/** Module specifiers a file needs at run time, i.e. after type-only imports are erased. */
function runtimeSpecifiers(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const specifiers: string[] = [];

  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            clause.namedBindings !== undefined &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every((element) => element.isTypeOnly)));

      if (!typeOnly) specifiers.push((statement.moduleSpecifier as ts.StringLiteral).text);
    } else if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier !== undefined &&
      !statement.isTypeOnly
    ) {
      specifiers.push((statement.moduleSpecifier as ts.StringLiteral).text);
    }
  }

  return specifiers;
}

function resolveLocal(from: string, specifier: string): string | null {
  const base = specifier.startsWith('@/')
    ? join(SRC, specifier.slice(2))
    : specifier.startsWith('.')
      ? resolve(dirname(from), specifier)
      : null;

  if (base === null) return null;

  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }

  throw new Error(`cannot resolve ${specifier} from ${from}`);
}

/** Every package reached at run time from `entry`, with the chain that reached it. */
function runtimeClosure(entry: string): { files: Set<string>; packages: Map<string, string> } {
  const files = new Set<string>();
  const packages = new Map<string, string>();
  const queue = [entry];

  while (queue.length > 0) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);

    for (const specifier of runtimeSpecifiers(file)) {
      const local = resolveLocal(file, specifier);

      if (local === null) {
        if (!packages.has(specifier)) packages.set(specifier, file.slice(SRC.length + 1));
      } else {
        queue.push(local);
      }
    }
  }

  return { files, packages };
}

const CONTRACT_FILES = readdirSync(HERE)
  .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
  .map((name) => join(HERE, name));

describe('contract/ runtime import closure', () => {
  it('covers the contract files', () => {
    expect(CONTRACT_FILES.map((file) => file.slice(HERE.length + 1)).sort()).toEqual(
      expect.arrayContaining(['to-v1.ts', 'v1.ts']),
    );
  });

  it.each(CONTRACT_FILES.map((file) => [file.slice(HERE.length + 1), file]))(
    '%s reaches no server-only, next, @supabase or react module',
    (_name, file) => {
      const { packages } = runtimeClosure(file);
      const forbidden = [...packages].filter(([specifier]) => FORBIDDEN.test(specifier));

      expect(forbidden).toEqual([]);
    },
  );

  it.each(['v1.ts', 'v1-directory.ts'])('%s imports nothing at all, not even types', (name) => {
    const source = readFileSync(join(HERE, name), 'utf8');

    expect(source).not.toMatch(/^\s*(import|export)\s[^;]*\sfrom\s/m);
    expect(source).not.toMatch(/import\(/);
  });

  it('detects a forbidden import when there is one (the check is not vacuous)', () => {
    const { packages } = runtimeClosure(join(SRC, 'lib/public/read.ts'));

    expect([...packages.keys()]).toContain('server-only');
  });
});
