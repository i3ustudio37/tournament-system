// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { elimination, swissFixture } from '@participant/__fixtures__/snapshots';
import { board, harness, q } from './test-utils';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), useSearchParams: () => new URLSearchParams(window.location.search), usePathname: () => '/p/test' }));
vi.mock('next/link', async () => { const { createElement } = await import('react'); return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) }; });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = harness();
afterEach(h.cleanup);
const css = (file: string) => readFileSync(join(process.cwd(), 'src/app/p/[slug]/phone/bracket', file), 'utf8');

it('keeps round headings and the short tree canvas inside a horizontal surface that fills the panel', async () => {
  window.history.replaceState(null, '', '/p/test?view=bracket&stage=stage-ko');
  await h.mount(board(elimination('single_elim', [{ count: 2, label: '4 強' }, { count: 1, label: '決賽' }])));
  const tree = q('[data-bracket-tree]')!;
  expect(tree.querySelector('[data-tree-heading-row]')).not.toBeNull();
  expect(css('bracket.module.css')).toMatch(/\.treeCanvas\s*\{[^}]*min-height:\s*100%/);
  // 原生左右滑（不攔截 touch、不限制 touch-action），一次只跳一輪。
  expect(css('bracket.module.css')).not.toMatch(/\.treeScroll\s*\{[^}]*touch-action/);
  expect(css('bracket.module.css')).toMatch(/\.snapPoint\s*\{[^}]*scroll-snap-stop:\s*always/);
});

it('gives empty Swiss columns a horizontal surface down to the panel bottom without stretching short columns', async () => {
  window.history.replaceState(null, '', '/p/test?view=bracket&stage=stage-sw1');
  await h.mount(board(swissFixture));
  expect(q('[data-swiss-pages]')).not.toBeNull();
  expect(css('swiss.module.css')).toMatch(/\.pages\s*\{[^}]*min-height:\s*var\(--swiss-panel-height/);
  expect(css('swiss.module.css')).toMatch(/\.pages\s*\{[^}]*align-items:\s*flex-start/);
  expect(css('swiss.module.css')).not.toMatch(/\.pages\s*\{[^}]*touch-action/);
  expect(css('swiss.module.css')).toMatch(/\.snap\s*\{[^}]*scroll-snap-stop:\s*always/);
});
