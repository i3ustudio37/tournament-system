/**
 * 防漏（#44 plan §1.2、§5.2）：自己組 `{ days, courts }` 當排程資源的地方，必須帶
 * 上 `courtSharing`（或展開原物件），否則共用場地排法會在試排、預計結束時間或
 * 「分析原因」裡被默默丟掉，主辦方看到的時間和實際產生的不同。
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOTS = ['src/lib', 'src/app'];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);

    if (statSync(path).isDirectory()) return sourceFiles(path);
    if (!/\.(ts|tsx)$/.test(name) || /\.test\.(ts|tsx)$/.test(name) || name.endsWith('fixtures.ts')) return [];

    return [path];
  });
}

/** `resources: { … }` 或 `resources = { … }`，只看沒有巢狀大括號的那種字面值。 */
const RESOURCE_LITERAL = /\bresources\s*[:=]\s*\{([^{}]*)\}/g;

describe('courtSharing 一路傳到引擎', () => {
  it('每個帶 days 的排程資源字面值都帶 courtSharing 或展開原物件', () => {
    const offenders: string[] = [];
    let seen = 0;

    for (const file of ROOTS.flatMap(sourceFiles)) {
      const text = readFileSync(file, 'utf8');

      for (const match of text.matchAll(RESOURCE_LITERAL)) {
        const body = match[1];

        if (!/\bdays\b/.test(body)) continue;

        seen += 1;
        // 展開的必須是原本的資源物件（`...input.resources`），不是 `...days` 之類的陣列。
        if (!body.includes('courtSharing') && !/\.\.\.[\w.]*\b(resources|schedule)\s*[,}]/.test(`${body}}`)) offenders.push(`${file}: ${match[0]}`);
      }
    }

    // plan §1.2 列的 6 處都要被這支測試看到，否則正規式已經對不上程式。
    expect(seen).toBeGreaterThanOrEqual(6);
    expect(offenders).toEqual([]);
  });
});
