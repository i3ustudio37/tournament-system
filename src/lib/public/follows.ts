/**
 * 隊伍追蹤（#123）—— 網站的純函式半邊。
 *
 * 觀眾在瀏覽器本機記住「加入的賽事」與每場「追蹤的隊伍」（可多隊），首頁【觀看賽事】
 * 的「我的賽況」依此列出各隊最近／下一場，公開頁以藍底標示所有追蹤的隊伍。規則對齊
 * iOS App（`apps/participant/src/store/follow-store.ts`）：代碼正規化相同、上限相同、
 * 只能追蹤目前快照名單裡的隊伍、失效的隊伍只提示、按「清除」才刪。
 *
 * 不是帳號資料：只存在這個瀏覽器的 localStorage（`FOLLOWS_STORAGE_KEY`），不建立訂閱、
 * 權限或任何伺服器資料。舊版「我的隊伍」（`public-team:/p/<代碼>`，每場一隊）第一次載入
 * 時轉成追蹤；舊 key 保留不刪一版，萬一回滾仍讀得到。
 *
 * localStorage 誰都能改，所以讀進來的每個值都重新驗證：代碼照 `CODE_PATTERN`、隊伍只收
 * UUID；標示用的 CSS 另外經 `trustedFollowedTeamIds` 與 `CSS.escape`（`./my-team`）。
 */

import { isTeamUuid } from './my-team';

export const FOLLOWS_STORAGE_KEY = 'public-follows.v1';
/** 舊「我的隊伍」key 的前綴（`publicTeamStorageKey('/p/<代碼>')`）。 */
export const LEGACY_MY_TEAM_PREFIX = 'public-team:/p/';

/** 與 App 相同的建議上限。 */
export const MAX_TOURNAMENTS = 30;
export const MAX_TEAMS_PER_TOURNAMENT = 20;
/** 名稱只用來顯示；過長的值（被改過的 localStorage）截斷。 */
const MAX_NAME_LENGTH = 200;

export const FOLLOW_MESSAGES = {
  tournamentLimit: `最多加入 ${MAX_TOURNAMENTS} 場賽事，請先移除不需要的賽事`,
  teamLimit: `每場賽事最多追蹤 ${MAX_TEAMS_PER_TOURNAMENT} 支隊伍`,
} as const;

export const CODE_PATTERN = /^[a-z0-9-]{6,64}$/;
/** `https://<host>/p/<code>`、`<host>/p/<code>`、`/p/<code>`，後面可接 `/`、`?`、`#`。 */
const PUBLIC_PATH = /(?:^|\/)p\/([^/?#\s]+)/;

/**
 * 使用者輸入的賽事代碼（或貼上的公開網址）→ 代碼；格式不符回 `null`。
 *
 * 與 App `normalizeTournamentCode`、公開 API（`api-v1.ts`）同一規則：去頭尾空白、轉小寫，接受整段公開網址。
 * 畫面上格式不符與查無、未公開顯示同一句話，不洩漏賽事是否存在（ADR 0006）。
 */
export function parseTournamentCodeInput(raw: string): string | null {
  const text = raw.trim().toLowerCase();
  if (text === '') return null;
  const fromPath = PUBLIC_PATH.exec(text);
  const code = fromPath ? fromPath[1] : text;
  return CODE_PATTERN.test(code) ? code : null;
}

export interface FollowedTournament {
  code: string;
  /** 最後一次讀到的賽事名稱；舊資料遷移或還沒讀到時為空字串。 */
  name: string;
  teamIds: string[];
  addedAt: string;
}

export interface FollowState {
  schemaVersion: 1;
  tournaments: FollowedTournament[];
  /** 舊「我的隊伍」已轉過一次；之後取消追蹤不會再被舊 key 帶回來。 */
  legacyMigrated: boolean;
}

export function emptyFollows(): FollowState {
  return { schemaVersion: 1, tournaments: [], legacyMigrated: false };
}

export function findFollowedTournament(state: FollowState, code: string): FollowedTournament | undefined {
  return state.tournaments.find((t) => t.code === code);
}

/** 這場賽事追蹤的隊伍 id（未驗證是否仍在名單）。 */
export function followedTeamIds(state: FollowState, code: string | null): string[] {
  if (code === null) return [];
  return findFollowedTournament(state, code)?.teamIds ?? [];
}

function cleanName(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, MAX_NAME_LENGTH) : '';
}

function replace(state: FollowState, code: string, update: (t: FollowedTournament) => FollowedTournament): FollowState {
  return { ...state, tournaments: state.tournaments.map((t) => (t.code === code ? update(t) : t)) };
}

export type JoinOutcome = 'joined' | 'updated' | 'limit';

/** 加入賽事（可 0 隊）；已加入的只更新名稱。 */
export function joinTournament(
  state: FollowState,
  code: string,
  name: string,
  now: Date = new Date(),
): { state: FollowState; outcome: JoinOutcome } {
  if (findFollowedTournament(state, code)) {
    return { state: replace(state, code, (t) => ({ ...t, name: cleanName(name) || t.name })), outcome: 'updated' };
  }
  if (state.tournaments.length >= MAX_TOURNAMENTS) return { state, outcome: 'limit' };
  const entry: FollowedTournament = { code, name: cleanName(name), teamIds: [], addedAt: now.toISOString() };
  return { state: { ...state, tournaments: [...state.tournaments, entry] }, outcome: 'joined' };
}

/** 移除賽事，追蹤的隊伍一併清掉。 */
export function removeTournament(state: FollowState, code: string): FollowState {
  if (!findFollowedTournament(state, code)) return state;
  return { ...state, tournaments: state.tournaments.filter((t) => t.code !== code) };
}

export type FollowOutcome = 'followed' | 'already' | 'limit' | 'invalid';

/**
 * 追蹤一隊；賽事還沒加入時順便加入。`teamIds` 是這場賽事目前名單（只能追蹤名單裡的隊伍）。
 */
export function followTeam(
  state: FollowState,
  code: string,
  name: string,
  teamId: string,
  teamIds: Iterable<string>,
  now: Date = new Date(),
): { state: FollowState; outcome: FollowOutcome } {
  if (!isTeamUuid(teamId) || ![...teamIds].includes(teamId)) return { state, outcome: 'invalid' };
  const joined = joinTournament(state, code, name, now);
  if (joined.outcome === 'limit') return { state, outcome: 'limit' };
  const entry = findFollowedTournament(joined.state, code)!;
  if (entry.teamIds.includes(teamId)) return { state: joined.state, outcome: 'already' };
  if (entry.teamIds.length >= MAX_TEAMS_PER_TOURNAMENT) return { state: joined.state, outcome: 'limit' };
  return {
    state: replace(joined.state, code, (t) => ({ ...t, teamIds: [...t.teamIds, teamId] })),
    outcome: 'followed',
  };
}

/** 取消追蹤；賽事項目保留。 */
export function unfollowTeam(state: FollowState, code: string, teamId: string): FollowState {
  const entry = findFollowedTournament(state, code);
  if (!entry?.teamIds.includes(teamId)) return state;
  return replace(state, code, (t) => ({ ...t, teamIds: t.teamIds.filter((id) => id !== teamId) }));
}

/** 已不在目前名單的追蹤隊伍（失效的追蹤隊伍）。 */
export function staleFollowedTeamIds(entry: FollowedTournament, currentTeamIds: Iterable<string>): string[] {
  const ids = new Set(currentTeamIds);
  return entry.teamIds.filter((id) => !ids.has(id));
}

/** 使用者按「清除」：只留下仍在名單裡的隊伍。 */
export function clearStaleTeams(state: FollowState, code: string, currentTeamIds: Iterable<string>): FollowState {
  const entry = findFollowedTournament(state, code);
  if (!entry) return state;
  const ids = new Set(currentTeamIds);
  if (entry.teamIds.every((id) => ids.has(id))) return state;
  return replace(state, code, (t) => ({ ...t, teamIds: t.teamIds.filter((id) => ids.has(id)) }));
}

/**
 * 舊「我的隊伍」→ 追蹤。`entries` 是 localStorage 裡所有 `[key, value]`；只看
 * `public-team:/p/<代碼>`、值是 UUID 的。只做一次（`legacyMigrated`），名稱留空，
 * 下次讀到快照或開公開頁時補上。舊 key 不刪（回滾一版仍可讀）。
 */
export function migrateLegacyMyTeams(
  state: FollowState,
  entries: Iterable<readonly [string, string | null]>,
  now: Date = new Date(),
): FollowState {
  if (state.legacyMigrated) return state;
  let next: FollowState = { ...state, legacyMigrated: true };

  for (const [key, value] of entries) {
    if (!key.startsWith(LEGACY_MY_TEAM_PREFIX) || !isTeamUuid(value)) continue;
    const code = key.slice(LEGACY_MY_TEAM_PREFIX.length);
    if (!CODE_PATTERN.test(code)) continue;
    const joined = joinTournament(next, code, '', now);
    if (joined.outcome === 'limit') continue;
    const entry = findFollowedTournament(joined.state, code)!;
    next = entry.teamIds.includes(value) || entry.teamIds.length >= MAX_TEAMS_PER_TOURNAMENT
      ? joined.state
      : replace(joined.state, code, (t) => ({ ...t, teamIds: [...t.teamIds, value] }));
  }

  return next;
}

// ---- 磁碟格式 ------------------------------------------------------------------

/** 讀進 localStorage 的 JSON；壞掉或被改過的部分丟掉，不丟整份。 */
export function decodeFollows(text: string | null): FollowState {
  if (!text) return emptyFollows();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return emptyFollows();
  }
  if (typeof value !== 'object' || value === null) return emptyFollows();
  const { schemaVersion, tournaments, legacyMigrated } = value as Record<string, unknown>;
  if (schemaVersion !== 1 || !Array.isArray(tournaments)) return emptyFollows();

  const seen = new Set<string>();
  const out: FollowedTournament[] = [];
  for (const raw of tournaments) {
    if (out.length >= MAX_TOURNAMENTS) break;
    if (typeof raw !== 'object' || raw === null) continue;
    const t = raw as Record<string, unknown>;
    if (typeof t.code !== 'string' || !CODE_PATTERN.test(t.code) || seen.has(t.code)) continue;
    seen.add(t.code);
    const teamIds = Array.isArray(t.teamIds)
      ? [...new Set(t.teamIds.filter(isTeamUuid))].slice(0, MAX_TEAMS_PER_TOURNAMENT)
      : [];
    out.push({
      code: t.code,
      name: cleanName(t.name),
      teamIds,
      addedAt: typeof t.addedAt === 'string' ? t.addedAt : '',
    });
  }

  return { schemaVersion: 1, tournaments: out, legacyMigrated: legacyMigrated === true };
}

export function encodeFollows(state: FollowState): string {
  return JSON.stringify(state);
}
