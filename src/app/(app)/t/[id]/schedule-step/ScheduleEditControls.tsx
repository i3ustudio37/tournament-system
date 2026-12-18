'use client';

import { useRef, useState, type ReactNode } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Badge, Button, Callout, Icon, IconButton, Menu, Toast } from '@/ds';
import { shortDate, shortDateWithWeekday } from '@/lib/divisions/board';
import { formatClockMinute } from '@/lib/clock-text';
import type { BlockingLockedMatch } from '@/lib/stages/locked-placement';
import {
  bulkScheduleLockIds, canMoveScheduleMatch, canSwapScheduleMatches, scheduleEditCounts, scheduleMatchNumber, schedulePositionText,
  scheduleRestoreDestination,
  type ScheduleEditModel, type ScheduleMatchEdit, type SchedulePosition,
} from '@/lib/stages/schedule-edit-model';
import type { ScheduleEditor, ScheduleEditPreview } from './useScheduleEditor';
import styles from './ScheduleEdit.module.css';

const blockerGuidance = {
  unlockable: '本次重排可解除鎖定或調整場次位置。',
  retained: '這場在重排範圍外。請調整占用位置，或將該組納入重排並處理鎖定。',
  recorded: '這場已有比賽紀錄。請調整其他場次的場地或時間。',
};

export function BlockedLockedMatches({ matches, conflictMessages = [] }: {
  matches: readonly BlockingLockedMatch[];
  conflictMessages?: readonly string[];
}) {
  return <Callout tone="danger" title="無法產生賽程"
    body={<>
      {conflictMessages.map((message) => <p key={message} className={styles.blockingText}>{message}</p>)}
      <ul className={styles.impacts}>{matches.map(match =>
        <li key={`${match.matchId}:${match.reason}`}>
          {match.matchNo === null ? '尚無場次號' : `場次 ${match.matchNo}`} · {match.divisionName} · {match.reason}
          {match.source && <div className={styles.blockingText}>{blockerGuidance[match.source]}</div>}
        </li>)}</ul>
    </>} />;
}

export function ScheduleEditToolbar({ model, editor, dayId, divisionId, revision, preview }: {
  model: ScheduleEditModel; editor: ScheduleEditor; dayId: string; divisionId: string | null; revision: number;
  preview?: ScheduleEditPreview;
}) {
  const scopeKey = JSON.stringify([divisionId, divisionId === null ? dayId : null, revision]);
  const [menuScope, setMenuScope] = useState(preview?.lockMenu ? scopeKey : null);
  const lockMenu = menuScope === scopeKey;
  if (menuScope !== null && !lockMenu) setMenuScope(null);
  const matches = Object.values(model.byId);
  const counts = scheduleEditCounts(matches, divisionId);
  const name = model.resources.divisions.find(division => division.id === divisionId)?.name;
  const scope = name ?? '這一天';
  const locks = bulkScheduleLockIds(matches, divisionId, dayId, true);
  const unlocks = bulkScheduleLockIds(matches, divisionId, dayId, false);
  const scopedCount = locks.length + unlocks.length;
  const day = divisionId === null ? model.resources.days.find(day => day.id === dayId) : undefined;
  const meta = (count: number) => `${day ? `${shortDate(day.date)} · ` : ''}${count.toLocaleString('zh-TW')} 場`;
  const scopeText = (ids: string[]) => name ? `${name} · ${meta(ids.length)}` : meta(ids.length);
  const bulkTrigger = useRef<HTMLDivElement>(null);
  const closeBulk = () => {
    setMenuScope(null);
    bulkTrigger.current?.querySelector('button')?.focus();
  };
  return <>
    {(editor.editing || (editor.mode === 'live' && (counts.lockedMatchCount > 0 || counts.adjustedMatchCount > 0))) && <div className={styles.counts}>
      <span><ScheduleEditBadge locked withIcon /><small>{counts.lockedMatchCount} 場</small></span>
      {counts.adjustedMatchCount > 0 && <span><ScheduleEditBadge withIcon /><small>{counts.adjustedMatchCount} 場</small></span>}
    </div>}
    <Button variant={editor.editing ? 'ink' : 'secondary'} size="sm" iconLeft={editor.editing ? 'check' : 'pencil'} iconSize={14}
      aria-pressed={editor.editing} disabled={editor.busy} onClick={() => {
        setMenuScope(null);
        editor.toggleEditing();
      }}>{editor.editing ? '完成' : '編輯'}</Button>
    {editor.editing && <div ref={bulkTrigger} className={styles.menuAnchor} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setMenuScope(null);
    }}>
      <Button variant="secondary" size="sm" iconLeft="lock" iconRight="chevron-down" iconSize={14} aria-haspopup="menu"
        aria-expanded={lockMenu} disabled={editor.busy || scopedCount === 0}
        onClick={() => setMenuScope(lockMenu ? null : scopeKey)} onKeyDown={event => {
          if (event.key === 'Escape') closeBulk();
        }}>鎖定</Button>
      {lockMenu && <Menu className={styles.bulkMenu} width={264} style={{ maxWidth: 'calc(100dvw - var(--space-4))' }}
        onClose={closeBulk} items={[
          { id: 'lock', label: <span className={styles.bulkLabel} title={`鎖定${scope}`}>鎖定{scope}</span>,
            meta: meta(locks.length), icon: 'lock', disabled: locks.length === 0,
            onSelect: () => { closeBulk(); editor.execute({ kind: 'locks', ids: locks, locked: true, scope: scopeText(locks) }, revision); } },
          { id: 'unlock', label: <span className={styles.bulkLabel} title={`解除${scope}的鎖定`}>解除{scope}的鎖定</span>,
            meta: meta(unlocks.length), icon: 'lock-open', disabled: unlocks.length === 0,
            onSelect: () => { closeBulk(); editor.execute({ kind: 'locks', ids: unlocks, locked: false, scope: scopeText(unlocks) }, revision); } },
        ]} />}
    </div>}
  </>;
}

function ScheduleEditBadge({ locked = false, withIcon = false }: { locked?: boolean; withIcon?: boolean }) {
  return <Badge tone={locked ? 'neutral' : 'info'} size="sm" style={{ lineHeight: 'var(--space-4)', border: 0 }}>
    {withIcon && <Icon name={locked ? 'lock' : 'shuffle'} size={14} />}
    {locked ? '已鎖定' : '已調整'}
  </Badge>;
}

export function ScheduleEditBadges({ match }: { match: ScheduleMatchEdit }) {
  return <>
    {match.locked && <ScheduleEditBadge locked />}
    {match.adjusted && <ScheduleEditBadge />}
  </>;
}

export function ScheduleMatchControls({ match, editor, list }: {
  match: ScheduleMatchEdit; editor: ScheduleEditor; list?: boolean;
}) {
  const [menuPosition, setMenuPosition] = useState<{ left: number; top: number } | null>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const lockLabel = match.locked ? '解除鎖定' : '鎖定這場';
  const toggleLock = () => editor.execute({ kind: 'locks', ids: [match.id], locked: !match.locked });
  const closeMenu = () => {
    setMenuPosition(null);
    menuButton.current?.focus();
  };
  return <div className={list ? styles.rowControls : styles.cellControls}>
    <div className={styles.menuAnchor} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setMenuPosition(null);
    }}>
      <IconButton ref={menuButton} size="sm" variant="ghost" useCssOpacity icon="ellipsis" type="button" className={styles.matchMenuButton}
        style={{ display: 'grid', placeItems: 'center', justifyContent: 'normal', width: 24, padding: 0, border: 0, borderRadius: 'var(--radius-sm)' }}
        aria-label={match.matchNo === null ? '場次操作' : `${scheduleMatchNumber(match)} 的操作`}
        aria-haspopup="menu" aria-expanded={menuPosition !== null} disabled={editor.busy}
        onKeyDown={event => { if (event.key === 'Escape') closeMenu(); }}
        onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          setMenuPosition(menuPosition ? null : { left: Math.max(8, Math.min(rect.left, window.innerWidth - 158)),
            top: Math.min(rect.bottom, window.innerHeight - 152) });
        }} />
      {menuPosition && <Menu width={150} className={styles.cardMenu} style={menuPosition} onClose={closeMenu}
        onSelect={closeMenu} items={[
          ...(editor.mode === 'live' || match.movable ? [{ id: 'move', label: '移到…', icon: 'move', disabled: !match.movable,
            onSelect: () => editor.choose('choose-move', match) },
          { id: 'swap', label: '與…對調', icon: 'arrow-left-right', disabled: !match.movable,
            onSelect: () => editor.choose('choose-swap', match) }] : []),
          { id: 'lock', label: match.locked ? '解除鎖定' : '鎖定', icon: match.locked ? 'lock-open' : 'lock',
            disabled: match.position === null, onSelect: toggleLock },
        ]} />}
    </div>
    {match.position !== null && <IconButton className={styles.rowLock} size="sm" variant={match.locked ? 'ghost' : 'secondary'}
      icon={match.locked ? 'lock' : 'lock-open'} aria-label={`${scheduleMatchNumber(match)}：${lockLabel}`} title={lockLabel}
      disabled={editor.busy} onClick={toggleLock} useCssOpacity={list} />}
  </div>;
}

export function ScheduleDropSlot({ editor, model, position, list, ghost }: {
  editor: ScheduleEditor; model: ScheduleEditModel; position: SchedulePosition; list?: boolean; ghost?: ReactNode;
}) {
  const drop = editor.positionDrop(position);
  const court = model.resources.courts.find(court => court.courtNo === position.courtNo);
  const empty = `${court?.name || `場地 ${position.courtNo}`}・空`;
  const slot = <div {...drop} className={list ? styles.emptyRow : styles.emptySlot}>
    {drop['data-drop-target'] ? <>
      <span className={styles.dropLabel}>放到 {schedulePositionText(model, position)}</span>
      {list ? empty : ghost && <div className={styles.ghost} aria-hidden="true">{ghost}</div>}
    </>
      : list ? empty : null}
  </div>;
  return list ? <div className={styles.emptyListSlot}>
    <Icon name="grip-vertical" size={14} /><span className={styles.emptyCourt}>{position.courtNo}</span>{slot}
  </div> : slot;
}

export function ScheduleRenumberNotice({ model, editor }: { model: ScheduleEditModel; editor: ScheduleEditor }) {
  if (model.numbering.unordered === 0) return null;
  const examples = model.numbering.unorderedIds.slice(0, 2).flatMap(id => {
    const match = model.byId[id];
    return match?.position && match.matchNo !== null
      ? [`${scheduleMatchNumber(match)} 在 ${formatClockMinute(match.position.minute)}`] : [];
  });
  const detail = examples.length > 0 ? `：${examples.join('、')}` : '';
  return <Callout tone="info" icon="hash" iconSize={16}
    title={`場次號和時間順序不一致（${model.numbering.unordered} 場）${detail}`}
    action={<Button type="button" variant="secondary" size="sm" iconLeft="hash" iconSize={14} disabled={editor.busy}
      style={{ background: 'var(--surface)' }}
      onClick={editor.renumber}>依時間重新編號</Button>} />;
}

export function ScheduleDraftNotice({ editor }: { editor: ScheduleEditor }) {
  const count = editor.draftChanges;
  if (count === 0) return null;
  return <Callout tone="info" iconSize={16}
    title={editor.editing ? `草稿 · ${count} 場變更` : `有 ${count} 場變更尚未套用。`}
    action={editor.editing ? <>
      <Button variant="secondary" size="sm" disabled={editor.applyDisabled} onClick={() => editor.requestDraft('apply')}>套用</Button>
      <Button variant="secondary" size="sm" disabled={editor.busy} onClick={() => editor.requestDraft('discard')}>捨棄</Button>
    </> : <Button variant="secondary" size="sm" disabled={editor.busy} onClick={editor.toggleEditing}>繼續編輯</Button>} />;
}

const conflictReasons = {
  not_movable: '已叫場或已開始',
  source_changed: '場地、時間、固定狀態或場次號已在其他地方變更',
  invalid_placement: '場地或時間不在這組的比賽時間內',
  number_taken: '場次號和其他比賽重複',
};

function ChooseDestination({ model, editor, match, swap }: {
  model: ScheduleEditModel; editor: ScheduleEditor; match: ScheduleMatchEdit; swap: boolean;
}) {
  const [dayId, setDay] = useState(match.position?.dayId ?? '');
  const [courtNo, setCourt] = useState(match.position?.courtNo ?? 0);
  const [time, setTime] = useState(match.position ? formatClockMinute(match.position.minute) : '');
  const [otherId, setOther] = useState('');
  const [hours, minutes] = time.split(':').map(Number);
  const position = { dayId, courtNo, minute: hours * 60 + minutes };
  const other = model.byId[otherId];
  const candidates = swap ? Object.values(model.byId).filter(other => canSwapScheduleMatches(model, match, other)) : [];
  const division = model.resources.divisions.find(division => division.id === match.divisionId);
  const swapTitle = match.matchNo === null ? '與場次對調' : `與${scheduleMatchNumber(match)} 對調`;
  return <ConfirmDialog open variant="sheet" level={1} title={swap ? swapTitle : `移動${scheduleMatchNumber(match)}`}
    confirmLabel={swap ? '繼續' : '移動'} confirmDisabled={swap ? !other : !canMoveScheduleMatch(model, match, position)}
    onClose={editor.close} onConfirm={() => {
      if (swap && other) editor.requestSwap(match, other);
      else if (!swap) editor.requestMove(match, position);
    }}>
    <div className={styles.destination}>
      {swap ? <label>場次<select value={otherId} onChange={event => setOther(event.target.value)}>
        <option value="">選擇場次</option>
        {candidates.map(other => <option key={other.id} value={other.id}>
          {scheduleMatchNumber(other)} · {other.divisionName} · {schedulePositionText(model, other.position!, true)}
        </option>)}
      </select></label> : <>
        <label>比賽日<select value={dayId} onChange={event => setDay(event.target.value)}>
          {model.resources.days.filter((_, index) => division?.dayIndexes.includes(index)).map(day =>
            <option key={day.id} value={day.id}>{shortDateWithWeekday(day.date)}</option>)}
        </select></label>
        <label>場地<select value={courtNo} onChange={event => setCourt(Number(event.target.value))}>
          {model.resources.courts.filter(court => division?.courtNos.includes(court.courtNo)).map(court =>
            <option key={court.id} value={court.courtNo}>{court.name || `場地 ${court.courtNo}`}</option>)}
        </select></label>
        <label>時間<input type="time" required value={time} onChange={event => setTime(event.target.value)} /></label>
      </>}
    </div>
  </ConfirmDialog>;
}

export function ScheduleEditFeedback({ model, editor, draftNumberChanges }: {
  model: ScheduleEditModel; editor: ScheduleEditor; draftNumberChanges: number;
}) {
  const { dialog, error, notice, draftConflicts } = editor;
  const draftDialog = dialog?.kind === 'apply' || dialog?.kind === 'discard' ? dialog : null;
  const draftLabel = draftDialog?.kind === 'apply' ? '套用' : '捨棄';
  const draftWarning = Boolean(draftDialog?.conflicts?.length);
  const undo = dialog?.kind === 'conflict' && dialog.command.kind === 'move' && dialog.command.undo ? dialog.command : null;
  return <>
    {error?.error && <Callout tone="danger" title={error.error}
      body={error.conflicts.length > 0 || error.warnings?.length ? <>
        {error.conflicts.length > 0 && <>
          <p className={styles.blockingText}>請先排開下列衝突。</p>
          <ul className={styles.impacts}>{error.conflicts.map((message) => <li key={message}>{message}</li>)}</ul>
        </>}
        {error.warnings?.length ? <ul className={styles.impacts}>{error.warnings.map(({ message }, index) => <li key={`${index}-${message}`}>{message}</li>)}</ul> : null}
      </> : undefined} />}
    {draftConflicts && draftConflicts.length > 0 && <Callout tone="danger"
      title={`有 ${draftConflicts.length} 場無法套用：`}
      action={draftConflicts.some(({ numberChanged, reason }) => numberChanged || reason === 'number_taken') &&
        <Button variant="secondary" size="sm" disabled={editor.busy} onClick={editor.renumber}>依時間重新編號</Button>}
      body={<ul className={styles.impacts}>{draftConflicts.map((match) =>
        <li key={match.matchId}>
          {scheduleMatchNumber(match)} {match.teamA} vs {match.teamB}：{conflictReasons[match.reason]}{' '}
          <Button variant="secondary" size="sm" disabled={editor.busy}
            onClick={() => editor.executeDraft({ kind: 'remove', matchId: match.matchId })}>從草稿移除</Button>
        </li>)}</ul>} />}
    {draftDialog && <ConfirmDialog open variant="sheet" level={draftWarning ? 2 : 1} nativeCheckbox={draftWarning}
      resetKey={draftDialog.warningKey} title={`${draftLabel} ${draftDialog.count} 場變更？`} confirmLabel={draftLabel}
      confirmDisabled={draftDialog.kind === 'apply' && editor.applyDisabled}
      impacts={draftDialog.kind === 'apply' && draftNumberChanges > 0 ? [
        `${draftNumberChanges} 場場次號會改變`,
        '已列印或傳出去的賽程表要重印。',
      ] : undefined}
      onClose={editor.close} onConfirm={() => editor.executeDraft(draftDialog, draftDialog.revision, draftDialog.warningKey)}>
      {draftWarning && <ul className={styles.impacts}>
        {draftDialog.conflicts?.map((message, index) => <li key={`${index}-${message}`}>{message}</li>)}
      </ul>}
    </ConfirmDialog>}
    {(dialog?.kind === 'choose-move' || dialog?.kind === 'choose-swap') &&
      <ChooseDestination key={`${dialog.match.id}:${dialog.kind}`} model={model} editor={editor}
        match={dialog.match} swap={dialog.kind === 'choose-swap'} />}
    {dialog?.kind === 'swap' && <ConfirmDialog open variant="sheet" level={1}
      title={`對調${scheduleMatchNumber(dialog.command.match)}和${scheduleMatchNumber(dialog.command.other)}`}
      body="兩場都會標成「已調整」。場次號不變。" confirmLabel="對調"
      onClose={editor.close} onConfirm={() => editor.execute(dialog.command, dialog.revision)}>
      <div className={styles.swap}>
        {[dialog.command.match, dialog.command.other].map((match, index, matches) => {
          const from = match.position;
          const to = matches[1 - index].position;
          if (!from || !to) return null;
          return <div className={styles.swapMatch} key={match.id}>
            <div>
              <b>{scheduleMatchNumber(match)}</b>
              <span>{[match.divisionName, match.stageContext].filter(Boolean).join(' · ')}</span>
              <strong>{schedulePositionText(model, from, from.dayId !== to.dayId)}</strong>
            </div>
            <Icon name="arrow-right" size={18} />
            <div>
              <span>換到</span>
              <strong>{schedulePositionText(model, to, from.dayId !== to.dayId)}</strong>
            </div>
          </div>;
        })}
      </div>
    </ConfirmDialog>}
    {dialog?.kind === 'conflict' && <ConfirmDialog open variant="sheet" level={2} nativeCheckbox
      resetKey={dialog.warningKey} title={undo ? '復原場次前請確認' : '這樣排會有衝突'}
      body={undo ? `復原至 ${scheduleRestoreDestination(model, undo.position)}`
        : dialog.command.kind === 'locks' ? dialog.command.scope : undefined}
      confirmLabel={undo ? '仍要復原' : '仍要儲存'} cancelLabel={undo ? '取消復原' : '放回原位'}
      checkLabel={undo ? '我已確認以上情況，仍要復原' : '我已確認以上情況，仍要儲存'}
      onClose={editor.close} onConfirm={() => editor.execute(dialog.command, dialog.revision, dialog.warningKey)}>
      <ul className={styles.impacts}>{dialog.conflicts.map((message, index) => <li key={`${index}-${message}`}>{message}</li>)}</ul>
    </ConfirmDialog>}
    {dialog?.kind === 'renumber' && <ConfirmDialog open variant="sheet" level={1}
      title="依時間重新編號" confirmLabel="依時間重新編號"
      impacts={[
        `${model.numbering.total} 場照開打時間重新排場次號`,
        `${model.numbering.changed.length} 場號碼會改變`,
        ...(editor.mode === 'draft'
          ? ['已叫場的比賽號碼不變。', '按套用後才生效。']
          : ['已列印或傳出去的賽程表要重印。']),
      ]} onClose={editor.close} onConfirm={() => editor.execute({ kind: 'renumber' }, dialog.revision)} />}
    {notice && <div className={styles.toast}>
      <Toast message={notice.message} actionLabel={notice.undo && !editor.busy ? '復原' : undefined}
        onAction={notice.undo ? () => editor.execute(notice.undo!, notice.revision) : undefined}
        onDismiss={editor.dismissNotice} />
    </div>}
  </>;
}
