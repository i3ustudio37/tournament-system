import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const LIB_DIR = resolveDir(dirname(fileURLToPath(import.meta.url)), '..');

function resolveDir(base: string, rel: string): string {
  return join(base, rel);
}

const BANNED_UI_TERMS = [
  '清掉',
  '刪掉',
  '還沒產生',
  '還沒有名稱',
  '還沒',
  '還沒有',
  '刪除第',
  '不能',
  '不可',
  '活動頁',
  '秩序冊',
  '全國盃制',
  '後補排程',
  '插隊排程',
  '邀請碼',
  '系統會',
  '將會',
] as const;

function getOrganizerCopyFiles(): string[] {
  const files = readdirSync(LIB_DIR)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .filter((name) => name === 'confirm-impact.ts' || name.startsWith('organizer-'))
    .map((name) => join(LIB_DIR, name))
    .sort();
  return files;
}

function collectStringLiterals(filePath: string): { line: number; text: string }[] {
  const source = ts.createSourceFile(filePath, readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, true);
  const hits: { line: number; text: string }[] = [];

  function record(node: ts.Node, text: string) {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    hits.push({ line: line + 1, text });
  }

  function visit(node: ts.Node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      record(node, node.text);
    } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      record(node, node.text);
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return hits;
}

describe('organizer UI terminology guard', () => {
  const files = getOrganizerCopyFiles();

  it('covers organizer pure copy modules (non-vacuous)', () => {
    expect(files.length).toBeGreaterThanOrEqual(2);
  });

  it('forbids unambiguous banned UI phrases in organizer string literals', () => {
    const violations: string[] = [];
    for (const filePath of files) {
      const literals = collectStringLiterals(filePath);
      for (const { line, text } of literals) {
        for (const banned of BANNED_UI_TERMS) {
          if (text.includes(banned)) {
            violations.push(`${filePath.slice(LIB_DIR.length + 1)}:${line} contains "${banned}" in ${JSON.stringify(text)}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
