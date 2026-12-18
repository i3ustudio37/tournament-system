import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { introLinkFromInput, readIntroContent, validateIntroContent, youtubeIdFromInput } from './content';

const sql = readFileSync(new URL('../../../supabase/tests/tournament_intro_content_test.sql', import.meta.url), 'utf8');
const fixtures = [...sql.matchAll(/\('([^']+)', \$fixture\$(.*?)\$fixture\$, (?:\$expected\$(.*?)\$expected\$|null)\)/g)]
  .map(([, title, raw, target]) => [title, raw, target ? JSON.parse(target) : null] as const);
const doc = (blocks: unknown[]) => JSON.stringify({ version: 1, blocks });
const paragraph = (text: string) => ({ type: 'paragraph', children: [{ type: 'text', text }] });

describe('intro content v1', () => {
  it('shares the SQL acceptance cases', () => { expect(fixtures).toHaveLength(15); });
  it.each(fixtures)('%s', (_title, raw, expected) => { expect(validateIntroContent(raw)).toEqual(expected); });
  it('bounds raw UTF-8 and the database JSON serialization', () => {
    expect(validateIntroContent(doc([paragraph('圖'.repeat(45_000))]))).toBeNull();
    expect(validateIntroContent(`${' '.repeat(131_072)}${doc([])}`)).toBeNull();
    expect(validateIntroContent(doc([paragraph('圖'.repeat(40_000))]))).not.toBeNull();
  });
  it('bounds depth, total nodes and per-table rows and columns', () => {
    const nest = (depth: number): unknown => ({ type: 'ul', children: [{ type: 'li', children: depth ? [paragraph('x'), nest(depth - 1)] : [paragraph('x')] }] });
    expect(validateIntroContent(doc([nest(10)]))).toBeNull();
    expect(validateIntroContent(doc(Array.from({ length: 101 }, () => paragraph('x'))))).toBeNull();
    const cell = { type: 'td', children: [paragraph('x')] };
    expect(validateIntroContent(doc([{ type: 'table', children: [{ type: 'tr', children: Array(13).fill(cell) }] }]))).toBeNull();
    expect(validateIntroContent(doc([{ type: 'table', children: Array(51).fill({ type: 'tr', children: [cell] }) }]))).toBeNull();
  });
  it('legacy preview degrades to an empty document and skips unknown nodes in v1', () => {
    expect(readIntroContent(undefined).blocks).toEqual([]);
    expect(readIntroContent({ version: 1, blocks: [{ type: 'unknown' }, paragraph('可見')] }).blocks).toEqual([paragraph('可見')]);
  });
  it('encodes a typed international URL and accepts known video hosts', () => {
    expect(introLinkFromInput('https://例子.台灣/交通')).toMatch(/^https:\/\/xn--/);
    expect(introLinkFromInput('https://user@host.example/')).toBeNull();
    expect(youtubeIdFromInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(youtubeIdFromInput('https://www.youtube.com.example.org/watch?v=dQw4w9WgXcQ')).toBeNull();
  });
});
