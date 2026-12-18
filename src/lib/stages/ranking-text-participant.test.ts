import { expect, it } from 'vitest';
import { WHOLE_TABLE_RATIO_STEP as APP_STEP } from '@participant/model/ranking';
import { WHOLE_TABLE_RATIO_STEP as WEB_STEP } from './ranking-text';

it('keeps the participant model whole-table ratio step identical to the web contract wording', () => {
  expect(APP_STEP).toBe(WEB_STEP);
});
