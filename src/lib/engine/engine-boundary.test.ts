import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ENGINE_DIR = dirname(fileURLToPath(import.meta.url));

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__fixtures__' || entry.name === '__snapshots__') continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(fullPath));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function getModuleSpecifiers(filePath: string): { specifier: string; isRelative: boolean }[] {
  const source = ts.createSourceFile(filePath, readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, true);
  const specifiers: { specifier: string; isRelative: boolean }[] = [];

  for (const stmt of source.statements) {
    if ((ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) && stmt.moduleSpecifier) {
      const specifier = (stmt.moduleSpecifier as ts.StringLiteral).text;
      specifiers.push({ specifier, isRelative: specifier.startsWith('.') });
    }
  }
  return specifiers;
}

describe('engine/ zero-dependency and zero-IO boundary', () => {
  const files = collectSourceFiles(ENGINE_DIR);

  it('scans a representative set of engine source files (non-vacuous)', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it.each(files.map((filePath) => [filePath.slice(ENGINE_DIR.length + 1), filePath]))(
    '%s imports no external packages and stays inside src/lib/engine/',
    (_label, filePath) => {
      for (const { specifier, isRelative } of getModuleSpecifiers(filePath)) {
        if (!isRelative) {
          throw new Error(`${filePath}: forbidden external or alias import "${specifier}"`);
        }
        const resolved = resolve(dirname(filePath), specifier);
        if (resolved !== ENGINE_DIR && !resolved.startsWith(`${ENGINE_DIR}/`)) {
          throw new Error(`${filePath}: relative import "${specifier}" escapes src/lib/engine/`);
        }
      }
    },
  );
});
