// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { renderToString } from 'react-dom/server';
import { hydrateRoot, type Root } from 'react-dom/client';
import postcss from 'postcss';
import { afterEach, expect, it, vi } from 'vitest';
import { twoDivisions } from '@participant/__fixtures__/snapshots';
import { PhoneChrome } from '../PhoneChrome';
import { ScheduleBody } from './ScheduleBody';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh: vi.fn() }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it.each([390, 640, 1194])('uses CSS to choose the SSR rows and hydrates without a mismatch at %ipx', async (pixels) => {
  const view = <PhoneChrome code="ssr-schedule" announcements={[]} view="schedule"><ScheduleBody snapshot={twoDivisions()} /></PhoneChrome>;
  const container = document.createElement('div');
  container.innerHTML = renderToString(view);
  document.body.append(container);
  const compact = container.querySelector('[data-schedule-rows="compact"]');
  const wide = container.querySelector('[data-schedule-rows="wide"]');
  expect(wide?.querySelector('[data-wide-match]')).not.toBeNull();
  expect(compact).not.toBeNull();
  expect(container.querySelectorAll('[aria-label="篩選賽程"]')).toHaveLength(1);

  const css = postcss.parse(readFileSync('src/app/p/[slug]/phone/schedule/schedule.module.css', 'utf8'));
  const display = (selector: string, media: string) => {
    let value: string | undefined;
    css.walkRules(selector, (rule) => {
      if (rule.parent?.type === 'atrule' && 'name' in rule.parent && rule.parent.name === 'media' && 'params' in rule.parent && rule.parent.params === media) {
        rule.walkDecls('display', (decl) => { value = decl.value; });
      }
    });
    return value;
  };
  expect(display('.compactRows', 'screen')).toBe('contents');
  expect(display('.wideRows', 'screen')).toBe('none');
  expect(display('.compactRows', 'screen and (min-width: 40rem)')).toBe('none');
  expect(display('.wideRows', 'screen and (min-width: 40rem)')).toBe('contents');

  vi.stubGlobal('matchMedia', () => ({ matches: pixels >= 640, addEventListener() {}, removeEventListener() {} }));
  const recover = vi.fn();
  await act(async () => { root = hydrateRoot(container, view, { onRecoverableError: recover }); });
  expect(recover).not.toHaveBeenCalled();
  expect(container.querySelector('[data-wide-match]') !== null).toBe(pixels >= 640);
  expect(container.querySelector('[data-schedule-rows]')).toBeNull();
});
