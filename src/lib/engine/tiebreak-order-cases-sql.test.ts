import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import {
  ORDER_RANK_CASES,
  ORDER_RANK_FRAGMENT,
  renderOrderRankFixture,
} from '../../../scripts/pgtap-cases-sql.mjs';

const ROOT = path.resolve(__dirname, '../../..');
const read = (relative: string) => readFileSync(path.join(ROOT, relative), 'utf8');

it('keeps the pgTAP ranking fixture in sync with the shared cases (run node scripts/pgtap-cases-sql.mjs)', () => {
  expect(read(ORDER_RANK_FRAGMENT)).toBe(renderOrderRankFixture(JSON.parse(read(ORDER_RANK_CASES))));
});
