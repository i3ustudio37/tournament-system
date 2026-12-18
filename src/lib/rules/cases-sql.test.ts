import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  RULES_SECTIONS_CASES,
  RULES_SECTIONS_FRAGMENT,
  RULES_URL_CASES,
  renderRulesSectionsFixture,
  sqlJsonbExpression,
} from '../../../scripts/pgtap-cases-sql.mjs';

const ROOT = path.resolve(__dirname, '../../..');
const read = (relative: string) => readFileSync(path.join(ROOT, relative), 'utf8');

describe('pgTAP rules sections fragment', () => {
  it('matches sections.cases.json (run node scripts/pgtap-cases-sql.mjs)', () => {
    expect(read(RULES_SECTIONS_FRAGMENT)).toBe(
      renderRulesSectionsFixture(JSON.parse(read(RULES_SECTIONS_CASES)), JSON.parse(read(RULES_URL_CASES))),
    );
  });

  it('is plain ASCII, so no invisible character can hide in it', () => {
    expect(/^[\n\x20-\x7e]*$/.test(read(RULES_SECTIONS_FRAGMENT))).toBe(true);
  });

  it('builds jsonb with SQL expressions and keeps the shorthands compact', () => {
    expect(sqlJsonbExpression(null)).toBe("'null'::jsonb");
    expect(sqlJsonbExpression(false)).toBe("'false'::jsonb");
    expect(sqlJsonbExpression(5)).toBe("'5'::jsonb");
    expect(sqlJsonbExpression('a\u202Eb')).toBe("pg_catalog.to_jsonb(E'a\\u202Eb'::text)");
    expect(sqlJsonbExpression({ repeat: '字', times: 3 })).toBe(
      "pg_catalog.to_jsonb(pg_catalog.repeat(E'\\u5B57'::text, 3))",
    );
    expect(sqlJsonbExpression({ fill: 1, count: 2 })).toBe(
      "(select pg_catalog.jsonb_agg('1'::jsonb) from pg_catalog.generate_series(1, 2))",
    );
    expect(sqlJsonbExpression({ a: [] , b: {} })).toBe(
      "pg_catalog.jsonb_build_object(E'a'::text, '[]'::jsonb, E'b'::text, '{}'::jsonb)",
    );
    const long = sqlJsonbExpression(Array.from({ length: 101 }, () => 0));
    expect(long.startsWith('(pg_catalog.jsonb_build_array(')).toBe(true);
    expect(long).toContain(') || pg_catalog.jsonb_build_array(');
  });
});
