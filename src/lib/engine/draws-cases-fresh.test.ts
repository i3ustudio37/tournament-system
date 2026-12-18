import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DRAWS_FRAGMENT, renderDrawsFixture } from '../../../scripts/pgtap-cases-sql.mjs';
import cases from './draws.cases.json';

describe('shared draw cases SQL fragment', () => {
  it('matches every JSON case exactly', () => {
    expect(readFileSync(DRAWS_FRAGMENT, 'utf8')).toBe(renderDrawsFixture(cases));
  });
  it('contains only printable ASCII', () => {
    expect(/^[\n\x20-\x7e]*$/.test(readFileSync(DRAWS_FRAGMENT, 'utf8'))).toBe(true);
  });
});
