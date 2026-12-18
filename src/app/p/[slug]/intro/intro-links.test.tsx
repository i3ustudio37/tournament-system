// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { IntroPhase, TournamentIntro } from '@/lib/intro/model';
import { IntroPageContent } from './IntroPageContent';

const schedule = '賽程與成績';
const roster = '隊伍名單';
const rules = '競賽規程';

function renderLinks(phase: IntroPhase, schedulePublished: boolean, rulesPublic: boolean) {
  const intro: TournamentIntro = {
    code: 'starfield-cup',
    name: '星芽盃',
    venue: '測試球場',
    dates: [],
    divisionNames: [],
    units: { host: ['測試主辦單位'] },
    registration: {
      opensAt: null, opensImmediately: false, closesAt: null, url: null,
      entryFee: '600 元', contacts: [], phase, open: phase === 'open',
    },
    heroAssetId: '15300000-0000-4000-8000-000000000003',
    content: { version: 1, blocks: [{ type: 'paragraph', children: [{ type: 'text', text: '活動介紹' }] }] },
    schedulePublished,
    rulesPublic,
    hideAt: null,
    indexable: false,
  };
  const html = renderToStaticMarkup(<IntroPageContent intro={intro} />);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const nav = doc.querySelector('nav[aria-label="賽事連結"]');
  const sections = Array.from(doc.querySelector('main')!.children, (child) => child.getAttribute('aria-labelledby') ?? child.getAttribute('aria-label'));
  const compact = doc.querySelector('[data-intro-hero]')?.hasAttribute('data-intro-hero-compact');
  return { nav, sections, compact, links: Array.from(nav?.querySelectorAll('a') ?? []) };
}

it('groups the three links immediately below the published tournament summary', () => {
  const { nav, sections, compact, links } = renderLinks('closed', true, true);
  expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
    [schedule, '/p/starfield-cup'],
    [roster, '/p/starfield-cup?view=info&info=roster'],
    [rules, '/p/starfield-cup/rules'],
  ]);
  expect(nav?.children).toHaveLength(1);
  expect(links.every((link) => link.parentElement === links[0].parentElement)).toBe(true);
  expect(links[0].parentElement).not.toBe(nav);
  expect(sections).toEqual(['intro-title', '賽事連結', 'intro-units', 'intro-registration', '宣傳與活動']);
  expect(compact).toBe(true);
});

it.each([
  [true, false, [schedule, roster]],
  [false, true, [rules]],
  [false, false, []],
] as const)('closed: schedule %s and rules %s retain their visibility conditions', (showSchedule, showRules, names) => {
  const { nav, links } = renderLinks('closed', showSchedule, showRules);
  expect(links.map((link) => link.textContent)).toEqual(names);
  if (names.length === 0) expect(nav).toBeNull();
  else expect(links[0].parentElement).toBe(nav);
});

it.each(['none', 'upcoming', 'open'] as const)('published during %s keeps separate navigation rows', (phase) => {
  const { nav, links } = renderLinks(phase, true, true);
  expect(links.map((link) => link.textContent)).toEqual([schedule, roster, rules]);
  expect(links.every((link) => link.parentElement === nav)).toBe(true);
});

it('keeps the unpublished introduction in its original order and at its original image size', () => {
  const { sections, compact, links } = renderLinks('open', false, true);
  expect(sections).toEqual(['intro-title', 'intro-registration', '宣傳與活動', 'intro-units', '賽事連結']);
  expect(links.map((link) => link.textContent)).toEqual([rules]);
  expect(compact).toBe(false);
});
