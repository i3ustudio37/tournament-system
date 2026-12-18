// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { writeFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { StageChart } from '@/app/(board)/board/[id]/charts/StageChart';
import { roundRobinCycleFixture } from '@/app/style-check/organizer-v2/round-robin-cycles/fixture';
import { buildOpsView } from '@/lib/board/ops-model';
import { toBoardPublicSnapshot } from '@/lib/board/public-shape';
import { PublicBracket } from '@/app/p/[slug]/PublicBracket';
import { BracketBody } from '@/app/p/[slug]/phone/bracket/BracketBody';
import { PhoneChrome } from '@/app/p/[slug]/phone/PhoneChrome';

const flag = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/lib/engine/round-robin-cycles', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/engine/round-robin-cycles')>(),
  get ROUND_ROBIN_CYCLES_ENABLED() { return flag.enabled; },
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/p/specimen',
  useRouter: () => ({ refresh() {}, push() {} }),
}));
vi.mock('next/link', () => ({ default: 'a' }));

it('matches the round-robin HTML baseline with one team name per phone table row', () => {
  const output: Record<string, string> = {};
  for (const [teams, groups] of [[3, 1], [9, 2], [6, 1]]) {
    // The same single-cycle matches are used for both branches. With the flag
    // off, also feed a stored multi-cycle setting to exercise the gate.
    const { snapshot, stage, ops } = roundRobinCycleFixture(teams, 1, 'first-live', groups);
    for (const enabled of [false, true]) {
      flag.enabled = enabled;
      const stages = [{ ...stage, config: { ...stage.config, cycleCount: enabled ? 1 : 3 } }];
      const source = { ...snapshot, stages };
      const wire = toBoardPublicSnapshot(source, ops);
      const chart = buildOpsView(source, ops, undefined, wire).charts?.[0];
      const key = `${teams}/${groups}/${enabled}`;
      output[`desktop/${key}`] = renderToStaticMarkup(createElement(PublicBracket, {
        basePath: '/p/specimen', viewer: true, now: new Date('2026-08-01T02:00:00Z'),
        stages, matches: source.matches, teams: source.teams, entries: ops.entries,
      }));
      output[`phone/${key}`] = renderToStaticMarkup(createElement(PhoneChrome, {
        code: wire.tournament.code, view: 'bracket', announcements: [],
      }, createElement(BracketBody, { snapshot: wire, standingsHref: '/p/specimen?view=standings' })))
        // The dedicated diagram tests cover the new focus line. Keep comparing the remaining HTML byte for byte.
        .replace(/<line data-edge-focus="true"[^>]*><\/line>/g, '');
      output[`board/${key}`] = renderToStaticMarkup(createElement(StageChart, {
        chart, initialUi: { mode: 'table' }, nextRound: null, onMatch() {}, onDrawNext() {},
      }));
    }
  }
  const raw = JSON.stringify(output);
  if (process.env.STM_S4B_BASELINE_OUTPUT) writeFileSync(process.env.STM_S4B_BASELINE_OUTPUT, raw);
  expect(Object.keys(output)).toHaveLength(18);
  // The phone chart filters and public matchup lists render 5071 chevrons.
  expect(createHash('sha256').update(raw).digest('hex')).toBe('d48c7bd31021c829dcf92c958829677635e5e5911a4546cf772ed9a8dd69d25b');
});
