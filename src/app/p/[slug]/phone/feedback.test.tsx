// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { twoDivisions } from '@participant/__fixtures__/snapshots';
import type { PublicTournamentV1 } from '@contract/v1';
import { buildLookup, matchRow } from '@participant/model/view';
import { matchLineContext } from '@participant/model/now';
import { MatchLine } from './now/MatchLine';
import { WideMatchRow } from './schedule/WideMatchRow';
import { matchDisplay, SCHEDULE_DISPLAY } from './match-display';
import { useMatchFeedback } from './useMatchFeedback';
import { PhoneTabTransition } from './PhoneTabTransition';
import { useSheetMotion } from '@/lib/ui/sheet-motion';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
async function render(node: React.ReactNode) {
  if (!host) { host = document.createElement('div'); document.body.append(host); root = createRoot(host); }
  await act(async () => root.render(node));
}
afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); host = undefined!; vi.useRealTimers(); vi.restoreAllMocks(); });
function Rows({ snapshot, mode = 'compact' }: { snapshot: PublicTournamentV1; mode?: 'compact' | 'wide' | 'now' }) {
  const lookup = buildLookup(snapshot);
  const feedback = useMatchFeedback(snapshot, snapshot.matches.map(match => ({ id: match.id, value: matchDisplay(matchRow(lookup, match, snapshot.timeZone), matchLineContext(snapshot, match, lookup), mode === 'now' ? {} : SCHEDULE_DISPLAY) })));
  return <>{snapshot.matches.map(match => {
    const row = { ...matchRow(lookup, match, snapshot.timeZone), lineContext: matchLineContext(snapshot, match, lookup) };
    const generation = feedback.ids.has(row.id) ? feedback.generation : undefined;
    return mode === 'wide'
      ? <WideMatchRow key={row.id} row={row} generation={generation} followed={new Set()} first={false} onTeam={() => {}} />
      : <MatchLine key={row.id} row={row} generation={generation} context={row.lineContext} {...(mode === 'now' ? {} : SCHEDULE_DISPLAY)} />;
  })}</>;
}
const snapshot = () => twoDivisions();
const lights = () => host.querySelectorAll('[data-match-feedback]');
it('first load, equal snapshots, unrelated labels and remounts never highlight', async () => {
  const first = snapshot(); await render(<Rows snapshot={first} />); expect(lights()).toHaveLength(0);
  const equal = structuredClone(first); await render(<Rows snapshot={equal} />); expect(lights()).toHaveLength(0);
  equal.matches[0].label = 'changed'; await render(<Rows snapshot={structuredClone(equal)} />); expect(lights()).toHaveLength(0);
  equal.matches[0].scoreA = 9; await render(<Rows key="new-tab" snapshot={equal} />); expect(lights()).toHaveLength(0);
});
it.each(['compact', 'wide', 'now'] as const)('%s playing score changes do not highlight', async mode => {
  const first = snapshot(); first.matches[0].status = 'playing';
  first.matches[0].scoreA = 3; first.matches[0].scoreB = 2;
  await render(<Rows snapshot={first} mode={mode} />);
  const text = host.textContent;
  const next = structuredClone(first); next.matches[0].scoreA = 4;
  await render(<Rows snapshot={next} mode={mode} />); expect(lights()).toHaveLength(0);
  expect(host.textContent).toBe(text);
});
it.each(['compact', 'wide'] as const)('%s shows and highlights scores when playing becomes done', async mode => {
  const first = snapshot(); first.matches[0].status = 'playing';
  first.matches[0].scoreA = 4; first.matches[0].scoreB = 2;
  await render(<Rows snapshot={first} mode={mode} />);
  const next = structuredClone(first); next.matches[0].status = 'done';
  await render(<Rows snapshot={next} mode={mode} />);
  expect(lights()).toHaveLength(1); expect(host.textContent).toContain('4 : 2');
});
it.each(['compact', 'wide', 'now'] as const)('%s court and visible match number changes highlight', async mode => {
  const first = snapshot(); await render(<Rows snapshot={first} mode={mode} />);
  const court = structuredClone(first); court.matches[0].courtNo = 99;
  await render(<Rows snapshot={court} mode={mode} />); expect(lights()).toHaveLength(1);
  const context = structuredClone(court); context.matches[0].matchNo = 999;
  await render(<Rows snapshot={context} mode={mode} />); expect(lights()).toHaveLength(1);
});
it('new scores highlight, a second score replaces the overlay generation, equal data clears it', async () => {
  const first = snapshot(); first.matches[0].status = 'done'; await render(<Rows snapshot={first} />);
  const next = structuredClone(first); next.matches[0].scoreA = 8; await render(<Rows snapshot={next} />);
  expect(lights()).toHaveLength(1); const overlay = lights()[0];
  const again = structuredClone(next); again.matches[0].scoreA = 9; await render(<Rows snapshot={again} />);
  expect(lights()).toHaveLength(1); expect(lights()[0]).not.toBe(overlay);
  await render(<Rows snapshot={structuredClone(again)} />); expect(lights()).toHaveLength(0);
});
it.each(['scoreB', 'status', 'courtNo'] as const)('%s changes highlight', async field => {
  const first = snapshot(); first.matches[0].status = 'done'; await render(<Rows snapshot={first} />);
  const next = structuredClone(first);
  if (field === 'status') next.matches[0].status = first.matches[0].status === 'done' ? 'playing' : 'done';
  else next.matches[0][field] = (first.matches[0][field] ?? 0) + 1;
  await render(<Rows snapshot={next} />); expect(lights()).toHaveLength(1);
});
it('more than six changes suppress the whole batch', async () => {
  const first = snapshot(); first.matches = Array.from({ length: 7 }, (_, i) => ({ ...first.matches[0], status: 'done', id: String(i) }));
  await render(<Rows snapshot={first} />);
  const next = structuredClone(first); next.matches.forEach(m => { m.scoreA = 99; });
  await render(<Rows snapshot={next} />); expect(lights()).toHaveLength(0);
});
it('hidden changes do not count toward the six-row batch limit', async () => {
  const first = snapshot(); first.matches = Array.from({ length: 8 }, (_, i) => ({ ...first.matches[0], status: i === 0 ? 'done' : 'playing', id: String(i) }));
  await render(<Rows snapshot={first} />);
  const next = structuredClone(first); next.matches.forEach(m => { m.scoreA = 99; });
  await render(<Rows snapshot={next} />); expect(lights()).toHaveLength(1);
});
it('changing the view without a new server snapshot does not highlight', async () => {
  const first = snapshot(); first.matches[0].status = 'done'; first.matches[0].scoreA = 13;
  await render(<Rows snapshot={first} mode="now" />);
  await render(<Rows snapshot={first} mode="compact" />); expect(lights()).toHaveLength(0);
});
it('now rows never highlight hidden completed score corrections', async () => {
  const first = snapshot(); first.matches[0].status = 'done';
  await render(<Rows snapshot={first} mode="now" />);
  const next = structuredClone(first); next.matches[0].scoreA = 99;
  await render(<Rows snapshot={next} mode="now" />); expect(lights()).toHaveLength(0);
});
it('tab content enters only after a view change, never on first load or refresh', async () => {
  await render(<PhoneTabTransition view="now"><span>now</span></PhoneTabTransition>);
  expect(host.querySelector('[data-entering]')).toBeNull();
  await render(<PhoneTabTransition view="schedule"><span>schedule</span></PhoneTabTransition>);
  const body = host.firstElementChild; expect(body?.hasAttribute('data-entering')).toBe(true);
  await render(<PhoneTabTransition view="schedule"><span>refreshed</span></PhoneTabTransition>);
  expect(host.firstElementChild).toBe(body);
  await render(<PhoneTabTransition view="now"><span>now</span></PhoneTabTransition>);
  expect(host.firstElementChild).not.toBe(body);
});
it.each([undefined, 120])('reduced sheet close waits %s ms (default remains 1)', async delay => {
  vi.useFakeTimers(); vi.stubGlobal('matchMedia', () => ({ matches: true })); const close = vi.fn();
  function Sheet() { const panel = useRef<HTMLDivElement>(null); const motion = useSheetMotion(panel, close, true, delay); return <div ref={panel}><button onClick={motion.close}>close</button></div>; }
  await render(<Sheet />); await act(async () => host.querySelector('button')!.click());
  await act(async () => vi.advanceTimersByTime((delay ?? 1) - 1)); expect(close).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(1)); expect(close).toHaveBeenCalledOnce(); vi.unstubAllGlobals();
});
it('feedback CSS preserves press, color and opacity timing with reduced-motion opt-ins', () => {
  const css = (file: string) => readFileSync(`src/app/p/[slug]/phone/${file}`, 'utf8');
  for (const file of ['info/info.module.css', 'capsules.module.css']) {
    expect(css(file)).toContain('transform: scale(var(--press-scale))');
    expect(css(file)).toContain('transform var(--dur-fast) var(--ease-out)');
    expect(css(file)).toContain('--follow-color-duration: var(--dur-fade-fast)');
    expect(css(file)).toContain('border-color var(--follow-color-duration) var(--ease-standard)');
  }
  expect(css('info/info.module.css')).toContain('transition: background-color var(--dur-fade-fast) var(--ease-standard)');
  expect(css('capsules.module.css')).toContain('.overlay[data-leaving] .big, .overlay[data-leaving] .header,');
  expect(css('feedback.module.css')).toContain('0%, 71.4% { opacity: 1; }');
  expect(css('feedback.module.css')).toContain('420ms var(--ease-standard) 0s 1 both !important');
});
