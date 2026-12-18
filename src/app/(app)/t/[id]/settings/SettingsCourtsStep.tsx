'use client';

import { useState } from 'react';
import { Callout, Badge, Button, Card, CourtRow, Icon, Input } from '@/ds';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState } from '@/components/EmptyState';
import { useSettingsAutosave } from './useSettingsAutosave';
import { SettingsReloadAction, settingsConflictMessage } from './SettingsReloadAction';
import type { Court } from '@/lib/divisions/types';
import {
  COURT_NAME_MAX_LENGTH,
  DEFAULT_COURT_NAME_PREFIX,
  validateCourtBatchInput,
} from '@/lib/divisions/validate';
import { publishedSettingsPolicy } from '@/lib/published-settings';
import { isCourtsComplete } from '@/lib/settings-steps';
import { LIMITS } from '@/lib/stages/config';
import { withLockedMatchImpact } from '@/lib/stages/schedule-edit-model';
import { addCourts, deleteCourt, renameCourt, type ResourceWriteState } from '../resource-actions';
import { extractClearedMatchesNotice, type AutosavePhase } from './SettingsBasicStep';
import { useResourceRevisions } from './useResourceRevisions';
import styles from './SettingsWorkspace.module.css';

const INITIAL_ACTION: ResourceWriteState = { error: null, savedAt: null };

function CourtRowItem({
  tournamentId,
  revision,
  court,
  deleteDisabled,
  unstartedMatchCount,
  lockedMatchCount,
  specimenMode,
  revisions,
  onStatusChange,
}: {
  tournamentId: string;
  revision: number;
  court: Court;
  deleteDisabled: boolean;
  unstartedMatchCount: number;
  lockedMatchCount?: number;
  specimenMode: boolean;
  revisions: ReturnType<typeof useResourceRevisions>;
  onStatusChange?: (phase: AutosavePhase, notice?: string | null) => void;
}) {
  const [deleteRevision, setDeleteRevision] = useState<number | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const state = useSettingsAutosave(
    court.id,
    court.name ?? '',
    court.name ?? '',
    async (value, expectedName, { canWrite }) => {
      if (specimenMode) {
        return { ok: true, token: value.trim(), value: value.trim() };
      }

      const data = new FormData();
      data.set('tournamentId', tournamentId);
      data.set('courtId', court.id);
      data.set('name', value);
      data.set('expectedName', expectedName);

      let started = false;
      const result = await revisions.enqueueSingleRevisionWrite(async () => {
        if (!canWrite()) return { error: '無法確認儲存結果，請重新整理。', savedAt: null };
        started = true;
        const result = await renameCourt(INITIAL_ACTION, data);
        if (!result.error && result.savedName === undefined) {
          return { error: '無法確認儲存結果，請重新整理。', savedAt: null };
        }
        return result;
      });
      if (!started) return { ok: false, canceled: true };
      if (result.error) return { ok: false, error: result.error, block: result.conflict ? 'conflict' : undefined };
      const nextName = result.savedName ?? '';
      return { ok: true, token: nextName, value: nextName };
    },
  );
  const reportAutosave = state.coordinated ? undefined : onStatusChange;

  const handleConfirmDelete = async () => {
    if (deleteRevision === null || deleteDisabled || deleteBusy) return;
    if (specimenMode) {
      setDeleteRevision(null);
      return;
    }

    setDeleteBusy(true);
    setDeleteError(null);
    onStatusChange?.('saving');

    try {
      const result = await revisions.enqueueDeletion(deleteRevision, court.id, (submittedRevision) => {
        const data = new FormData();
        data.set('tournamentId', tournamentId);
        data.set('courtId', court.id);
        data.set('revision', String(submittedRevision));
        return deleteCourt(INITIAL_ACTION, data);
      });
      if (result.error) {
        setDeleteError(result.error);
        onStatusChange?.('error');
      } else {
        setDeleteRevision(null);
        onStatusChange?.('saved', extractClearedMatchesNotice(result.notice));
      }
    } catch {
      setDeleteError('無法刪除場地，請稍後再試。');
      onStatusChange?.('error');
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <>
      <CourtRow
        className={styles.courtRow}
        courtNo={court.courtNo}
        value={state.value}
        maxLength={COURT_NAME_MAX_LENGTH}
        placeholder="未命名"
        inputId={`settings-court-${court.id}`}
        inputLabel={`場地 ${court.courtNo} 名稱`}
        invalid={state.phase === 'error'}
        deleteDisabled={deleteDisabled}
        deleteLabel={`刪除場地 ${court.courtNo}${court.name ? `「${court.name}」` : ''}`}
        onChange={(event) => {
          state.editor.edit(event.target.value);
          reportAutosave?.('draft');
        }}
        onBlur={() => {
          if (!state.editor.getSnapshot().dirty) return;
          reportAutosave?.('saving');
          void state.flush().then(() => {
            reportAutosave?.(state.editor.getSnapshot().phase);
          });
        }}
        onDelete={() => {
          setDeleteError(null);
          setDeleteRevision(revision);
        }}
        status={state.block === 'conflict' && state.error
          ? <>{settingsConflictMessage(state.error)} <SettingsReloadAction /></>
          : state.phase === 'error' ? state.error : undefined}
      />

      <ConfirmDialog
        variant="sheet" nativeCheckbox
        open={deleteRevision !== null && !deleteDisabled}
        level={1}
        title={`刪除場地 ${court.courtNo}`}
        body={`確定要刪除場地 ${court.courtNo}${court.name ? `「${court.name}」` : ''} 嗎？`}
        impacts={withLockedMatchImpact([
          ...(unstartedMatchCount > 0
            ? [`會清除 ${unstartedMatchCount.toLocaleString('zh-TW')} 場尚未開始的賽程，較高場地號碼會往前遞補`]
            : ['清除未開始的場次，較高場地號碼會往前遞補']),
          '若有比分或進行中的比賽，刪除會被阻擋',
          '無法復原',
        ], lockedMatchCount)}
        confirmType="button"
        confirmLabel="刪除場地"
        confirmIcon="trash-2"
        danger
        busy={deleteBusy}
        error={deleteError}
        onConfirm={() => void handleConfirmDelete()}
        onClose={() => {
          if (!deleteBusy) setDeleteRevision(null);
        }}
      />
    </>
  );
}

export function SettingsCourtsStep({
  tournamentId,
  revision,
  courts,
  isPublished,
  unstartedMatchCount,
  lockedMatchCount,
  specimenMode = false,
  onStatusChange,
}: {
  tournamentId: string;
  revision: number;
  courts: readonly Court[];
  isPublished: boolean;
  unstartedMatchCount: number;
  lockedMatchCount?: number;
  specimenMode?: boolean;
  onStatusChange?: (phase: AutosavePhase, notice?: string | null) => void;
}) {
  const policy = publishedSettingsPolicy('resources', isPublished);
  const revisions = useResourceRevisions(tournamentId, revision);
  const [countInput, setCountInput] = useState('1');
  const [nameInput, setNameInput] = useState('');
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const sortedCourts: Court[] = [];
  let deletedCount = 0;
  for (const court of [...courts].sort((a, b) => a.courtNo - b.courtNo)) {
    if (revisions.isDeleted(court.id, revision)) {
      deletedCount += 1;
    } else {
      sortedCourts.push(deletedCount === 0 ? court : { ...court, courtNo: court.courtNo - deletedCount });
    }
  }
  const done = isCourtsComplete(sortedCourts.length);

  const handleAddCourts = async () => {
    if (addBusy || policy.addDisabled) return;

    const validated = validateCourtBatchInput({ count: countInput, name: nameInput });
    if (!validated.ok) {
      setAddError(validated.error);
      onStatusChange?.('error');
      return;
    }

    if (specimenMode) {
      setAddError(null);
      onStatusChange?.('saved');
      return;
    }

    setAddBusy(true);
    setAddError(null);
    onStatusChange?.('saving');

    const data = new FormData();
    data.set('tournamentId', tournamentId);
    data.set('count', String(validated.value.count));
    data.set('name', nameInput);

    try {
      const result = await revisions.enqueueSingleRevisionWrite(() => addCourts(INITIAL_ACTION, data));
      if (result.error) {
        setAddError(result.error);
        onStatusChange?.('error');
      } else {
        setCountInput('1');
        setNameInput('');
        onStatusChange?.('saved');
      }
    } catch {
      setAddError('無法新增場地，請稍後再試。');
      onStatusChange?.('error');
    } finally {
      setAddBusy(false);
    }
  };

  return (
    <div className={styles.content}>
      <div className={styles.pageHeader}>
        <h2>場地</h2>
        <span className={styles.headerCount}>
          {sortedCourts.length} 面
        </span>
        <span className={styles.spacer} />
        <Badge tone={done ? 'success' : 'neutral'} variant="soft" size="md">
          {done && <Icon name="check" size={14} />}
          <span>{done ? '完成' : '未完成'}</span>
        </Badge>
      </div>

      <Card className={styles.card} padding="0">
        <form
          className={`${styles.cardBody} ${styles.formGrid}`}
          onSubmit={(event) => {
            event.preventDefault();
            void handleAddCourts();
          }}
        >
          <div className={styles.addCourtsBar}>
            <label htmlFor="settings-court-batch-count" className={styles.addCourtsLabel}>新增</label>
            <div className={styles.batchCountField}>
              <Input
                id="settings-court-batch-count"
                type="number"
                inputMode="numeric"
                min={LIMITS.courts.min}
                max={LIMITS.courts.max}
                step={1}
                value={countInput}
                disabled={policy.addDisabled}
                aria-label="新增場地數量"
                onChange={(event) => setCountInput(event.target.value)}
              />
            </div>
            <label htmlFor="settings-court-batch-name" className={styles.addCourtsLabel}>面，名稱</label>
            <div className={styles.batchNameField}>
              <Input
                id="settings-court-batch-name"
                value={nameInput}
                maxLength={COURT_NAME_MAX_LENGTH}
                placeholder={DEFAULT_COURT_NAME_PREFIX}
                disabled={policy.addDisabled}
                aria-label="新增場地名稱字首"
                onChange={(event) => setNameInput(event.target.value)}
              />
            </div>
            <span className={styles.addCourtsHint}>＋編號</span>
            <span className={styles.spacer} />
            <Button type="submit" variant="secondary" iconLeft="plus" loading={addBusy} disabled={policy.addDisabled}>
              {addBusy ? '新增中' : '新增場地'}
            </Button>
          </div>

          {addError && <Callout tone="danger" role="alert" title="無法新增場地" body={addError} />}
        </form>
      </Card>

      {sortedCourts.length === 0 ? (
        <EmptyState icon="map-pin" title="尚無場地" body="至少需要 1 個場地才能產生賽程。" />
      ) : (
        <div className={styles.courtsGrid}>
          {sortedCourts.map((court) => (
            <CourtRowItem
              key={court.id}
              tournamentId={tournamentId}
              revision={revision}
              court={court}
              deleteDisabled={policy.deleteDisabled}
              unstartedMatchCount={unstartedMatchCount}
              lockedMatchCount={lockedMatchCount}
              specimenMode={specimenMode}
              revisions={revisions}
              onStatusChange={onStatusChange}
            />
          ))}
        </div>
      )}
    </div>
  );
}
