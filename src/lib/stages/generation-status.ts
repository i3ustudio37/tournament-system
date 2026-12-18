/**
 * 組別的產生狀態（plan §5）與「產生賽程」按鈕的狀態模型。
 *
 * 純函式，沒有資料庫、沒有畫面。三種狀態（「階段有場次」＝該階段有任何 `matches`
 * 列，輪空與瑞士制保留列也算）：
 *
 *  - **已產生（G）**：每一個階段都有場次。
 *  - **可產生（R）**：四項設定檢查（隊伍、賽制、比賽日、場地）都通過，而且不是已
 *    產生。包含「沒有任何場次」與「部分產生」。
 *  - **未就緒（U）**：其餘。
 *
 * 第五項「時間」（試排排不排得下）不影響狀態：「可產生但排不下」是存在的。
 *
 * 伺服器自己算狀態，不信任前端傳來的組別清單；這個檔案是 server action 與頁面
 * 共用的那一份定義。
 */

export type GenerationState = 'generated' | 'ready' | 'unready';

export interface DivisionGenerationStatus {
  state: GenerationState;
  /** 有些階段有場次、有些沒有（例如賽制頁改了第 2 階段）。總覽標黃。 */
  partial: boolean;
  /** 已產生，但四項設定檢查現在沒通過（例如產生後刪了隊伍）。總覽標黃。 */
  checksFailed: boolean;
  /** 部分產生時，第一個沒有場次的階段是第幾階段（從 1 起算）；其他情況沒有這個欄位。 */
  firstMissingStageNo?: number;
}

export function stagesWithMatchesOf(matches: readonly { stageId: string }[]): Set<string> {
  return new Set(matches.map((match) => match.stageId));
}

/**
 * @param stageIds        這個組別的所有階段 id
 * @param stagesWithMatches 任何有 `matches` 列的階段 id（可含其他組別的）
 * @param checksPass      四項設定檢查都通過（`DivisionReadiness.ready`）
 */
export function classifyGeneration(input: {
  stageIds: readonly string[];
  stagesWithMatches: ReadonlySet<string>;
  checksPass: boolean;
}): DivisionGenerationStatus {
  const covered = input.stageIds.filter((id) => input.stagesWithMatches.has(id)).length;
  const generated = input.stageIds.length > 0 && covered === input.stageIds.length;
  const partial = covered > 0 && covered < input.stageIds.length;

  const missing = partial
    ? { firstMissingStageNo: input.stageIds.findIndex((id) => !input.stagesWithMatches.has(id)) + 1 }
    : {};

  if (generated) {
    return { state: 'generated', partial: false, checksFailed: !input.checksPass };
  }
  return {
    state: input.checksPass ? 'ready' : 'unready',
    partial,
    checksFailed: false,
    ...missing,
  };
}

// ---------------------------------------------------------------------------
// Which divisions a batch writes
// ---------------------------------------------------------------------------

/** `ready` fills the ready divisions only; `all` also redoes the generated ones. */
export type BatchMode = 'ready' | 'all';

/** Anything but the two known words is refused; the browser never names divisions. */
export function parseBatchMode(raw: unknown): BatchMode | null {
  return raw === 'ready' || raw === 'all' ? raw : null;
}

export interface StatusOfDivision {
  id: string;
  name: string;
  generation: DivisionGenerationStatus;
}

export type BatchTargets = { ok: true; targetDivisionIds: string[] } | { ok: false; error: string };

export const NO_DIVISION_TO_GENERATE_ERROR = '目前沒有可以產生賽程的組別，請先補齊檢查清單。';

/** 組別名稱：三個以內全列，超過寫「女子組等 4 組」。 */
export function listDivisionNames(names: readonly string[]): string {
  if (names.length <= 3) return names.join('、');
  return `${names[0]}等 ${names.length} 組`;
}

export function resolveBatchTargets(
  mode: BatchMode,
  divisions: readonly StatusOfDivision[],
): BatchTargets {
  if (mode === 'all') {
    const failing = divisions.filter((entry) =>
      entry.generation.state === 'generated' && entry.generation.checksFailed);

    if (failing.length > 0) {
      const names = failing.map((entry) => `「${entry.name}」`).join('、');

      return {
        ok: false,
        error: `${names}的檢查沒有通過，請先補齊或修改設定後再重新產生。`,
      };
    }
  }

  const targets = divisions.filter((entry) =>
    entry.generation.state === 'ready' || (mode === 'all' && entry.generation.state === 'generated'));

  return targets.length === 0
    ? { ok: false, error: NO_DIVISION_TO_GENERATE_ERROR }
    : { ok: true, targetDivisionIds: targets.map((entry) => entry.id) };
}

export function resolveSingleDivisionTarget(
  divisionId: string,
  divisions: readonly StatusOfDivision[],
): BatchTargets {
  const division = divisions.find((entry) => entry.id === divisionId);
  if (divisionId === '' || division === undefined) {
    return { ok: false, error: '找不到這場賽事，或賽事已刪除。' };
  }

  return resolveBatchTargets('all', [division]);
}

// ---------------------------------------------------------------------------
// The bottom bar (plan §5 table)
// ---------------------------------------------------------------------------

export type GenerateBarKind =
  | 'published'
  | 'generate_all'
  | 'generate_ready'
  | 'none_ready'
  | 'fill_gaps'
  | 'fix_unready'
  | 'regenerate';

export type GenerateBarAction =
  | { type: 'generate'; mode: BatchMode }
  /** Go to the checklist of the unready divisions. */
  | { type: 'fix_unready' };

export interface GenerateBarButton {
  label: string;
  action: GenerateBarAction | null;
  disabled: boolean;
}

export interface GenerateBarModel {
  kind: GenerateBarKind;
  /** The sentence in the bottom bar; `null` keeps the page's current wording. */
  text: string | null;
  primary: GenerateBarButton;
  secondary: GenerateBarButton | null;
  /** Names the sentence and buttons are about. */
  generatedNames: string[];
  readyNames: string[];
  unreadyNames: string[];
}

export function generateBarModel(
  divisions: readonly StatusOfDivision[],
  published: boolean,
): GenerateBarModel {
  const namesOf = (state: GenerationState) =>
    divisions.filter((entry) => entry.generation.state === state).map((entry) => entry.name);
  const generatedNames = namesOf('generated');
  const readyNames = namesOf('ready');
  const unreadyNames = namesOf('unready');
  const names = { generatedNames, readyNames, unreadyNames };
  const generate = (label: string, mode: BatchMode): GenerateBarButton =>
    ({ label, action: { type: 'generate', mode }, disabled: false });
  const g = generatedNames.length;
  const r = readyNames.length;
  const u = unreadyNames.length;

  if (published) {
    return {
      kind: 'published',
      text: '已發布，設定已鎖定',
      primary: { label: '重新產生', action: null, disabled: true },
      secondary: null,
      ...names,
    };
  }

  if (g === 0 && r === 0) {
    return {
      kind: 'none_ready',
      text: '還沒有組別可以產生賽程，請先補齊檢查清單',
      primary: { label: '產生賽程', action: null, disabled: true },
      secondary: null,
      ...names,
    };
  }

  if (g === 0) {
    return u === 0
      ? { kind: 'generate_all', text: null, primary: generate('產生整場賽程', 'ready'), secondary: null, ...names }
      : {
        kind: 'generate_ready',
        text: `${listDivisionNames(unreadyNames)}尚未就緒，可以先產生另外 ${r} 組；`
          + `${listDivisionNames(unreadyNames)}之後補齊，會排進剩下的空檔`,
        primary: generate(`產生${listDivisionNames(readyNames)}賽程`, 'ready'),
        secondary: null,
        ...names,
      };
  }

  if (r > 0) {
    return {
      kind: 'fill_gaps',
      text: `${listDivisionNames(generatedNames)}已有賽程；${listDivisionNames(readyNames)}`
        + '會排進剩下的空檔，不會移動已排好的場次',
      primary: generate(`把${listDivisionNames(readyNames)}補進空檔`, 'ready'),
      secondary: generate('全部重新產生', 'all'),
      ...names,
    };
  }

  if (u > 0) {
    return {
      kind: 'fix_unready',
      text: `${listDivisionNames(generatedNames)}已有賽程；${listDivisionNames(unreadyNames)}`
        + '補齊後可以補進空檔（發布前每個組別都要有賽程）',
      primary: { label: `前往補齊${listDivisionNames(unreadyNames)} →`, action: { type: 'fix_unready' }, disabled: false },
      secondary: generate('重新產生已排好的組別', 'all'),
      ...names,
    };
  }

  return { kind: 'regenerate', text: null, primary: generate('重新產生', 'all'), secondary: null, ...names };
}
