import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  FRAGMENT,
  PUBLIC_TEXT_CASES,
  UNITS_CASES,
  renderCasesFixture,
  sqlEscapeLiteral,
} from '../../../scripts/pgtap-cases-sql.mjs';

const ROOT = path.resolve(__dirname, '../../..');
const read = (relative: string) => readFileSync(path.join(ROOT, relative), 'utf8');

describe('pgTAP case fragment', () => {
  it('matches the shared JSON case tables (run node scripts/pgtap-cases-sql.mjs)', () => {
    const expected = renderCasesFixture(
      JSON.parse(read(PUBLIC_TEXT_CASES)),
      JSON.parse(read(UNITS_CASES)),
    );
    expect(read(FRAGMENT)).toBe(expected);
  });

  it('is plain ASCII, so no invisible character can hide in it', () => {
    expect(/^[\n\x20-\x7e]*$/.test(read(FRAGMENT))).toBe(true);
  });

  it('escapes quotes, backslashes and non-ASCII characters', () => {
    expect(sqlEscapeLiteral("a'b\\c")).toBe("E'a\\'b\\\\c'");
    expect(sqlEscapeLiteral('王\u3000')).toBe("E'\\u738B\\u3000'");
    expect(sqlEscapeLiteral('\u{20000}')).toBe("E'\\U00020000'");
    expect(sqlEscapeLiteral('\t')).toBe("E'\\u0009'");
  });
});
