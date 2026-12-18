// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { PublicBoard } from '../../PublicBoard';
import { scheduleFilterKey } from './schedule-store';

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
}));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return {
    default: ({ href, onNavigate, onClick, ...props }: ComponentProps<'a'> & { onNavigate?: () => void; scroll?: boolean }) => {
      delete props.scroll;
      return createElement('a', {
        ...props, href, onClick(event) {
          onClick?.(event);
          if (event.defaultPrevented) return;
          event.preventDefault();
          onNavigate?.();
        },
      });
    },
  };
});
vi.mock('../../LiveStatus', () => ({ LiveStatus: () => null }));
vi.mock('../../OfflineSnapshot', () => ({ BoardOfflineSnapshot: () => null }));
// The hidden desktop diagram measures SVG text with getBBox, which jsdom lacks.
vi.mock('@/components/RRDiagram', () => ({ RRDiagram: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const board = fixtureBoard();
const firstDivision = board.schedule.divisions[0];
board.schedule.divisions.push(
  { ...firstDivision, id: 'div-2', divisionOrder: 2, name: '女子組' },
  { ...firstDivision, id: 'div-3', divisionOrder: 3, name: '青年組' },
);
const code = board.tournament.publicSlug;
const basePath = `/p/${code}`;
let root: Root;
let container: HTMLDivElement;

function renderHref(href: string) {
  window.history.replaceState(null, '', href);
  const query = Object.fromEntries(new URLSearchParams(window.location.search));
  root.render(<PublicBoard board={board} query={query} basePath={basePath} viewer />);
}

function open(search: string) {
  return act(async () => { renderHref(`${basePath}${search}`); });
}

function follow(anchor: HTMLAnchorElement) {
  const href = anchor.href;
  return act(async () => {
    anchor.click();
    // Next calls onNavigate first, then renders the server page against the destination URL.
    renderHref(href);
  });
}

function anchor(selector: string) {
  const element = container.querySelector<HTMLAnchorElement>(selector);
  if (element === null) throw new Error(`Missing link: ${selector}`);
  return element;
}

const tab = (view: string) => anchor(`[data-phone-tab-bar] a#phone-tab-${view}`);
const params = (link: HTMLAnchorElement) => new URL(link.href).searchParams;
const divisionLinks = () => [...container.querySelectorAll<HTMLAnchorElement>('[data-phone-schedule] a[role="checkbox"]')];
const checkedDivisions = () => divisionLinks().filter((link) => link.getAttribute('aria-checked') === 'true').map((link) => link.textContent);

function chip(name: string) {
  const link = divisionLinks().find((item) => item.textContent === name);
  if (link === undefined) throw new Error(`Missing schedule division: ${name}`);
  return link;
}

function expectTabDivisions(divisionOrder: string | null) {
  const tabs = [...container.querySelectorAll<HTMLAnchorElement>('[data-phone-tab-bar] a[role="tab"]')];
  expect(tabs).toHaveLength(5);
  expect(tabs.map((link) => params(link).get('d'))).toEqual(Array(5).fill(divisionOrder));
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  router.replace.mockImplementation(renderHref);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.clearAllMocks();
});

describe('PublicBoard phone schedule links', () => {
  it.each(['bracket', 'standings'])('omits the implicit first division from every %s tab href', async (view) => {
    await open(`?view=${view}`);
    expect(tab(view).getAttribute('aria-selected')).toBe('true');
    expectTabDivisions(null);
  });

  it.each(['bracket', 'standings'])('carries an explicit division in every %s tab href', async (view) => {
    await open(`?view=${view}&d=2`);
    expect(tab(view).getAttribute('aria-selected')).toBe('true');
    expectTabDivisions('2');
  });

  it.each([
    { name: '全部組別', sd: 'all', checked: ['全部組別'] },
    { name: '青年組', sd: '1,3', checked: ['公開組', '青年組'] },
  ])('keeps the shared d when selecting $name', async ({ name, sd, checked }) => {
    await open('?view=schedule&d=2&sd=1');
    expect(checkedDivisions()).toEqual(['公開組']);
    const link = chip(name);
    expect(params(link).get('d')).toBe('2');
    expect(params(link).get('sd')).toBe(sd);
    await follow(link);
    expect(checkedDivisions()).toEqual(checked);
    expectTabDivisions('2');
  });

  it('links the selected single division, then keeps all divisions on a round trip through bracket', async () => {
    await open('?view=schedule');
    await follow(chip('女子組'));
    expect(checkedDivisions()).toEqual(['女子組']);
    expect(params(tab('bracket')).get('d')).toBe('2');

    await follow(chip('全部組別'));
    expect(checkedDivisions()).toEqual(['全部組別']);
    expect(params(tab('bracket')).get('d')).toBe('2');
    await follow(tab('bracket'));
    expect(anchor('[data-phone-bracket] a[aria-current="true"]').textContent).toBe('女子組');
    expect(params(tab('schedule')).get('d')).toBe('2');
    await follow(tab('schedule'));
    expect(checkedDivisions()).toEqual(['全部組別']);
  });

  it('keeps all divisions after opening bracket without d and returning directly to schedule', async () => {
    await open('?view=schedule&sd=all');
    await open('?view=bracket');
    expect(anchor('[data-phone-bracket] a[aria-current="true"]').textContent).toBe('公開組');
    expect(params(tab('schedule')).has('d')).toBe(false);
    await follow(tab('schedule'));
    expect(checkedDivisions()).toEqual(['全部組別']);
  });

  it('keeps all divisions on a round trip through bracket and info without d', async () => {
    await open('?view=schedule&sd=all');
    await open('?view=bracket');
    expectTabDivisions(null);
    await follow(tab('info'));
    expect(tab('info').getAttribute('aria-selected')).toBe('true');
    expectTabDivisions(null);
    await follow(tab('schedule'));
    expect(checkedDivisions()).toEqual(['全部組別']);
  });

  it('replaces the URL for a restored single division and renders its bracket href', async () => {
    localStorage.setItem(scheduleFilterKey(code), JSON.stringify({ divisionIds: ['div-2'], linkedD: null }));
    await open('?view=schedule');
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(`${basePath}?view=schedule&d=2`, { scroll: false });
    expect(checkedDivisions()).toEqual(['女子組']);
    expect(params(tab('bracket')).get('d')).toBe('2');
  });
});
