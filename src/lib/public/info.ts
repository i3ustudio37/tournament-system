/**
 * The 排名 and 資訊 tabs of the public board (B8) — the pure half.
 *
 * Kept out of the components so the rules the tabs show can be tested without
 * rendering: which advancement label a standings row gets, which staff lines a
 * roster card lists, and which teams a roster search finds.
 */

import type { AdvanceState } from '@/lib/stages/results';
import { teamMembers, type TeamStaff } from '@/lib/teams/staff';

/**
 * The three advancement labels the public standings cards use (`StatusBadge`
 * keys: 已晉級／未晉級／待定), or `null` for a stage nothing follows.
 *
 * - In the next stage's entries → 已晉級.
 * - The next stage already has entries but not this team, or the whole stage
 *   is complete and the team is out of reach of every place → 未晉級.
 * - Anything else — games still to play, or a place the director has yet to
 *   confirm by advancing teams — → 待定.
 */
export type PublicAdvancement = 'advanced' | 'out' | 'tbd';

export function publicAdvancement(input: {
  teamId: string;
  hasNext: boolean;
  /** Team ids already entered in the next stage. */
  nextEntryTeamIds: ReadonlySet<string>;
  /** Games of this table still to play. */
  outstanding: number;
  /** Any stage matches or rounds remain pending, including other tables. */
  stageProvisional?: boolean;
  state: AdvanceState | undefined;
  /** 主辦方調整: the organizer removed this team from the list; always out. */
  removed?: boolean;
}): PublicAdvancement | null {
  if (!input.hasNext) return null;
  if (input.removed === true) return 'out';
  if (input.nextEntryTeamIds.has(input.teamId)) return 'advanced';
  if (input.nextEntryTeamIds.size > 0) return 'out';
  // No state means the stage sets no places to count; only the entries can tell.
  if (!input.stageProvisional && input.outstanding === 0 && input.state === 'out') return 'out';

  return 'tbd';
}

/** One line of an expanded roster card. */
export interface RosterStaffLine {
  label: '領隊' | '管理' | '教練' | '隊員';
  value: string;
}

/**
 * 領隊、管理、教練, then the members joined with 、 on one 隊員 line. A field
 * nobody filled in is left out, and so is the 隊員 line when there are none.
 */
export function rosterStaffLines(staff: TeamStaff): RosterStaffLine[] {
  const lines: RosterStaffLine[] = [];
  if (staff.leader !== null) lines.push({ label: '領隊', value: staff.leader });
  if (staff.manager !== null) lines.push({ label: '管理', value: staff.manager });
  if (staff.coach !== null) lines.push({ label: '教練', value: staff.coach });
  const members = teamMembers(staff);
  if (members.length > 0) lines.push({ label: '隊員', value: members.join('、') });

  return lines;
}

export interface RosterSearchTeam extends TeamStaff {
  name: string;
  org: string | null;
}

export interface RosterSearchHit<T> {
  team: T;
  /** The search matched a staff or member name, so the card opens by itself. */
  staffMatch: boolean;
}

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase('zh-Hant');
}

/**
 * Local filtering of the published roster: team name, organisation, or any
 * staff or member name containing the search. An empty search keeps every team
 * (in the given order) with nothing opened.
 */
export function searchRoster<T extends RosterSearchTeam>(
  teams: readonly T[],
  rawSearch: string,
): RosterSearchHit<T>[] {
  const search = normalized(rawSearch);
  if (search.length === 0) return teams.map((team) => ({ team, staffMatch: false }));

  return teams.flatMap((team) => {
    const staffMatch = [team.leader, team.manager, team.coach, ...teamMembers(team)].some(
      (name) => name !== null && normalized(name).includes(search),
    );
    const teamMatch = [team.name, team.org ?? ''].some((part) => normalized(part).includes(search));

    return staffMatch || teamMatch ? [{ team, staffMatch }] : [];
  });
}
