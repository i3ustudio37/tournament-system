import { completeSheetClose } from '../test-helpers';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi } from 'vitest';
import type { PublicTournamentV1 } from '@contract/v1';
import { clone } from '@participant/__fixtures__/snapshots';
import { emptyFollows, encodeFollows, FOLLOWS_STORAGE_KEY, followTeam, joinTournament } from '@/lib/public/follows';
import type { PublicBoardView } from '@/lib/public/board';
import { PhoneLiveProvider } from '../live-context';
import { PhoneBoard } from '../PhoneBoard';
import { forgetStage } from './bracket-param';

export const CODE = '2026-open-k3m9px';
export const HREFS: Record<PublicBoardView, string> = {
  now: `/p/${CODE}`, schedule: `/p/${CODE}?view=schedule`, bracket: `/p/${CODE}?view=bracket`,
  standings: `/p/${CODE}?view=standings`, info: `/p/${CODE}?view=info`,
};

/** `twoDivisions()` 的組別 chip 網址（和 `PublicBoard` 用 `canonicalPublicBoardHref` 算的一樣）。 */
export const BRACKET_CHIPS = {
  all: `/p/${CODE}?view=bracket`,
  divisions: { 'div-1': `/p/${CODE}?view=bracket&d=1`, 'div-2': `/p/${CODE}?view=bracket&d=2` },
};

/** 掛在 jsdom 的小工具：每個測試檔自己在 `afterEach` 呼叫 `cleanup`。 */
export function harness() {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  return {
    async mount(node: ReactNode) {
      container = document.createElement('div');
      document.body.append(container);
      root = createRoot(container);
      await act(async () => { root!.render(node); });
    },
    rerender: (node: ReactNode) => act(async () => { root!.render(node); }),
    async unmount() {
      await act(async () => root?.unmount());
      root = null;
      container?.remove();
      container = null;
    },
    async cleanup() {
      await act(async () => root?.unmount());
      root = null;
      container?.remove();
      container = null;
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      localStorage.clear();
      forgetStage();
      window.history.replaceState(null, '', '/');
    },
  };
}

export function board(snapshot: PublicTournamentV1, options: { view?: PublicBoardView; divisionId?: string | null; chips?: boolean } = {}) {
  const { view = 'bracket', divisionId = null, chips = snapshot.schedule.divisions.length > 1 } = options;

  return (
    <PhoneLiveProvider>
      <PhoneBoard snapshot={snapshot} view={view} hrefs={HREFS} divisionId={divisionId} bracketDivisionHrefs={chips ? BRACKET_CHIPS : null} />
    </PhoneLiveProvider>
  );
}

export const q = (selector: string, from: ParentNode = document) => from.querySelector<HTMLElement>(selector);
export const all = (selector: string, from: ParentNode = document) => [...from.querySelectorAll<HTMLElement>(selector)];
export const byLabel = (label: string, from: ParentNode = document) => q(`[aria-label="${label}"]`, from);
export const press = async (el: Element | null) => { await act(async () => {
  // SVG 元素在 jsdom 沒有 click()。
  if (typeof (el as HTMLElement).click === 'function') (el as HTMLElement).click();
  else el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
}); await completeSheetClose(); };
export const buttons = (from: ParentNode = document) => all('button, a', from);
export const pressText = (text: string, from: ParentNode = document) =>
  press(buttons(from).find((el) => el.textContent === text) ?? null);
export const bracket = () => q('[data-phone-bracket]')!;
export const sheet = () => q('dialog[open]:not([data-bracket-fullscreen])');
export const full = () => q('dialog[data-bracket-fullscreen]');
export const pressed = (label: string, from: ParentNode = document) =>
  buttons(from).find((el) => el.textContent === label || el.getAttribute('aria-label') === label)?.getAttribute('aria-pressed');

export const uuid = (n: number) => `5f1d6b2a-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** 把 `team-N` 換成 UUID（只有 UUID 的隊伍 id 才能被追蹤）。 */
export function withUuidTeams(snapshot: PublicTournamentV1, count = 6): PublicTournamentV1 {
  let text = JSON.stringify(snapshot);

  for (let n = 1; n <= count; n++) text = text.replaceAll(`"team-${n}"`, `"${uuid(n)}"`);

  return JSON.parse(text) as PublicTournamentV1;
}

export function follow(snapshot: PublicTournamentV1, ...teamIds: string[]) {
  const { code, name } = snapshot.tournament;
  let state = joinTournament(emptyFollows(), code, name).state;

  for (const id of teamIds) state = followTeam(state, code, name, id, snapshot.teams.map((team) => team.id)).state;
  localStorage.setItem(FOLLOWS_STORAGE_KEY, encodeFollows(state));
}
export const storedTeamIds = () => (JSON.parse(localStorage.getItem(FOLLOWS_STORAGE_KEY) ?? '{"tournaments":[]}').tournaments[0]?.teamIds ?? []) as string[];

/** ResizeObserver 替身：觀察時立刻回報 `sizes`（高度給表格區，寬度給淘汰賽樹）。 */
export const sizes = { height: 400, width: 390 };
export class FakeResizeObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(el: Element) {
    this.cb([{ target: el, contentRect: { height: sizes.height, width: sizes.width } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {}
}

/** 循環賽快照：每組幾隊；每組第 1 場完賽（13:5）、第 2 場進行中（6:4）、第 3 場未開始，之後輪流。隊伍 id 是 UUID，可被追蹤。 */
export function roundRobin(groupSizes: number[], names: string[] = ['甲隊', '乙隊', '丙隊', '丁隊', '戊隊', '己隊', '庚隊', '辛隊']): PublicTournamentV1 {
  const s = clone();
  const base = s.matches.find((m) => m.stageId === 'stage-rr')!;

  s.matches = s.matches.filter((m) => m.stageId !== 'stage-rr');
  s.teams = [];
  s.results.standings = s.results.standings.filter((t) => t.stageId !== 'stage-rr');
  let teamNo = 0;
  let matchNo = 0;
  const grouped = groupSizes.length > 1;

  groupSizes.forEach((size, groupIndex) => {
    const group = groupIndex + 1;
    const ids: string[] = [];

    for (let i = 0; i < size; i++) {
      teamNo++;
      const id = uuid(teamNo);

      ids.push(id);
      s.teams.push({ id, divisionId: 'div-1', name: names[i] ?? `隊${teamNo}`, org: null, seed: null, teamNo, staff: { leader: null, manager: null, coach: null, members: [] } });
    }

    let pair = 0;

    for (let a = 0; a < size; a++) {
      for (let b = a + 1; b < size; b++) {
        matchNo++;
        const state = pair % 3 === 0 ? 'done' : pair % 3 === 1 ? 'playing' : 'pending';

        pair++;
        s.matches.push({
          ...base,
          id: `rr-${group}-${a}-${b}`,
          matchKey: `rr-${group}-${a}-${b}`,
          groupNo: grouped ? group : null,
          matchNo,
          courtNo: (matchNo % 2) + 1,
          teamAId: ids[a],
          teamBId: ids[b],
          scoreA: state === 'pending' ? null : state === 'done' ? 13 : 6,
          scoreB: state === 'pending' ? null : state === 'done' ? 5 : 4,
          status: state,
          scheduledAt: '2026-08-01T01:00:00.000Z',
        });
      }
    }
    s.results.standings.push({
      stageId: 'stage-rr',
      groupNo: grouped ? group : null,
      groupLabel: grouped ? String.fromCharCode(64 + group) : null,
      outstanding: 1,
      guaranteedPlaces: null,
      tiebreakers: ['勝場數'],
      rows: ids.map((teamId, i) => ({ rank: i + 1, teamId, played: 2, won: 2 - (i % 3), lost: i % 3, pointsFor: 20, pointsAgainst: 10, pointsDiff: 10 - i, advancement: null, pointsRatio: 2, decidedBy: null, tieResolution: null, tiebreakValues: null })),
    } as never);
  });

  return s;
}
