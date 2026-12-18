'use server';

/**
 * Team roster — every write the roster page can perform.
 *
 * Each action calls `requireUser()` and then re-reads the tournament through
 * `getTournamentDetail(id, user.id)`. A Server Action is a public HTTP endpoint
 * reachable with any payload whatever the page around it renders, and
 * `src/proxy.ts` only refreshes the session — it decides nothing. The guard,
 * the explicit `owner_id` filter inside the repository, and the RLS policies
 * are three independent layers, and each is written as though the other two
 * were absent.
 *
 * The import is deliberately two round trips. The first parses and validates
 * and returns a preview; nothing is written. The second re-uploads the same
 * file and re-does the entire first step before inserting anything, so the rows
 * that reach the database are the rows this server parsed, not a list the
 * browser sent back and could have edited in between.
 */

import { revalidatePath } from 'next/cache';

import { insertDivisions } from '@/lib/divisions/repository';
import { parseDivisionId } from '@/lib/divisions/routing';
import { requireUser } from '@/lib/supabase/auth';
import { createClient } from '@/lib/supabase/server';
import { importBlockReason, type DivisionImportTarget } from '@/lib/teams/gate';
import { parseTeamId, validateTeamInput } from '@/lib/teams/manual';
import { TEAM_STAFF_FIELDS } from '@/lib/teams/staff';
import { parseTeamWorkbook } from '@/lib/teams/parse';
import {
  parsePastedTeams,
  validatePastedTeams,
  type PasteTeamsPreview,
} from '@/lib/teams/paste';
import {
  appendTeams,
  deleteTeam,
  getTournamentDetail,
  insertTeam,
  listDivisionTargets,
  listTeams,
  listTeamsForDivision,
  replaceTeams,
  updateTeam,
  type DivisionRosterTarget,
  type TeamImportGroup,
  type TeamRecord,
  type TournamentDetail,
} from '@/lib/teams/repository';
import { MAX_TEAMS, type ImportMode, type ImportPreview, type ValidTeamRow } from '@/lib/teams/types';
import { checkUploadFile } from '@/lib/teams/upload';
import { validateRows, type DivisionRoster } from '@/lib/teams/validate';
import { parseTournamentId } from '@/lib/tournaments/validate';

const NO_DIVISION_ERROR = '無法讀取這場賽事的組別，請重新整理頁面後再試。';

const NOT_FOUND_ERROR = '找不到這場賽事，或賽事已刪除。';
const GENERIC_ERROR = '無法儲存，請稍後再試。';
const UNREADABLE_ERROR = '無法讀取這個檔案，請重新下載範本後再填寫。';

export interface ImportPreviewState {
  /** Why nothing could be previewed at all. Mutually exclusive with `preview`. */
  error: string | null;
  preview: ImportPreview | null;
  /**
   * Set when the rows themselves are fine but the import still cannot proceed —
   * an overwrite against a tournament that has a schedule, or an append that
   * would push the roster past `MAX_TEAMS`. Kept apart from `error` so the
   * preview is still shown: the director needs to see what they uploaded in
   * order to decide what to do about it.
   */
  blocked: string | null;
  /**
   * When this preview was taken. The panel compares it against the timestamps
   * of its own dismissal and of the last successful import to decide what is
   * still current — `useActionState` has no reset.
   */
  at: number | null;
}

export interface TeamWriteState {
  error: string | null;
  savedAt: number | null;
  /** How many teams the last successful import wrote. */
  imported: number;
}

export interface ReorderTeamsState {
  error: string | null;
  savedAt: number | null;
}

export interface PastePreviewState {
  error: string | null;
  preview: PasteTeamsPreview | null;
  blocked: string | null;
  at: number | null;
}

export interface PasteWriteState {
  error: string | null;
  savedAt: number | null;
  imported: number;
  /** Fresh server validation, returned on failure when it could be completed. */
  preview: PasteTeamsPreview | null;
  blocked: string | null;
}

type AuthorisedDivision = {
  ok: true;
  ownerId: string;
  detail: TournamentDetail;
  division: DivisionRosterTarget;
  divisions: DivisionRosterTarget[];
};

/**
 * Every action treats both hidden ids as untrusted and re-derives the complete
 * tournament/division relationship from the authenticated owner's rows.
 */
async function authoriseDivision(
  formData: FormData,
): Promise<AuthorisedDivision | { ok: false; error: string }> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  const divisionId = parseDivisionId(formData.get('divisionId'));

  if (tournamentId === null || divisionId === null) {
    return { ok: false, error: NOT_FOUND_ERROR };
  }

  const detail = await getTournamentDetail(tournamentId, user.id);

  if (detail === null) return { ok: false, error: NOT_FOUND_ERROR };

  const divisions = await listDivisionTargets(detail.id);
  const division = divisions.find((entry) => entry.id === divisionId);

  if (division === undefined) return { ok: false, error: NOT_FOUND_ERROR };

  return { ok: true, ownerId: user.id, detail, division, divisions };
}

function readMode(raw: FormDataEntryValue | null): ImportMode {
  return raw === 'overwrite' ? 'overwrite' : 'append';
}

/** 預覽裡那個「一併建立檔案中的新組別」勾選。沒勾就是沒勾，任何其他值都一樣。 */
function readCreateMissing(raw: FormDataEntryValue | null): boolean {
  return raw === 'on' || raw === 'true';
}

/** 依組別名稱把通過驗證的列分堆，保持檔案裡第一次出現的組別順序。 */
function groupByDivision(rows: readonly ValidTeamRow[]): Map<string, ValidTeamRow[]> {
  const groups = new Map<string, ValidTeamRow[]>();

  for (const row of rows) {
    const found = groups.get(row.divisionName);
    if (found) found.push(row);
    else groups.set(row.divisionName, [row]);
  }

  return groups;
}

/**
 * 閘門要看的那份清單：這個檔案會寫到的每一個組別，各自的階段數與現有隊數。
 *
 * 這次要新建的組別兩個數字都是 0，而且必然如此——一個還不存在的組別不可能有階段，
 * 也不可能有隊伍。它們仍然要列進來，因為賽事層級的上限要把它們帶進來的隊數算進去。
 */
function importTargets(
  grouped: Map<string, ValidTeamRow[]>,
  divisions: readonly DivisionRosterTarget[],
  teams: readonly TeamRecord[],
): DivisionImportTarget[] {
  const byName = new Map(divisions.map((division) => [division.name, division]));

  return [...grouped].map(([name, rows]) => {
    const division = byName.get(name);

    return {
      name,
      stageCount: division?.stageCount ?? 0,
      existingCount:
        division === undefined
          ? 0
          : teams.filter((team) => team.divisionId === division.id).length,
      incomingCount: rows.length,
    };
  });
}

/**
 * Everything the two import actions have in common: authorise, read the file,
 * parse it, validate it against the roster as it stands right now.
 */
async function buildPreview(formData: FormData): Promise<
  | { ok: false; error: string }
  | {
      ok: true;
      ownerId: string;
      viewDivisionId: string;
      detail: TournamentDetail;
      mode: ImportMode;
      preview: ImportPreview;
      blocked: string | null;
      divisions: DivisionRosterTarget[];
    }
> {
  const authorised = await authoriseDivision(formData);

  if (!authorised.ok) return authorised;

  const mode = readMode(formData.get('mode'));
  const createMissingDivisions = readCreateMissing(formData.get('createMissingDivisions'));
  const checked = checkUploadFile(formData.get('file'));

  if (!checked.ok) return { ok: false, error: checked.error };

  let rows;
  try {
    rows = await parseTeamWorkbook(await checked.file.arrayBuffer());
  } catch (cause) {
    // `parseTeamWorkbook` throws sentences of its own for the two cases it can
    // explain — an unreadable workbook and a missing header row. Anything else
    // is a bug here, not something the director can act on.
    console.error('[teams] workbook parse failed:', cause);
    return {
      ok: false,
      error: cause instanceof Error ? cause.message : UNREADABLE_ERROR,
    };
  }

  const existing = await listTeams(authorised.detail.id);
  const divisions = authorised.divisions;

  // On an overwrite nothing survives, so a name that clashes with a team about
  // to be deleted is not a clash at all.
  //
  // 覆寫時每一個組別都給空的既有名單，而不是只給檔案提到的那幾個。這是安全的，因
  // 為沒被提到的組別產不出任何一列，它的既有名單根本不會被查到——而在驗證跑完之
  // 前，我們也還不知道檔案提到了哪幾個組別。
  const rosters: DivisionRoster[] = divisions.map((division) => ({
    name: division.name,
    existingNames:
      mode === 'append'
        ? existing
            .filter((team) => team.divisionId === division.id)
            .map((team) => team.name)
        : [],
  }));

  const preview = validateRows(rows, { divisions: rosters, createMissingDivisions });

  // Whether the *tournament* can take this file, which is a different question
  // from whether the file is valid. Both rules live in `importBlockReason`.
  const blocked = importBlockReason({
    mode,
    divisions: importTargets(groupByDivision(preview.rows), divisions, existing),
    eventExistingCount: existing.length,
  });

  return {
    ok: true,
    ownerId: authorised.ownerId,
    viewDivisionId: authorised.division.id,
    detail: authorised.detail,
    mode,
    preview,
    blocked,
    divisions,
  };
}

/** Re-parse and validate the submitted text against the current server roster. */
async function buildPastePreview(formData: FormData): Promise<
  | { ok: false; error: string }
  | {
      ok: true;
      ownerId: string;
      detail: TournamentDetail;
      division: DivisionRosterTarget;
      preview: PasteTeamsPreview;
      blocked: string | null;
      existing: TeamRecord[];
    }
> {
  const authorised = await authoriseDivision(formData);

  if (!authorised.ok) return authorised;

  const parsed = parsePastedTeams(formData.get('text'));
  if (!parsed.ok) return { ok: false, error: parsed.error };
  if (parsed.value.rows.length === 0) {
    return { ok: false, error: '請貼上至少一隊資料，再檢查名單。' };
  }

  const existing = await listTeams(authorised.detail.id);
  const divisionTeams = existing.filter((team) => team.divisionId === authorised.division.id);
  const preview = validatePastedTeams(
    parsed.value,
    authorised.division.name,
    divisionTeams.map((team) => team.name),
  );
  const blocked = importBlockReason({
    mode: 'append',
    divisions: [{
      name: authorised.division.name,
      stageCount: authorised.division.stageCount,
      existingCount: divisionTeams.length,
      incomingCount: preview.validRows.length,
    }],
    eventExistingCount: existing.length,
  });

  return {
    ok: true,
    ownerId: authorised.ownerId,
    detail: authorised.detail,
    division: authorised.division,
    preview,
    blocked,
    existing,
  };
}

/**
 * Parse and validate an upload. Writes nothing.
 */
export async function previewImport(
  _previousState: ImportPreviewState,
  formData: FormData,
): Promise<ImportPreviewState> {
  const built = await buildPreview(formData);

  if (!built.ok) {
    return { error: built.error, preview: null, blocked: null, at: Date.now() };
  }

  return {
    error: null,
    preview: built.preview,
    blocked: built.blocked,
    at: Date.now(),
  };
}

/** Preview pasted rows without writing anything. */
export async function previewPasteTeams(
  _previousState: PastePreviewState,
  formData: FormData,
): Promise<PastePreviewState> {
  const built = await buildPastePreview(formData);

  if (!built.ok) {
    return { error: built.error, preview: null, blocked: null, at: Date.now() };
  }

  return {
    error: null,
    preview: built.preview,
    blocked: built.blocked,
    at: Date.now(),
  };
}

/**
 * Append pasted rows only. The complete text is submitted again and rebuilt on
 * the server, so neither the preview rows nor their validation can be edited
 * in the browser and trusted here.
 */
export async function confirmPasteTeams(
  _previousState: PasteWriteState,
  formData: FormData,
): Promise<PasteWriteState> {
  const built = await buildPastePreview(formData);

  if (!built.ok) {
    return {
      error: built.error,
      savedAt: null,
      imported: 0,
      preview: null,
      blocked: null,
    };
  }

  if (built.blocked !== null) {
    return {
      error: built.blocked,
      savedAt: null,
      imported: 0,
      preview: built.preview,
      blocked: built.blocked,
    };
  }

  if (!built.preview.importable) {
    return {
      error: '貼上內容仍有必須修正的錯誤，沒有新增任何隊伍。',
      savedAt: null,
      imported: 0,
      preview: built.preview,
      blocked: null,
    };
  }

  if (built.preview.validRows.length === 0) {
    return {
      error: '貼上內容沒有可新增的隊伍。',
      savedAt: null,
      imported: 0,
      preview: built.preview,
      blocked: null,
    };
  }

  const result = await appendTeams(
    built.detail.id,
    built.ownerId,
    [{ divisionId: built.division.id, rows: built.preview.validRows }],
    built.existing,
  );

  if (!result.ok) {
    return {
      error: result.error,
      savedAt: null,
      imported: 0,
      preview: built.preview,
      blocked: null,
    };
  }

  revalidateRoster(built.detail.id, built.division.id);

  return {
    error: null,
    savedAt: Date.now(),
    imported: built.preview.validRows.length,
    preview: null,
    blocked: null,
  };
}

/**
 * Write a previewed import.
 *
 * The preview is rebuilt from the uploaded file rather than trusted from the
 * client, so a file that changed between the two submissions is re-validated
 * and a roster that gained a conflicting team in the meantime blocks here even
 * though the preview was clean.
 */
export async function confirmImport(
  _previousState: TeamWriteState,
  formData: FormData,
): Promise<TeamWriteState> {
  const built = await buildPreview(formData);

  if (!built.ok) {
    return { error: built.error, savedAt: null, imported: 0 };
  }

  if (built.blocked !== null) {
    return { error: built.blocked, savedAt: null, imported: 0 };
  }

  if (!built.preview.importable) {
    return {
      error: '檔案中仍有必須修正的錯誤，沒有匯入任何隊伍。',
      savedAt: null,
      imported: 0,
    };
  }

  if (built.preview.rows.length === 0) {
    return { error: '這個檔案裡沒有任何隊伍資料。', savedAt: null, imported: 0 };
  }

  // 先把組別建起來，再寫隊伍。順序沒有第二種可能：`teams.division_id` 是 NOT
  // NULL，而且有外鍵指著 `divisions`。
  //
  // `preview.newDivisions` 已經是「這次真的會用到、而且還不存在」的那幾個組別，也
  // 只有在預覽本身可以匯入時才會走到這裡——沒勾「一併建立」而檔案裡有新組別，上面
  // 的 `importable` 就已經擋下來了。
  if (built.preview.newDivisions.length > 0) {
    const created = await insertDivisions(
      built.detail.id,
      built.ownerId,
      built.preview.newDivisions,
      built.divisions,
    );

    if (!created.ok) return { error: created.error, savedAt: null, imported: 0 };
  }

  // 建完之後重讀一次，因為要的是新組別的 id，而那只有資料庫知道。順便也讓「另一個
  // 分頁剛剛建了同名組別」這種情況拿到正確的 id 而不是失敗。
  const [existing, divisions] = await Promise.all([
    listTeams(built.detail.id),
    listDivisionTargets(built.detail.id),
  ]);

  // The current nested route remains part of the authorisation contract even
  // though the workbook intentionally may write several other divisions.
  if (!divisions.some((division) => division.id === built.viewDivisionId)) {
    return { error: NOT_FOUND_ERROR, savedAt: null, imported: 0 };
  }

  const idByName = new Map(divisions.map((division) => [division.name, division.id]));
  const groups: TeamImportGroup[] = [];

  for (const [name, rows] of groupByDivision(built.preview.rows)) {
    const divisionId = idByName.get(name);

    // 走到這裡還對不上，代表剛剛建立的組別在重讀時消失了——另一個分頁刪掉了它。
    // 與其把這些隊伍塞進別的組別，不如整批不寫。
    if (divisionId === undefined) {
      return { error: NO_DIVISION_ERROR, savedAt: null, imported: 0 };
    }

    groups.push({ divisionId, rows });
  }

  const result =
    built.mode === 'append'
      ? await appendTeams(built.detail.id, built.ownerId, groups, existing)
      : await replaceTeams(built.detail.id, built.ownerId, groups, existing);

  if (!result.ok) {
    return { error: result.error, savedAt: null, imported: 0 };
  }

  revalidateRoster(built.detail.id, built.viewDivisionId);

  return { error: null, savedAt: Date.now(), imported: built.preview.rows.length };
}

/**
 * The team form's fields. Staff and member names are read by their field
 * names (`leader`, `member1`…); a form without them sends `null`, which
 * normalises to "not stated".
 */
function readTeamForm(formData: FormData) {
  return {
    name: formData.get('name'),
    org: formData.get('org'),
    seed: formData.get('seed'),
    ...Object.fromEntries(TEAM_STAFF_FIELDS.map((field) => [field, formData.get(field)])),
  };
}

/** Add one team by hand. */
export async function addTeam(
  _previousState: TeamWriteState,
  formData: FormData,
): Promise<TeamWriteState> {
  const authorised = await authoriseDivision(formData);

  if (!authorised.ok) {
    return { error: authorised.error, savedAt: null, imported: 0 };
  }

  const validated = validateTeamInput(readTeamForm(formData));

  if (!validated.ok) return { error: validated.error, savedAt: null, imported: 0 };

  const existing = await listTeamsForDivision(
    authorised.detail.id,
    authorised.division.id,
  );

  const result = await insertTeam(
    { tournamentId: authorised.detail.id, divisionId: authorised.division.id },
    authorised.ownerId,
    validated.value,
    existing,
  );

  if (!result.ok) return { error: result.error, savedAt: null, imported: 0 };

  revalidateRoster(authorised.detail.id, authorised.division.id);

  return { error: null, savedAt: Date.now(), imported: 1 };
}

/** Rename one team, or change its org or seed. */
export async function editTeam(
  _previousState: TeamWriteState,
  formData: FormData,
): Promise<TeamWriteState> {
  const authorised = await authoriseDivision(formData);

  if (!authorised.ok) {
    return { error: authorised.error, savedAt: null, imported: 0 };
  }

  const teamId = parseTeamId(formData.get('teamId'));

  if (teamId === null) {
    return { error: GENERIC_ERROR, savedAt: null, imported: 0 };
  }

  const validated = validateTeamInput(readTeamForm(formData));

  if (!validated.ok) return { error: validated.error, savedAt: null, imported: 0 };

  const result = await updateTeam(
    {
      tournamentId: authorised.detail.id,
      divisionId: authorised.division.id,
      teamId,
    },
    authorised.ownerId,
    validated.value,
  );

  if (!result.ok) return { error: result.error, savedAt: null, imported: 0 };

  revalidateRoster(authorised.detail.id, authorised.division.id);

  return { error: null, savedAt: Date.now(), imported: 0 };
}

/** Remove one team. */
export async function removeTeam(
  _previousState: TeamWriteState,
  formData: FormData,
): Promise<TeamWriteState> {
  const authorised = await authoriseDivision(formData);

  if (!authorised.ok) {
    return { error: authorised.error, savedAt: null, imported: 0 };
  }

  const teamId = parseTeamId(formData.get('teamId'));

  if (teamId === null) {
    return { error: GENERIC_ERROR, savedAt: null, imported: 0 };
  }

  const result = await deleteTeam(
    {
      tournamentId: authorised.detail.id,
      divisionId: authorised.division.id,
      teamId,
    },
    authorised.ownerId,
  );

  if (!result.ok) return { error: result.error, savedAt: null, imported: 0 };

  revalidateRoster(authorised.detail.id, authorised.division.id);

  return { error: null, savedAt: Date.now(), imported: 0 };
}

function readReorderTeamIds(raw: FormDataEntryValue | null): string[] | null {
  if (typeof raw !== 'string' || raw.length > 16 * 1024) return null;

  let requested: unknown;
  try {
    requested = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!Array.isArray(requested) || requested.length < 1 || requested.length > MAX_TEAMS) return null;

  const ids = new Set<string>();
  for (const rawId of requested) {
    const id = parseTeamId(rawId);
    if (id === null || id !== rawId) return null;
    ids.add(id.toLowerCase());
  }
  return ids.size === requested.length ? [...ids] : null;
}

export async function reorderTeams(
  _prev: ReorderTeamsState,
  formData: FormData,
): Promise<ReorderTeamsState> {
  const authorised = await authoriseDivision(formData);
  if (!authorised.ok) return { error: authorised.error, savedAt: null };

  const failure = { error: GENERIC_ERROR, savedAt: null };
  const teamIds = readReorderTeamIds(formData.get('teamIds'));
  if (teamIds === null) return failure;

  const { detail, division } = authorised;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('renumber_division_teams_v1', {
      p_tournament_id: detail.id,
      p_division_id: division.id,
      p_team_ids: teamIds,
    });

    if (error !== null) {
      console.error('[teams] roster reorder failed:', error?.code, error?.message);
      return failure;
    }

    if (data === null || typeof data !== 'object' || Array.isArray(data)
      || Object.keys(data).length !== 2 || !Object.hasOwn(data, 'ok')) {
      return failure;
    }

    if (data.ok === false && Object.hasOwn(data, 'code') && typeof data.code === 'string') {
      switch (data.code) {
        case 'not_found':
          return { error: NOT_FOUND_ERROR, savedAt: null };
        case 'published':
          return { error: '賽事已發布，無法調整順序。', savedAt: null };
        case 'roster_changed':
          return { error: '名單已有變動，請重新整理頁面後再調整。', savedAt: null };
        default:
          return failure;
      }
    }

    if (data.ok !== true || !Object.hasOwn(data, 'changed')
      || typeof data.changed !== 'number' || !Number.isInteger(data.changed) || data.changed < 0) {
      return failure;
    }
  } catch (thrown) {
    console.error('[teams] roster reorder threw:', thrown instanceof Error ? thrown.name : typeof thrown);
    return failure;
  }

  revalidateRoster(detail.id, division.id);
  return { error: null, savedAt: Date.now() };
}

/**
 * The three places a roster change is visible: the roster itself, the
 * tournament overview above it, and the team count on the list.
 */
function revalidateRoster(id: string, divisionId: string): void {
  revalidatePath(`/t/${id}/d/${divisionId}/teams`);
  revalidatePath(`/t/${id}/teams`);
  revalidatePath(`/t/${id}`);
  revalidatePath('/');
}
