/**
 * 公開資料契約 v1 —— `GET /api/public/v1/tournaments/{code}` 的回應形狀。
 *
 * 這個檔案**只有型別**，而且沒有任何 `import`：參賽者 App（`apps/participant/`）
 * 會以 path alias 直接引用它，所以它不能牽動網站的任何模組（`server-only`、
 * `next`、`@supabase/*`、`react`，連 `@/lib/*` 的型別也不行，App 沒有那個別名）。
 * 產生這個形狀的純函式在 `./to-v1.ts`。
 *
 * 相容性（規格 §3.3）：v1 定案後只**新增**可選欄位；不改名、不改型別、不刪欄位、
 * 不改 enum 既有值的意義。App 必須忽略不認得的欄位與 enum 值。要破壞就開 v2。
 *
 * 慣例：
 * - 欄位名 camelCase；時間一律 ISO 8601 字串，顯示時區看 `timeZone`。
 * - 「待定」一律是 `null`，不臆測；伺服器內部的晉級佔位 id（`adv:…`）不會出現。
 * - 排名、晉級、最終名次、冠軍都是伺服器用公開頁同一套函式算好的（`results`），
 *   App 只顯示，不自行推導。
 */

export const PUBLIC_CONTRACT_VERSION = 1;

export type PublicUnitCategoryV1 = 'supervisor' | 'host' | 'executor' | 'coHost' | 'sponsor';

export type PublicStageFormatV1 =
  | 'round_robin'
  | 'swiss'
  | 'single_elim'
  | 'double_elim'
  | 'group_double_elim';

export type PublicStageStatusV1 = 'draft' | 'active' | 'complete';

/**
 * #70 階段進度，伺服器依該階段的場次推導（與公開頁排名的「已完成／暫定」同一套判斷）：
 * - `complete`：已有場次，而且沒有任何待打的場次（輪空、不用打的比賽不算待打）。
 * - `in_progress`：還有待打的場次，但至少一場要打的比賽已開始或已結束。
 * - `not_started`：還沒有場次，或要打的比賽都還沒開始（輪空、不用打、瑞士制預留時段不算開始）。
 */
export type PublicStageProgressV1 = 'not_started' | 'in_progress' | 'complete';

export type PublicMatchStatusV1 = 'pending' | 'playing' | 'done';

/** 已晉級／未晉級／待定（公開頁 `publicAdvancement`）。 */
export type PublicAdvancementV1 = 'advanced' | 'out' | 'tbd';

/** Organizer text only; never interpret the body as HTML or links. */
export interface PublicAnnouncementV1 {
  id: string;
  body: string;
  createdAt: string;
}

export interface PublicTournamentV1 {
  /** Absent on older servers or when announcements are unavailable. */
  announcements?: PublicAnnouncementV1[];
  contractVersion: 1;
  /** 這份快照讀取的時間（`readPublicBoard().readAt`）。 */
  readAt: string;
  timeZone: 'Asia/Taipei';
  tournament: PublicTournamentInfoV1;
  schedule: PublicScheduleV1;
  teams: PublicTeamV1[];
  stages: PublicStageV1[];
  matches: PublicMatchV1[];
  results: PublicResultsV1;
  /** 賽制摘要與比序說明，每個組別一份；賽事沒有組別時只有一份，`divisionId` 為 `null`。 */
  summary: PublicDivisionSummaryV1[];
  /**
   * #14 競賽規程（web v1.5.0 起）。規程已公開時才有；未公開為 `null`。較舊的伺服器
   * 沒有這個 key，App 要容忍它不存在。隱藏章節與其資料不會出現。
   */
  rules?: PublicRulesV1 | null;
  /**
   * #168 主辦方調整（只新增）：被主辦方從晉級名單移除的隊伍。`stageId` 是來源階段；
   * 沒有調整就是空陣列。較舊的伺服器沒有這個 key，App 要容忍它不存在。
   * 絕不含原因、操作者或建立時間。`replacementTeamId` 的 `null` 保留給之後的「只移除、不補位」。
   */
  advancementAdjustments?: PublicAdvancementAdjustmentV1[];
}

/** #168 一筆主辦方調整：只有「誰、哪個來源階段、怎麼被移除」。 */
export interface PublicAdvancementAdjustmentV1 {
  stageId: string;
  teamId: string;
  kind: 'disqualified' | 'withdrawn';
  replacementTeamId: string | null;
}

/** #14 公開的競賽規程。所有文字都是純文字，顯示時不可當成 HTML 或 Markdown。 */
export interface PublicRulesV1 {
  /** 規程內容最後修改的時間（ISO）；只切換公開不會改變它。 */
  updatedAt: string;
  /**
   * 第八章（報名）可見時才有。`url` 只會是 `https:` 網址，但顯示或開啟前仍應再檢查
   * scheme（只接受 `https:`）。`email` 只有通過嚴格格式檢查的值。
   */
  registration: {
    /** `YYYY-MM-DD`。 */
    deadline: string | null;
    url: string | null;
    /** 主辦方自填的費用說明（純文字）。 */
    fee: string | null;
    contacts: { name: string; phone: string | null; email: string | null }[];
  } | null;
  /** 第十三章（頒獎）可見時才有：參賽隊數達 `minTeams` 起取前 `places` 名，`minTeams` 遞增。 */
  awardRule: { minTeams: number; places: number }[] | null;
  /** 可見的章節，依顯示順序。 */
  chapters: PublicRulesChapterV1[];
}

export interface PublicRulesChapterV1 {
  /** 國字編號（「一」「二」…）；附件為 `null`。 */
  no: string | null;
  title: string;
  /** 系統自動帶入的行（日期、單位、賽制摘要等），每行一段。 */
  autoLines: string[];
  /** 主辦方寫的文字，`\n` 換行；可能是空字串。 */
  body: string;
}

export interface PublicTournamentInfoV1 {
  /** 賽事代碼，= 公開網址 `/p/<code>` 的 slug。 */
  code: string;
  /** UUID。本機追蹤用它偵測「同一個代碼換了賽事」。 */
  id: string;
  name: string;
  venue: string | null;
  /** 賽事單位，鍵依 指導→主辦→承辦→協辦→贊助 的順序；沒有的類別不出現。 */
  units: Partial<Record<PublicUnitCategoryV1, string[]>>;
  /** 落地頁有效公開時才會有賽事介紹入口。 */
  introPath?: string;
}

export interface PublicTournamentJoinV1 {
  contractVersion: 1;
  code: string;
  name: string;
  introPath: string | null;
  registrationOpen: boolean;
  schedulePublished: boolean;
}

export interface PublicScheduleV1 {
  days: PublicEventDayV1[];
  courts: PublicCourtV1[];
  divisions: PublicDivisionV1[];
}

export interface PublicEventDayV1 {
  id: string;
  /** `YYYY-MM-DD`，賽事時區的日期。 */
  date: string;
  /** 1 起算。 */
  dayOrder: number;
  /** 當天午夜起算的分鐘數；09:00 = 540。 */
  startMinute: number;
  /** 半開區間右端；整天 = 1440。 */
  endMinute: number;
  breaks: PublicBreakV1[];
}

export interface PublicBreakV1 {
  /** 當天午夜起算的分鐘數。 */
  startMinute: number;
  durationMinutes: number;
  label: string | null;
}

export interface PublicCourtV1 {
  id: string;
  courtNo: number;
  name: string | null;
}

export interface PublicDivisionV1 {
  id: string;
  /** 1 起算，組別的顯示順序。 */
  divisionOrder: number;
  name: string;
  courtNos: number[];
  /** `schedule.days` 的 0 起算索引。 */
  dayIndexes: number[];
  dayWindows: PublicDivisionDayWindowV1[];
  /** #14 隊數上限；未設定為 `null`。較舊的伺服器沒有這個欄位。 */
  teamCap?: number | null;
  /** #14 比賽型式：2 對 2、3 對 3 或自訂；未設定為 `null`。App 要容忍不認得的值。 */
  playFormat?: 'doubles' | 'triples' | 'custom' | null;
  /** `playFormat` 為 `'custom'` 時主辦方自填的文字（≤ 20 字），其餘為 `null`。以純文字顯示。 */
  playFormatCustom?: string | null;
  /** #14 目標球距離（公尺）；未設定為 `null`。 */
  targetDistance?: { min: number; max: number } | null;
  // 注意：組別欄位屬於已發布賽事的公開資料（divisions 表），即使規程第七章隱藏或規程未公開，
  // board 與 API 仍會輸出；只有 get_public_rules_v1（規程模式）依章節可見性過濾。這是設計，不是外洩。
}

export interface PublicDivisionDayWindowV1 {
  eventDayId: string;
  /** `null` = 沿用當天的時間。 */
  startMinute: number | null;
  endMinute: number | null;
}

export interface PublicTeamV1 {
  id: string;
  divisionId: string;
  name: string;
  org: string | null;
  seed: number | null;
  /** 組內的隊伍編號。 */
  teamNo: number;
  staff: PublicTeamStaffV1;
}

export interface PublicTeamStaffV1 {
  leader: string | null;
  manager: string | null;
  coach: string | null;
  /** 隊員 1～4，空白者略過，順序不變。 */
  members: string[];
}

export interface PublicStageV1 {
  id: string;
  divisionId: string;
  /** 組別內的階段順序，1 起算。 */
  stageOrder: number;
  name: string;
  format: PublicStageFormatV1;
  /** 賽制名稱，例如「分組循環」「雙敗淘汰」。 */
  formatLabel: string;
  /**
   * 歷史欄位，請用 `progress`：網站目前不會更新它，公開快照裡通常一直是 `draft`。
   * 保留只為相容（ADR 0005）。
   */
  status: PublicStageStatusV1;
  /** #70 階段進度（web v1.4.1 起）；較舊的伺服器沒有這個欄位，App 要容忍它不存在。 */
  progress: PublicStageProgressV1;
  /** 多循環賽的循環次數。 */
  cycles?: number;
}

export interface PublicMatchV1 {
  /** 瑞士 V2 輪空計入排名的標準比分，按場次 A／B 側排列。 */
  byeScore?: { a: number; b: number };
  /** 完賽同分；只有和局輸出。 */
  draw?: true;
  id: string;
  stageId: string;
  /** 階段內唯一的穩定識別；App 不要解析它。 */
  matchKey: string;
  /** 公開賽程表上的場次說明，例如「A 組 · 第 1 輪」「勝部 · 第 2 輪 第 1 場」。 */
  label: string;
  roundNo: number;
  /** 多循環賽的循環別，1 起算。 */
  cycleNo?: number;
  groupNo: number | null;
  /** 場次號碼；輪空沒有號碼。 */
  matchNo: number | null;
  courtNo: number | null;
  /** `null` = 待定（或輪空的空位）。 */
  teamAId: string | null;
  teamBId: string | null;
  /** 待定一方的說明（例如「A 組冠軍」「#3勝隊」）；有隊伍或說不出來源時為 `null`。 */
  slotALabel: string | null;
  slotBLabel: string | null;
  scoreA: number | null;
  scoreB: number | null;
  scheduledAt: string | null;
  /** `false` = 預估時間（公開頁顯示「約 10:30」）。 */
  exactTime: boolean;
  actualStartedAt: string | null;
  conditional: boolean;
  status: PublicMatchStatusV1;
  /** 輪空：沒有場地也沒有時間，不用打。 */
  bye: boolean;
  /** 瑞士制尚未配對的預留時段。 */
  reserved: boolean;
  /** 賽程已決定而不用打的比賽（例如不需要的冠軍賽第 2 場）。 */
  voided: boolean;
  /**
   * #135 淘汰制場次在籤表的位置（web v1.10.0 起）；循環、瑞士制為 `null`。
   * 較舊的伺服器沒有這個 key，App 要容忍它不存在（退回用 `roundNo`＋`label`）。
   */
  bracket?: PublicBracketPositionV1 | null;
  /** 場次標題附加資料，可與既有 `bracket` 一起讀取。 */
  titleMeta?: PublicMatchTitleMetaV1;
}

export interface PublicMatchTitleMetaV1 {
  /** 階段內的小組顯示名（例如「AA 組」）。 */
  groupLabel?: string;
  /** 場次實際決定的名次，同區段的前置場次則為整個區段。 */
  placeFrom?: number;
  placeTo?: number;
  classificationSemi?: 1 | 2;
  /** 標題用區域及區域內輪次，即使場次沒有 `bracket` 也可能提供。 */
  region?: PublicBracketRegionV1;
  bracketRound?: number;
}

/** 淘汰制籤表的區域：勝部、敗部、冠軍賽（雙敗）、名次賽。App 要容忍不認得的值。 */
export type PublicBracketRegionV1 = 'winners' | 'losers' | 'grand_final' | 'placement';

/** #135 一場淘汰制比賽在籤表上的位置，伺服器用公開頁籤表同一套規則算好。 */
export interface PublicBracketPositionV1 {
  region: PublicBracketRegionV1;
  /** 區域內第幾輪，1 起算（冠軍賽第 2 場為 `round: 2`）。 */
  round: number;
  /** 輪內第幾場，1 起算，由上而下。 */
  index: number;
  /** 分組雙敗淘汰的組號（1 起算）；其他賽制為 `null`。 */
  group: number | null;
  /** 輪次名稱，與公開頁籤表一致，例如「8 強」「決賽」「名次賽」「敗部 · 第 2 輪」「冠軍賽 第 2 場」。 */
  roundLabel: string;
  /**
   * 這場在「目前晉級最遠的隊伍走過的路線」上（公開頁籤表的紅線；冠軍確定後即冠軍路線）。
   * 分組雙敗每組各一條。
   */
  onLeaderPath: boolean;
}

export interface PublicResultsV1 {
  /** 每個循環／瑞士制階段的每一組積分榜（已有比賽的階段才出現）。 */
  standings: PublicStandingsTableV1[];
  /** 每個淘汰制階段的最終名次（ADR 0001）。 */
  finalPlacements: PublicFinalPlacementsV1[];
  /** 每個組別一筆（賽事沒有組別時一筆、`divisionId` 為 `null`）；未決定時 `teamId` 為 `null`。 */
  champions: PublicChampionV1[];
  /**
   * #19 組別總名次：最後階段設定為分段並列（`bands-v1`）的組別各一筆；
   * 設定為只公布名次範圍的組別不出現。
   */
  overallPlacements: PublicOverallPlacementsV1[];
}

/** #19 一個組別的總名次（分段並列，ADR 0001 延伸：即時推導、不存表）。 */
export interface PublicOverallPlacementsV1 {
  /** G5：僅 complete === true 時輸出最後階段的確認狀態；舊伺服器缺 key 時不顯示提示。 */
  confirmation?: 'reference' | 'confirmed';
  /** 賽事沒有組別時為 `null`。 */
  divisionId: string | null;
  rule: 'bands-v1';
  /** 所有需要的階段都已結束且晉級已送出。 */
  complete: boolean;
  /** 已決定的名次；未決定的隊伍不列出。 */
  places: PublicOverallPlaceV1[];
  /** web v1.47.0：最後階段尚有影響前三名的未處理並列；舊資料缺少時視為 false。 */
  hasPendingTieResolution?: boolean;
  /**
   * 頒獎名額 X（只新增；web v1.17.0 起）：「取 X 名頒獎，其餘名次僅供參考」。
   * `null` 或沒有這個 key 代表主辦方沒有設定。較舊的伺服器沒有這個 key，App 要容忍它不存在。
   */
  awardPlaces?: number | null;
  /**
   * 取消資格的隊伍（只新增；web v1.17.0 起）：不佔名次、不在 `places` 裡，依隊名排序，
   * 只含本組別的隊伍。只有 teamId，絕不含原因、操作者或時間。較舊的伺服器沒有這個 key。
   */
  disqualified?: string[];
}

export interface PublicOverallPlaceV1 {
  place: number;
  teamId: string;
  /** 並列區段的最後一名（例如 9–12 的 12）；沒有並列時為 `null`。 */
  bandEnd: number | null;
}

export interface PublicStandingsTableV1 {
  /** G1：僅完賽小組輸出；舊伺服器缺 key 時不顯示確認提示。 */
  confirmation?: 'reference' | 'confirmed';
  stageId: string;
  /** 1 起算的組號；整個階段只有一張表時為 `null`。 */
  groupNo: number | null;
  /** 顯示用組名（A、B…，跨階段累計）；`groupNo` 為 `null` 時也是 `null`。 */
  groupLabel: string | null;
  /** 這張表還沒結束的比賽數；大於 0 代表名次是暫定的。 */
  outstanding: number;
  /**
   * #285（只新增）：`true` 代表這張表的名次還會變。較舊的伺服器沒有這個 key，
   * App 要容忍它不存在。
   */
  provisional?: boolean;
  /** 這張表保證晉級的名額；沒有下一階段時為 `null`。 */
  guaranteedPlaces: number | null;
  /**
   * #330（只新增）：表下是否寫「比序相同，由大會加賽決定最終名次」。和網站公開排名頁
   * 同一個判斷（`showsTiePlayoffNotice`）：比序用完仍並列且會決定晉級或名次、或名次已由
   * 加賽紀錄決定；也包含有下一階段且晉級未送出時，並列隊伍全部在晉級名額內的情況。
   * 較舊的伺服器沒有這個 key，App 要容忍它不存在。
   */
  tiePlayoffNotice?: boolean;
  /** #19 這張表實際套用的比序文字，依套用順序（每個階段可不同）。 */
  tiebreakers: string[];
  rows: PublicStandingRowV1[];
}

export interface PublicStandingRowV1 {
  /** 只有允許平手的循環賽階段輸出。 */
  drawn?: number;
  points?: number;
  /** 1 起算；比序全部相同的隊伍並列同一名次。 */
  rank: number;
  teamId: string;
  played: number;
  won: number;
  lost: number;
  pointsFor: number;
  pointsAgainst: number;
  pointsDiff: number;
  /** 沒有下一階段時為 `null`。 */
  advancement: PublicAdvancementV1 | null;
  /**
   * #19 全組得分÷失分（參考值，四捨五入到小數 3 位）；失分 0 時為 `null`。
   * 規程制比的是相關隊伍間商率，所以這個值可能和名次順序不一致。
   */
  pointsRatio: number | null;
  /** #19 和下一名分開的比序項目文字（例如「相關隊伍商率」）；並列或最後一名為 `null`。 */
  decidedBy: string | null;
  /** #19 這一列的名次是由主辦方記錄的加賽或抽籤決定。 */
  tieResolution: 'playoff' | 'lot' | null;
  /**
   * #67 瑞士制排名方式（`swiss-v1:`）所選的比序項目數值，依套用順序，不含兩隊對戰；
   * 其他規則為 `null`。
   */
  tiebreakValues: PublicTiebreakValueV1[] | null;
}

/**
 * #67 一個比序項目的數值。`criterion` 是固定詞彙（只新增、不改名）：
 * `ow` 對手勝場、`owc1` 對手勝場（去最低）、`owm` 對手勝場（中間）、
 * `oow` 對手的對手勝場、`bow` 打敗對手的勝場、`prog` 累進分、
 * `pd` 小分差、`pr` 商率、`pf` 得分。
 */
export interface PublicTiebreakValueV1 {
  criterion: string;
  /** 畫面文字，例如「對手勝場」。 */
  label: string;
  /**
   * 對手類與 `prog` 為勝場數（可能是 .5）；`pd`、`pf` 為分數；
   * `pr` 為四捨五入到小數 3 位的商率，失分 0 時為 `null`。
   */
  value: number | null;
}

export interface PublicFinalPlacementsV1 {
  /** G5：僅組別最後階段為不分組單淘汰／雙敗且 complete === true 時輸出；缺 key 時不顯示提示。 */
  confirmation?: 'reference' | 'confirmed';
  /** G1：僅小組雙敗的已完賽小組輸出；未完賽小組不列入。 */
  groupConfirmations?: { groupNo: number; confirmation: 'reference' | 'confirmed' }[];
  stageId: string;
  /** 這個階段決定到第幾名（1～8）。 */
  scope: number;
  /** 所有名次都已由比賽結果決定。 */
  complete: boolean;
  /** 尚未完成的比賽數。 */
  outstanding: number;
  /**
   * 名次列表；同一 `place` 出現多筆代表並列。
   * `null` = 賽程圖尚未產生或無法驗證，`1..scope` 全部待定。
   */
  places: PublicPlacementV1[] | null;
}

export interface PublicPlacementV1 {
  place: number;
  /** `null` = 待定。 */
  teamId: string | null;
  /** 分組雙敗淘汰的組號；其他賽制為 `null`。 */
  groupNo: number | null;
}

export interface PublicChampionV1 {
  divisionId: string | null;
  /** 決定冠軍的階段；未決定時為 `null`。 */
  stageId: string | null;
  teamId: string | null;
}

export interface PublicDivisionSummaryV1 {
  divisionId: string | null;
  /** 比序，依實際套用順序（組別第一個有比序的階段的，循環賽或瑞士制；各階段見 `stages[].tiebreakers`）。 */
  tiebreakers: string[];
  /** 比序全部相同時怎麼辦。 */
  tiebreakNote: string;
  /** 有任何階段是預估時間時的說明。 */
  estimateNote: string | null;
  stages: PublicStageSummaryV1[];
}

export interface PublicStageSummaryV1 {
  stageId: string;
  stageOrder: number;
  name: string;
  formatLabel: string;
  /** 用一句話說明賽制。 */
  formatLine: string;
  /** 分組、分數、時間、場地、晉級等條列。 */
  items: { label: string; value: string }[];
  /** 只有雙敗淘汰會有：冠軍賽規則與說明。 */
  grandFinal: { label: string; hint: string } | null;
  estimated: boolean;
  estimateNote: string | null;
  /** #19 循環賽階段的比序文字（#67 起瑞士制有設定時也有）；其他賽制為 `null`。 */
  tiebreakers: string[] | null;
  /** #19 循環賽階段比序用完時怎麼辦（#67 起瑞士制有設定時也有）；其他賽制為 `null`。 */
  tiebreakNote: string | null;
}

/** 404 與 503 的回應 body。 */
export type PublicErrorV1 = { error: 'not_found' } | { error: 'unavailable' };
