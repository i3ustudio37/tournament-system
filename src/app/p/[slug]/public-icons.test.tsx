// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { glyphs } from '@/ds/icons/glyphs';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import type { PublicBoard as PublicBoardData } from '@/lib/public/read';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import { JoinFollowButton } from './JoinFollowButton';
import { LiveStatus } from './LiveStatus';
import { PublicBoard } from './PublicBoard';
import { PublicBracket } from './PublicBracket';
import { PublicNowNext } from './PublicNowNext';
import { PublicRoster } from './PublicRoster';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/p/2026-open-k3m9px',
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const code = '2026-open-k3m9px';
const board = fixtureBoard() as unknown as PublicBoardData;
const basePath = `/p/${code}`;

function fragment(markup: string) {
  const template = document.createElement('template');
  template.innerHTML = markup;
  return template.content;
}

function expectGlyph(icon: Element | null | undefined, name: keyof typeof glyphs, size: number) {
  expect(icon?.getAttribute('width')).toBe(String(size));
  expect(icon?.getAttribute('height')).toBe(String(size));
  expect(icon?.getAttribute('stroke-linecap')).toBe('butt');
  const geometry = glyphs[name];
  const shapes = [...(icon?.querySelectorAll('path, circle, rect, line, polyline') ?? [])];
  expect(shapes.map(shape => shape.localName)).toEqual(geometry.elements.map(shape => shape.tag));
  for (const [index, shape] of geometry.elements.entries()) {
    for (const [attribute, value] of Object.entries(shape.attrs)) {
      expect(shapes[index].getAttribute(attribute.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`))).toBe(String(value));
    }
  }
}

it('renders the 24 px selected tab with a 2.4 stroke in the organizer preview', () => {
  const page = fragment(renderToStaticMarkup(
    <PublicBoard board={board} query={{ view: 'info' }} basePath={basePath} preview />,
  ));
  const selected = page.querySelector('#public-tab-info[aria-selected="true"] svg');
  const unselected = page.querySelector('#public-tab-now[aria-selected="false"] svg');
  expectGlyph(selected, 'tab-info', 24);
  expect(selected?.getAttribute('stroke-width')).toBe('2.4');
  expect(unselected?.getAttribute('stroke-width')).toBe('2');
});

it('renders the public header home link and live status refresh at 22 px', () => {
  const page = fragment(renderToStaticMarkup(<PublicBoard board={board} query={{}} basePath={basePath} />));
  expectGlyph(page.querySelector('a[aria-label="賽事資訊首頁"] svg'), 'home', 22);
  const status = fragment(renderToStaticMarkup(<LiveStatus code={code} readAt={board.readAt} active={false} />));
  expectGlyph(status.querySelector('svg'), 'refresh', 22);
});

it('shows the desktop plus button before joining and the 5071 check after joining', async () => {
  localStorage.clear();
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<JoinFollowButton code={code} name="測試賽事" />));
    const button = container.querySelector('button')!;
    expectGlyph(button.querySelector('svg'), 'plus', 18);

    await act(async () => button.click());
    expectGlyph(container.querySelector('[data-join-follow="joined"] svg'), 'check', 18);
    expect(container.textContent).toContain('已加入我的賽況');
  } finally {
    await act(async () => root.unmount());
    localStorage.clear();
  }
});

it('shows a 20 px search glyph and swaps the roster card chevrons on toggle', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <PublicRoster teams={[{ ...EMPTY_TEAM_STAFF, id: 'team-a', name: '甲隊', org: null, divisionName: null }]}
        divisionPills={[]} groupByDivision={false} />,
    ));
    expectGlyph(container.querySelector('label svg'), 'search', 20);
    const toggle = container.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    expectGlyph(toggle.querySelector('svg'), 'chevron-down', 18);
    await act(async () => toggle.click());
    expectGlyph(toggle.querySelector('svg'), 'chevron-up', 18);
  } finally {
    await act(async () => root.unmount());
  }
});

it('renders the finished empty state with a 40 px flag', () => {
  const page = fragment(renderToStaticMarkup(<PublicNowNext now={[]} next={[]} courtNames={new Map()} complete />));
  expectGlyph(page.querySelector('[aria-label="全部比賽已結束"] svg'), 'finish-flag', 40);
});

it('uses champion gold only on the champion card icon', () => {
  const css = readFileSync(resolve(__dirname, 'board.module.css'), 'utf8');
  const icon = css.match(/\.championIcon\s*\{([^}]*)\}/)?.[1];
  const name = css.match(/\.championName\s*\{([^}]*)\}/)?.[1];
  expect(icon).toMatch(/color:\s*var\(--champion-gold\)/);
  expect(icon).not.toContain('var(--success)');
  expect(name).toBeDefined();
  expect(name).not.toMatch(/(?:^|;)\s*color\s*:/);
});

it('renders a gold crown while the knockout champion keeps the team text color', () => {
  const stage = board.stages.find(stage => stage.format === 'single_elim')!;
  const final = board.matches.find(match => match.stageId === stage.id)!;
  const page = fragment(renderToStaticMarkup(
    <PublicBracket basePath={basePath} teams={board.teams} entries={[]} stages={[stage]}
      matches={[{ ...final, teamAId: 'team-1', teamBId: 'team-2', scoreA: 13, scoreB: 8, status: 'done' }]} />,
  ));
  const champion = [...page.querySelectorAll('p')].find(p => p.textContent === '決賽冠軍 · 甲隊');
  const crown = champion?.querySelector('svg');
  expect(crown?.getAttribute('width')).toBe('18');
  expect(crown?.getAttribute('stroke')).toBe('var(--champion-gold)');
  expect(champion?.style.color).toBe('');
});
