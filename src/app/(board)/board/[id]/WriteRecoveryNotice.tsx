'use client';

import { Button, Callout } from '@/ds';
import { changedRecord, currentRecord, pendingWriteText, type RecoveryEntry } from '@/lib/board/write-recovery';

export function WriteRecoveryNotice({ entries, offline, onCheck, onReview, onRetry, onEdit, onOpen }: {
  entries: readonly RecoveryEntry[];
  offline: boolean;
  onCheck: () => void;
  onReview?: () => void;
  onRetry?: () => void;
  onEdit?: (entry: RecoveryEntry) => void;
  onOpen?: () => void;
}) {
  const [first] = entries;
  if (!first) return null;
  const pending = entries.filter(({ phase }) => phase === 'waiting' || phase === 'checking' || phase === 'unavailable');
  const same = entries.filter(({ phase }) => phase === 'same');
  const changed = entries.filter(({ phase }) => phase === 'changed');
  const manual = entries.filter(({ phase }) => phase === 'manual');
  return <>
    {pending.length > 0 && <Callout tone="warning" role="status"
      title={pending.some(({ phase }) => phase === 'checking') ? '確認中' : pending.map(pendingWriteText).join('、')}
      body={pending.some(({ phase }) => phase === 'checking') ? pending.map(({ label }) => label).join('、') : undefined}
      action={pending.some(({ phase }) => phase === 'unavailable') && !pending.some(({ phase }) => phase === 'checking')
        ? <Button variant="secondary" onClick={onCheck}>重新查詢</Button> : undefined} />}
    {same.length > 0 && <Callout tone="warning" role="status"
      body={same.map(({ label }) => `${label}目前仍為原紀錄，可重新送出`).join('、')}
      action={onRetry ? <Button variant="secondary" disabled={offline} onClick={onRetry}>重新送出</Button>
        : onOpen ? <Button variant="secondary" onClick={onOpen}>開啟場次</Button> : undefined} />}
    {changed.map((entry) => <Callout key={entry.id} tone="warning" role="status"
      title={entries.length > 1 ? entry.label : undefined} body={changedRecord(entry)}
      action={onEdit ? <Button variant="secondary" disabled={offline} onClick={() => onEdit(entry)}>以目前紀錄重新編輯</Button>
        : onOpen ? <Button variant="secondary" onClick={onOpen}>開啟場次</Button> : undefined} />)}
    {manual.length > 0 && <Callout tone="warning" role="status"
      title={first.operation.kind === 'disable' || first.operation.kind === 'enable'
        ? `請核對${first.label} 目前狀態` : `請核對${first.label}與後續場次目前狀態`}
      body={<ul>{manual.map((entry) => <li key={entry.id}>{entry.label}・{currentRecord(entry)}</li>)}</ul>}
      action={onReview && <Button variant="secondary" disabled={offline} onClick={onReview}>已核對</Button>} />}
  </>;
}
