/* eslint-disable no-restricted-syntax -- Verify the explicitly required pixel geometry in CSS, not product spacing literals. */
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { expect, it } from 'vitest';

const css = postcss.parse(readFileSync(new URL('./bracket.module.css', import.meta.url), 'utf8'));
function value(selector: string, property: string) {
  let result = '';
  css.walkRules(selector, rule => { rule.walkDecls(property, decl => { result = decl.value; }); });
  return result;
}

it.each([[3, 208], [4, 164], [5, 120], [6, 76], [8, 72]])('reserves 44px per score column for %i teams within 340px', (teams, expected) => {
  expect(value('.compactTable .headCell, .compactTable .cell', 'flex')).toBe('0 0 44px');
  const basis = value('.compactNames', 'flex');
  expect(basis).toBe('0 0 max(72px, calc(100% - 44px * var(--rr-columns)))');
  // Resolve the actual CSS expression for a 340px containing block.
  const expression = basis.slice(4).replace('calc(', '(').replace('100%', '340').replaceAll('px', '').replace('var(--rr-columns)', String(teams));
  expect(Function(`return Math.${expression}`)()).toBe(expected);
});

it('contains overflow in the score region and keeps narrow draw badges within 44px', () => {
  expect(value('.compactScores', 'overflow-x')).toBe('auto');
  expect(value('.compactScores', 'min-width')).toBe('0');
  expect(value('.compactScores', 'overscroll-behavior-x')).toBe('contain');
  expect(value('.compactTable [data-draw-score]', 'font-size')).toBe('10px');
  expect(value('.compactTable [data-draw-score] > span', 'padding-inline')).toBe('1px');
});
