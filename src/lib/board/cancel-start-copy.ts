/** Copy for the board's confirmed use of the existing start/undo action. */
export const CANCEL_START_COPY = {
  action: '取消開始',
  title: '取消開始？',
  description: (court: number | null) => court === null ? '這場回到未安排。' : `取消後場地 ${court} 變空場，這場回到未安排。`,
  check: '我確定這場退回未安排',
  back: '返回',
  scored: '這場已輸入比分，無法取消開始。',
} as const;

/** Preserve every existing action error except the approved board wording. */
export function cancelStartFailureMessage(error: string | null): string {
  return error === '這場比賽已有比分，無法復原為待賽，請用記分卡更正。'
    ? CANCEL_START_COPY.scored : error ?? '儲存未完成。';
}
