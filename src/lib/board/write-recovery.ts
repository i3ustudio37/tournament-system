import type { AdjustState } from '@/app/(app)/t/[id]/schedule/actions';
import type { LiveBufferConfirmation } from './live-buffer';
import { shortMatchNo, type BoardData, type BoardMatch } from './model';
import type { RankConfirm } from './rank-confirm';
import type { RollbackPreview } from './rollback-correction';

export const OFFLINE_BEFORE_SEND = '離線中，尚未送出';
export const CONFIRMATION_TIMEOUT = 20_000;

export type PanelView = 'main' | 'score' | 'cancel' | 'forfeit' | 'forfeit-confirm' | 'move' | 'move-confirm' | 'rollback' | 'void' | 'rank-confirm' | 'cancel-start';
export interface PanelDraft {
  view: PanelView;
  a: number | null;
  b: number | null;
  forfeiting: 'a' | 'b';
  targetCourt: number | null;
  checked: boolean;
  warning?: AdjustState;
  startRest?: LiveBufferConfirmation;
  cascade: RollbackPreview | null;
  rankConfirm: RankConfirm | null;
}

type MatchOperation =
  | { kind: 'score' | 'correction' | 'forfeit' | 'rank-score' | 'rollback'; a: number; b: number }
  | { kind: 'move' | 'move-called' | 'call'; court: number }
  | { kind: 'start' | 'batch-start' | 'cancel-start' | 'void' | 'undo' | 'cancel-call' };

export interface MatchExpectation { match: BoardMatch; revision: number }
export type Submission =
  | { id: string; label: string; before: { match: BoardMatch | undefined; revision: number }; operation: MatchOperation; draft?: PanelDraft }
  | { id: string; label: string; before: { disabled: boolean | undefined; revision: number }; operation: { kind: 'disable' | 'enable'; court: number }; draft?: never };

export function matchSubmission(match: BoardMatch, revision: number, operation: MatchOperation, draft?: PanelDraft): Submission {
  return { id: match.id, label: matchLabel(match), before: { match, revision }, operation, draft };
}

export function matchLabel(match: BoardMatch): string {
  return match.matchNo == null ? shortMatchNo(match) || match.label : `第 ${match.matchNo} 場`;
}

export type RecoveryPhase = 'waiting' | 'checking' | 'unavailable' | 'same' | 'changed' | 'manual';
export type RecoveryEntry = Submission & { group: number; phase: RecoveryPhase; forceReview?: boolean; snapshot?: BoardData };
export type RecoveryEntries = ReadonlyMap<string, RecoveryEntry>;

const operationLabel = {
  score: '儲存', correction: '儲存', forfeit: '儲存', 'rank-score': '儲存',
  start: '開始', 'batch-start': '開始', 'cancel-start': '取消開始', void: '取消賽果',
  move: '換場地', 'move-called': '換場地', call: '叫場', 'cancel-call': '取消叫場',
  rollback: '回溯更正', undo: '復原', disable: '停用', enable: '啟用',
} as const;

export function pendingWriteText(entry: Submission): string {
  const kind = entry.operation.kind;
  const space = kind === 'disable' || kind === 'enable' ? ' ' : '';
  return `${entry.label}${space}${operationLabel[kind]}結果尚未確認`;
}

function recordIdentity(a: BoardMatch, b: BoardMatch): boolean {
  return a.id === b.id && a.stageId === b.stageId && a.matchKey === b.matchKey && a.divisionId === b.divisionId &&
    a.teamAId === b.teamAId && a.teamBId === b.teamBId;
}

function sameTime(a: string | null, b: string | null) {
  return a === b || (a !== null && b !== null && Date.parse(a) === Date.parse(b));
}

function sameScores(a: BoardMatch, b: BoardMatch) {
  return a.scoreA === b.scoreA && a.scoreB === b.scoreB &&
    JSON.stringify(a.endScores ?? null) === JSON.stringify(b.endScores ?? null);
}

function samePlacement(a: BoardMatch, b: BoardMatch) {
  return a.court === b.court && sameTime(a.scheduledAt, b.scheduledAt);
}

export function sameMatchRecord(current: BoardMatch, before: BoardMatch): boolean {
  return recordIdentity(current, before) && current.status === before.status && current.boardStatus === before.boardStatus &&
    sameScores(current, before) && samePlacement(current, before) && sameTime(current.actualStartedAt, before.actualStartedAt);
}

function reachedTarget(current: BoardMatch, before: BoardMatch, operation: MatchOperation): boolean {
  if (!recordIdentity(current, before)) return false;
  const sameStart = sameTime(current.actualStartedAt, before.actualStartedAt);
  switch (operation.kind) {
    case 'score':
    case 'correction':
    case 'forfeit':
    case 'rank-score':
      return current.status === 'done' && current.boardStatus === 'dn' && sameStart &&
        current.scoreA === operation.a && current.scoreB === operation.b && current.endScores === null;
    case 'start':
    case 'batch-start':
      return current.status === 'playing' && current.boardStatus === 'lv' && before.actualStartedAt === null &&
        current.actualStartedAt !== null && current.scoreA === 0 && current.scoreB === 0 && current.endScores === null && samePlacement(current, before);
    case 'cancel-start':
    case 'void':
      return current.status === 'pending' && current.boardStatus === 'no' && current.scoreA === null &&
        current.scoreB === null && current.endScores === null && current.actualStartedAt === null && samePlacement(current, before);
    case 'move': {
      // adjustForm sends the original Taipei clock time at minute precision.
      const minute = before.scheduledAt === null ? NaN : Math.floor(Date.parse(before.scheduledAt) / 60_000) * 60_000;
      return current.status === 'playing' && current.boardStatus === 'lv' && sameStart && sameScores(current, before) &&
        current.court === operation.court && current.scheduledAt !== null && Date.parse(current.scheduledAt) === minute;
    }
    case 'undo':
      return current.status === 'playing' && current.boardStatus === 'lv' && sameStart && samePlacement(current, before) && sameScores(current, before);
    default:
      return false;
  }
}

export function reconcileWrite(entry: RecoveryEntry, snapshot: BoardData):
  | { phase: 'same' | 'changed' | 'manual' }
  | { phase: 'complete'; message: string } {
  const { operation, before, label } = entry;
  switch (operation.kind) {
    case 'call':
    case 'cancel-call':
    case 'move-called':
    case 'rollback':
    case 'disable':
    case 'enable':
      return { phase: 'manual' };
  }
  if (entry.forceReview) return { phase: 'changed' };
  const current = snapshot.matches.find(({ id }) => id === entry.id);
  if (current && 'match' in before && before.match) {
    const starting = operation.kind === 'start' || operation.kind === 'batch-start';
    const stillCalled = starting && snapshot.courtMove?.calls.some(({ matchId }) => matchId === entry.id);
    if (!stillCalled && reachedTarget(current, before.match, operation)) {
      if (reachedTarget(before.match, before.match, operation)) return { phase: 'complete', message: '目前紀錄與送出內容一致' };
      const action = operationLabel[operation.kind];
      const suffix = action === '儲存' ? '比分已儲存' : operation.kind === 'undo' ? '已復原為進行中' : `已${action}`;
      return { phase: 'complete', message: label + suffix };
    }
    if (sameMatchRecord(current, before.match)) return { phase: 'same' };
  }
  return { phase: 'changed' };
}

export function recoveryGroup(entries: RecoveryEntries, group: number): RecoveryEntry[] {
  return [...entries.values()].filter((entry) => entry.group === group);
}

export function currentRecord(entry: RecoveryEntry): string {
  const { snapshot, operation } = entry;
  if (!snapshot) return '目前無法取得紀錄';
  if (operation.kind === 'disable' || operation.kind === 'enable') {
    const court = snapshot.courts.find(({ courtNo }) => courtNo === operation.court);
    if (!court) return '目前無法取得紀錄';
    const occupant = snapshot.matches.find((match) => match.court === court.courtNo && (match.boardStatus === 'wt' || match.boardStatus === 'lv'));
    return [court.disabled ? '停用' : '啟用', occupant && `${matchLabel(occupant)} ${matchRecord(occupant, snapshot)}`].filter(Boolean).join('・');
  }
  const match = snapshot.matches.find(({ id }) => id === entry.id);
  return match ? matchRecord(match, snapshot) : '目前無法取得場次紀錄';
}

function matchRecord(match: BoardMatch, snapshot: BoardData): string {
  const call = snapshot.courtMove?.calls.find(({ matchId }) => matchId === match.id);
  const court = call?.courtNo ?? match.court;
  const status = match.boardStatus === 'wt' ? '已叫場' : match.boardStatus === 'lv' ? '進行中' : match.boardStatus === 'dn' ? '已完賽' : '未叫場';
  const score = match.scoreA !== null && match.scoreB !== null ? `${match.scoreA}:${match.scoreB}` : null;
  return [status, court !== null && `場地 ${court}`, `${match.teamA}－${match.teamB}`, score].filter(Boolean).join('・');
}

export function changedRecord(entry: RecoveryEntry): string {
  const match = entry.snapshot?.matches.find(({ id }) => id === entry.id);
  const score = match && match.scoreA !== null && match.scoreB !== null ? `${match.scoreA}:${match.scoreB}` : null;
  return score && operationLabel[entry.operation.kind] === '儲存'
    ? `目前紀錄 ${score}`
    : `目前紀錄 ${currentRecord(entry)}`;
}
