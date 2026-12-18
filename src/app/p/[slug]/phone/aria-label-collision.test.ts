import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const PHONE_DIR = dirname(fileURLToPath(import.meta.url));
const CSS_PATH = join(PHONE_DIR, 'phone.module.css');

function extractHiddenAriaLabels(cssText: string): string[] {
  const labels = new Set<string>();
  const ruleRe = /([^\n{}]*\[aria-label=['"]([^'"]+)['"]\][^{}]*)\{([^}]*)\}/g;
  for (const match of cssText.matchAll(ruleRe)) {
    const [, , label, declarations] = match;
    if (/display\s*:\s*none\b/.test(declarations)) {
      labels.add(label);
    }
  }
  return [...labels];
}

function collectTsxFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsxFiles(fullPath));
    } else if (entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx')) {
      files.push(fullPath);
    }
  }
  return files;
}

function findAriaLabelLiterals(filePath: string): string[] {
  const source = ts.createSourceFile(filePath, readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];

  function visit(node: ts.Node) {
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && node.name.text === 'aria-label' && node.initializer) {
      if (ts.isStringLiteral(node.initializer)) {
        found.push(node.initializer.text);
      } else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) {
        const expr = node.initializer.expression;
        if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
          found.push(expr.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return found;
}

describe('phone.module.css hidden aria-label collision guard', () => {
  const hiddenLabels = extractHiddenAriaLabels(readFileSync(CSS_PATH, 'utf8'));

  it('extracts the legacy hidden aria-labels from phone.module.css (non-vacuous)', () => {
    expect(hiddenLabels.length).toBeGreaterThanOrEqual(3);
  });

  it('forbids reusing hidden legacy aria-labels on phone components', () => {
    const hiddenSet = new Set(hiddenLabels);
    const tsxFiles = collectTsxFiles(PHONE_DIR);
    expect(tsxFiles.length).toBeGreaterThan(0);

    const collisions: string[] = [];
    for (const filePath of tsxFiles) {
      for (const label of findAriaLabelLiterals(filePath)) {
        if (hiddenSet.has(label)) {
          collisions.push(`${filePath.slice(PHONE_DIR.length + 1)}: aria-label="${label}"`);
        }
      }
    }
    expect(collisions).toEqual([]);
  });
});
