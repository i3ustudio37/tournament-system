// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import * as bracketModel from '@participant/model/bracket';
import filterStyles from '@/components/SegmentFilter.module.css';
import capsuleStyles from './capsules.module.css';
import infoStyles from './info/info.module.css';
import bracketStyles from './bracket/bracket.module.css';
import { afterEach, expect, it, vi } from 'vitest';
import { SegmentFilter } from '@/components/SegmentFilter';
import { NeutralSegmented } from '@/components/StageGroupNav';
import { SegmentedControl } from '@/ds';
import { Segmented } from './Capsules';
import { InfoBody } from './info/InfoBody';
import { EliminationBracket } from './bracket/EliminationBracket';
import { clone, elimination } from '@participant/__fixtures__/snapshots';
import { buildCharts } from '@participant/model/bracket';
import { buildLookup } from '@participant/model/view';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => <span>{children}</span> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
// The selected-colour label layer holds inert div copies; real buttons are everything outside it.
const realButtons = (parent: ParentNode) => [...parent.querySelectorAll('button')].filter(button => !button.closest('[data-segment-labels]'));
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const options = [{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }] as const;
function Demo({ kind }: { kind: number }) {
  const [value, onChange] = useState<'a' | 'b'>('a');
  const props = { options, value, onChange };
  if (kind === 0) return <SegmentFilter {...props} label="分段" />;
  if (kind === 1) return <SegmentedControl {...props} options={[...options]} onChange={next => onChange(next as 'a' | 'b')} />;
  if (kind === 2) return <Segmented {...props} accessibilityLabel="分段" />;
  if (kind === 3) return <NeutralSegmented {...props} ariaLabel="分段" />;
  if (kind === 4) return <InfoBody snapshot={clone()} />;
  const snapshot = elimination('double_elim', [{ count: 1, label: '勝部' }, { region: 'losers', count: 1, label: '敗部' }]);
  const chart = buildCharts(snapshot, buildLookup(snapshot)).find(c => c.kind === 'elimination')!;
  return <EliminationBracket chart={chart} wide followed={new Set()} />;
}
// jsdom does not resolve custom properties; use fixed test colors with the actual module selectors.
const moduleSheets = [
  ['src/components/SegmentFilter.module.css', filterStyles],
  ['src/app/p/[slug]/phone/capsules.module.css', capsuleStyles],
  ['src/app/p/[slug]/phone/info/info.module.css', infoStyles],
  ['src/app/p/[slug]/phone/bracket/bracket.module.css', bracketStyles],
] as const;
const testCSS = moduleSheets.map(([path, names]) => (readFileSync(path, 'utf8').match(/[^{}]*\{[^{}]*\}/g) ?? [])
  .filter(rule => rule.includes(':not([data-indicator-ready])') || /background: transparent/.test(rule) && !rule.includes('@'))
  .join('\n').replace(/:global\(([^)]+)\)/g, '$1')
  .replace(/\.([a-zA-Z][\w-]*)/g, (selector, name: string) => names[name] ? `.${names[name]}` : selector)
  .replace(/var\(--(?:accent|text)\)/g, 'rgb(30, 40, 50)')
  .replace(/var\(--surface\)/g, 'rgb(250, 250, 250)')).join('\n');
for (const kind of [0, 1, 2, 3, 4, 5]) {
  it('component '+kind+' keeps the original selected paint until the indicator is placed', async () => {
    const sheet = document.createElement('style'); sheet.textContent = testCSS; document.head.append(sheet);
    try {
      host = document.createElement('div'); document.body.append(host);
      host.innerHTML = renderToString(<Demo kind={kind} />);
      const indicator = host.querySelector<HTMLElement>('[data-segment-indicator]')!;
      const track = indicator.parentElement!;
      const selected = track.querySelector<HTMLButtonElement>('[aria-pressed="true"], [aria-selected="true"]')!;
      expect(track.hasAttribute('data-indicator-ready')).toBe(false);
      expect(indicator.style.visibility).toBe('hidden');
      if (kind === 1 || kind === 3) {
        expect(selected.getAttribute('style')).toContain(kind === 1 ? 'background:var(--accent)' : 'background:var(--surface)');
        if (kind === 3) expect(selected.style.boxShadow).toBe('var(--shadow-sm)');
      } else {
        expect(getComputedStyle(selected).backgroundColor).toBe('rgb(30, 40, 50)');
        if (kind === 0 || kind === 2) expect(getComputedStyle(selected).borderColor).toBe('rgb(30, 40, 50)');
      }
      const errors: unknown[] = [];
      await act(async () => { root = hydrateRoot(host, <Demo kind={kind} />, { onRecoverableError: error => errors.push(error) }); });
      expect(errors).toEqual([]);
      expect(track.getAttribute('data-indicator-ready')).toBe('true');
      expect(indicator.style.visibility).toBe('visible');
      expect(getComputedStyle(selected).backgroundColor).toBe('transparent');
      if (kind === 3) expect(selected.style.boxShadow).toBe('none');
    } finally { sheet.remove(); }
  });
}
it('wide elimination resolves an unset section key before selecting its indicator', async () => {
  const unset = bracketModel.defaultBracketSelection([], new Set());
  expect(unset.sectionKey).toBeUndefined();
  vi.spyOn(bracketModel, 'defaultBracketSelection').mockReturnValueOnce(unset);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Demo kind={5} />));
  const indicator = host.querySelector<HTMLElement>('[data-segment-indicator]')!;
  const buttons = realButtons(indicator.parentElement!);
  expect(indicator.style.visibility).toBe('visible');
  expect(indicator.parentElement!.getAttribute('data-indicator-ready')).toBe('true');
  expect([...buttons].filter(button => button.getAttribute('aria-pressed') === 'true')).toHaveLength(1);
  // Once placed, base labels are all muted; the selected colour lives in the clipped label layer.
  for (const button of buttons) expect(button.getAttribute('data-visual-selected')).toBe('false');
});
for (const kind of [0, 1, 2, 3, 4, 5]) {
  it.each(['fallback', 'reduce', 'spring'])('component '+kind+' preserves immediate semantics with %s', async mode => {
    vi.useFakeTimers();
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn(() => ({ matches: mode === 'reduce' })) });
    const animate = vi.fn((_frames: Keyframe[], _options: KeyframeAnimationOptions) => { void _frames; void _options; return { cancel: vi.fn() }; });
    if (mode !== 'fallback') Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate });
    else delete (Element.prototype as { animate?: unknown }).animate;
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    await act(async () => root.render(<Demo kind={kind} />));
    const indicator = host.querySelector<HTMLElement>('[data-segment-indicator]')!;
    expect(indicator).toBeTruthy(); expect(indicator.style.pointerEvents).toBe('none'); expect(indicator.getAttribute('aria-hidden')).toBe('true');
    const track = indicator.parentElement!;
    const buttons = realButtons(track);
    expect(buttons.length).toBeGreaterThan(1);
    await act(async () => buttons[1].click());
    expect(buttons[1].getAttribute(kind === 4 ? 'aria-selected' : 'aria-pressed')).toBe('true');
    if (mode === 'fallback') expect(animate).not.toHaveBeenCalled();
    if (mode === 'reduce') { expect(animate).toHaveBeenCalledTimes(2); expect(animate).toHaveBeenCalledWith([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'linear' }); }
    if (mode === 'spring') {
      expect(animate.mock.calls[0][1]).toEqual({ duration: 480, easing: 'linear' });
      // The label layer follows the same spring through clip-path; no timer swaps text colour.
      expect(animate.mock.calls[1][1]).toEqual({ duration: 480, easing: 'linear' });
      expect(animate.mock.calls[1][0].at(-1)).toHaveProperty('clipPath');
      expect(animate.mock.calls[1][0].every(frame => !('transform' in frame))).toBe(true);
      // Inline-styled kinds (1, 3) carry colours as var() which jsdom cannot read back; browser shots cover them.
      if (kind !== 1 && kind !== 3) expect(buttons[1].getAttribute('data-visual-selected')).toBe('false');
    }
  });
}
it('continues an interrupted spring from the currently painted geometry and scale', async () => {
  vi.useFakeTimers();
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false }) });
  const cancel = vi.fn();
  const animate = vi.fn((_frames: Keyframe[], _options: KeyframeAnimationOptions) => { void _frames; void _options; return { cancel }; });
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Demo kind={0} />));
  const buttons = realButtons(host), indicator = host.querySelector<HTMLElement>('[data-segment-indicator]')!;
  await act(async () => buttons[1].click());
  // Test-only measured geometry includes fractional CSS pixels, not product spacing.
  // eslint-disable-next-line no-restricted-syntax
  indicator.style.left = '37.5px'; indicator.style.width = '68.25px'; indicator.style.transform = 'matrix(1.08, 0, 0, 0.96, 0, 0)';
  await act(async () => { vi.advanceTimersByTime(32); buttons[0].click(); });
  expect(cancel).toHaveBeenCalledTimes(2);
  const first = animate.mock.calls[2][0][0];
  expect(parseFloat(String(first.left))).toBe(37.5);
  expect(parseFloat(String(first.width))).toBe(68.25);
  expect(first.transform).toBe('scale(1.08, 0.96)');
});

it.each([0, 1, 2, 3, 4, 5])('component %i mirrors every label in an inert selected-colour layer clipped to the pill', async kind => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false }) });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Demo kind={kind} />));
  const labels = host.querySelector<HTMLElement>('[data-segment-labels]')!, track = labels.parentElement!;
  const buttons = realButtons(track), copies = [...labels.querySelectorAll<HTMLElement>(':scope > *')];
  expect(labels.getAttribute('aria-hidden')).toBe('true'); expect(labels.hasAttribute('inert')).toBe(true);
  expect(labels.style.pointerEvents).toBe('none'); expect(labels.style.clipPath).toMatch(/^inset\(/);
  expect(copies.map(copy => copy.textContent)).toEqual(buttons.map(button => button.textContent));
  for (const copy of copies) {
    expect(copy.hasAttribute('aria-pressed') || copy.hasAttribute('aria-selected') || copy.hasAttribute('id')).toBe(false);
    expect(copy.style.position).toBe('absolute'); expect(copy.style.background).toBe('transparent');
  }
  if (kind !== 1 && kind !== 3) for (const copy of copies) expect(copy.getAttribute('data-visual-selected')).toBe('true');
});
it('re-syncs label copies when a label changes without a selection change', async () => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false }) });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  const Changing = ({ label }: { label: string }) => <SegmentFilter options={[{ value: 'a', label }, { value: 'b', label: '乙' }]} value="a" onChange={() => {}} label="分段" />;
  await act(async () => root.render(<Changing label="甲" />));
  await act(async () => root.render(<Changing label="丙" />));
  expect([...host.querySelectorAll('[data-segment-labels] > *')].map(copy => copy.textContent)).toEqual(['丙', '乙']);
});
