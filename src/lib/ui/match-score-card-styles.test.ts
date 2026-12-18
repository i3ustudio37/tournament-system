import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const component = readFileSync(
  new URL('../../app/(app)/t/[id]/scoring/MatchScoreCard.tsx', import.meta.url),
  'utf8',
);
const css = readFileSync(
  new URL('../../app/(app)/t/[id]/scoring/scoring.module.css', import.meta.url),
  'utf8',
);
const usedClasses = [...new Set(
  [...component.matchAll(/\bstyles\.([A-Za-z_]\w*)/g)].map((match) => match[1]),
)];
const definedClasses = new Set(
  [...css.matchAll(/([^{}]+)\{/g)].flatMap(([, selector]) =>
    [...selector.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((match) => match[1]),
  ),
);

it.each(usedClasses)('defines MatchScoreCard styles.%s in scoring.module.css', (className) => {
  expect(definedClasses.has(className)).toBe(true);
});
