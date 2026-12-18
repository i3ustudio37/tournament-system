/**
 * 賽程圖 on the public board — the pure half.
 *
 * Which round-robin view a group opens on, how the visitor's choice is
 * remembered, the text a phone cross-table cell shows, and how a single
 * elimination draw is cut into one tab per round for phones. The components in
 * `src/app/p/[slug]/` only draw what these return.
 */

import type { CrossCell } from '@/app/(app)/t/[id]/bracket/model';
import type { BracketMatchNode } from '@/components/BracketTree';
import { RR_DIAGRAM_SIZES } from '@/components/rr-diagram-model';
import { parseBracketKey } from '@/lib/stages/bracket';

import { bracketRoundLabel, lastWinnersRound } from './bracket-rounds';

export { knockoutRoundLabel } from './bracket-rounds';

// ---------------------------------------------------------------------------
// Round robin: 圖／表／列表
// ---------------------------------------------------------------------------

export type PublicRoundRobinView = 'diagram' | 'table' | 'list';

/**
 * What is remembered: one of the views, or 圖＋表 — the diagram beside the
 * table, offered only from 64rem, where there is room for both.
 */
export type PublicRoundRobinStoredView = PublicRoundRobinView | 'pair';

const VIEW_LABELS: Record<PublicRoundRobinView, string> = { diagram: '圖', table: '表', list: '列表' };

/** One key per board, shared by every group on it. */
export function publicRoundRobinViewStorageKey(basePath: string): string {
  return `public-rr-view:${basePath}`;
}

/** `RRDiagram` draws 3–6 teams; anything else has no 圖. */
export function hasRoundRobinDiagram(teamCount: number): boolean {
  return teamCount >= RR_DIAGRAM_SIZES.min && teamCount <= RR_DIAGRAM_SIZES.max;
}

/** 3–5 teams open on the diagram; 6 or more (and fewer than 3) on the table. */
export function defaultRoundRobinView(teamCount: number): PublicRoundRobinView {
  return teamCount >= RR_DIAGRAM_SIZES.min && teamCount <= 5 ? 'diagram' : 'table';
}

/** The segmented choices for a group, in order. */
export function roundRobinViewOptions(teamCount: number): { value: PublicRoundRobinView; label: string }[] {
  const views: PublicRoundRobinView[] = hasRoundRobinDiagram(teamCount) ? ['diagram', 'table', 'list'] : ['table', 'list'];

  return views.map((value) => ({ value, label: VIEW_LABELS[value] }));
}

function isRoundRobinView(value: unknown): value is PublicRoundRobinView {
  return value === 'diagram' || value === 'table' || value === 'list';
}

function isStoredRoundRobinView(value: unknown): value is PublicRoundRobinStoredView {
  return value === 'pair' || isRoundRobinView(value);
}

/** The desktop switch: 圖＋表 first when the group has a 圖, then the usual three. */
export function roundRobinWideViewOptions(teamCount: number): { value: PublicRoundRobinStoredView; label: string }[] {
  const options: { value: PublicRoundRobinStoredView; label: string }[] = roundRobinViewOptions(teamCount);

  return hasRoundRobinDiagram(teamCount) ? [{ value: 'pair', label: '圖＋表' }, ...options] : options;
}

/**
 * The view a group shows from 64rem: the remembered one when this group offers
 * it there, otherwise 圖＋表 when it has a 圖, otherwise its usual default.
 */
export function resolveRoundRobinWideView(stored: unknown, teamCount: number): PublicRoundRobinStoredView {
  if (isStoredRoundRobinView(stored) && roundRobinWideViewOptions(teamCount).some((option) => option.value === stored)) return stored;

  return hasRoundRobinDiagram(teamCount) ? 'pair' : defaultRoundRobinView(teamCount);
}

/**
 * The view a group shows: the remembered one when it is a view this group
 * offers, otherwise the group's default. A remembered 圖 does not force a
 * 7-team group onto a drawing it cannot have.
 */
export function resolveRoundRobinView(stored: unknown, teamCount: number): PublicRoundRobinView {
  if (isRoundRobinView(stored) && roundRobinViewOptions(teamCount).some((option) => option.value === stored)) return stored;

  return defaultRoundRobinView(teamCount);
}

/** The subset of `Storage` used here, so tests can hand in one that throws. */
export interface ViewStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The remembered view, or null when there is none or storage cannot be read. */
export function readRoundRobinView(storage: ViewStorage | null | undefined, key: string): PublicRoundRobinStoredView | null {
  try {
    const value = storage?.getItem(key) ?? null;

    return isStoredRoundRobinView(value) ? value : null;
  } catch {
    return null;
  }
}

/** Remember `view`; false when storage refused it (private window, full quota). */
export function writeRoundRobinView(storage: ViewStorage | null | undefined, key: string, view: PublicRoundRobinStoredView): boolean {
  if (!storage) return false;

  try {
    storage.setItem(key, view);
    return true;
  } catch {
    return false;
  }
}

/**
 * What a phone cross-table cell shows: the score only, from the row team's
 * side, without the spaces (`13:7`). Unplayed fixtures show `—`, as everywhere
 * else on the board; a walkover keeps its word.
 */
export function compactCrossCellText(cell: Pick<CrossCell, 'text' | 'status' | 'outcome'>): string {
  if (cell.outcome === 'walkover' || cell.status === 'nop') return cell.text;
  if (cell.status === 'sched') return '—';

  return cell.status === 'done' && cell.outcome === 'draw' ? cell.text.replace(/\s*:\s*/, '和') : cell.text.replace(/\s+/g, '');
}

// ---------------------------------------------------------------------------
// Single elimination: one tab per round on phones
// ---------------------------------------------------------------------------

export interface KnockoutRoundTab {
  /** `winners:1`, …, or `placement`. */
  id: string;
  /** 16 強／8 強／4 強／決賽／名次賽. */
  label: string;
  /** The round's nodes, top to bottom. */
  nodes: BracketMatchNode[];
}

/**
 * The tabs a single elimination draw gets on a phone: one per winners' round,
 * named by how many teams are left in it, and one 名次賽 tab holding every
 * placement match. Keys that are not part of the draw are left out.
 */
export function knockoutRoundTabs(nodes: readonly BracketMatchNode[]): KnockoutRoundTab[] {
  const positioned = nodes.flatMap((node) => {
    const position = parseBracketKey(node.key);

    return position === null ? [] : [{ node, position }];
  });
  const winners = positioned.filter((entry) => entry.position.region === 'winners');
  const lastRound = lastWinnersRound(winners.map((entry) => entry.position));
  const byIndex = (left: (typeof positioned)[number], right: (typeof positioned)[number]) =>
    left.position.round - right.position.round || left.position.index - right.position.index;
  const tabs: KnockoutRoundTab[] = [];

  for (let round = 1; round <= lastRound; round += 1) {
    const inRound = winners.filter((entry) => entry.position.round === round).sort(byIndex);
    if (inRound.length > 0) tabs.push({ id: `winners:${round}`, label: bracketRoundLabel('single_elim', { region: 'winners', round }, lastRound), nodes: inRound.map((entry) => entry.node) });
  }

  const placement = positioned.filter((entry) => entry.position.region === 'placement').sort(byIndex);
  if (placement.length > 0) tabs.push({ id: 'placement', label: bracketRoundLabel('single_elim', { region: 'placement', round: 1 }, lastRound), nodes: placement.map((entry) => entry.node) });

  return tabs;
}

/**
 * The round a phone opens on: the first one with a match still to be decided,
 * or the last round once everything is settled.
 */
export function initialKnockoutRound(tabs: readonly KnockoutRoundTab[]): number {
  const open = tabs.findIndex((tab) => tab.nodes.some((node) => !node.voided && !node.a.won && !node.b.won && !(node.a.empty && node.b.empty)));

  return open === -1 ? Math.max(0, tabs.length - 1) : open;
}
