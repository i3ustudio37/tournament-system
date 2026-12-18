'use client';

/**
 * Excel import: choose a file, see exactly what it will do, then confirm.
 *
 * The client holds the `File` and nothing else. It does not parse, it does not
 * validate, and it never sends a list of rows — both actions upload the same
 * file and the server re-reads it from scratch, so what gets written is what
 * this server parsed rather than a payload the browser could have edited
 * between the preview and the confirmation.
 *
 * The size and extension checks below are duplicated from `checkUploadFile`,
 * which runs again on the server. That is deliberate: the copy here exists only
 * so a director dropping a 40 MB file is told immediately instead of after the
 * upload, and it is not the boundary. If the two ever disagree, the server wins.
 */

import { startTransition, useActionState, useCallback, useEffect, useRef, useState } from 'react';
import { Checkbox, Button, Card, Field, Icon, Select } from '@/ds';

import { MAX_UPLOAD_BYTES, type ImportMode } from '@/lib/teams/types';
import { checkUploadFile } from '@/lib/teams/upload';
import { publishedSettingsPolicy } from '@/lib/published-settings';

import { Callout } from '@/components/Callout';

import { FormError } from '../../../FormError';
import { confirmImport, previewImport } from './actions';
import type { ImportPreviewState, TeamWriteState } from './actions';
import { PreviewTable } from './PreviewTable';
import dialogStyles from './ExcelImportDialog.module.css';
import styles from './teams.module.css';

const INITIAL_PREVIEW: ImportPreviewState = {
  error: null,
  preview: null,
  blocked: null,
  at: null,
};

const INITIAL_WRITE: TeamWriteState = { error: null, savedAt: null, imported: 0 };

const MODE_OPTIONS = [
  { value: 'append', label: '追加' },
  { value: 'overwrite', label: '覆寫' },
];

export type ImportDialogControls = {
  canImport: boolean;
  count: number;
  mode: ImportMode;
  writing: boolean;
  /** The failed import's message, shown by the dialog above its footer. */
  error: string | null;
  confirm: () => void;
};

export function ImportPanel({
  tournamentId,
  divisionId,
  divisionsWithStages,
  isPublished = false,
  inDialog = false,
  onPendingChange,
  onDialogStateChange,
  previewActionFn = previewImport,
  confirmActionFn = confirmImport,
}: {
  tournamentId: string;
  /** Current nested view. The server validates it for preview and confirm. */
  divisionId: string;
  /**
   * 已經建立賽制階段、因此無法被覆寫的組別名稱。
   *
   * 傳名字而不是一個 `hasStages` 布林，因為覆寫現在是**逐組**判斷的：整場賽事有沒
   * 有階段已經不能決定任何事，能決定的是「你打算覆寫的那幾組裡有沒有」。這幾個名
   * 字讓說明文字在檔案上傳之前就能講對——真正的攔阻仍然由伺服器的
   * `importBlockReason` 做，這裡只是先講。
  */
  divisionsWithStages: readonly string[];
  isPublished?: boolean;
  /** Dialog presentation keeps the page's existing presentation as the default. */
  inDialog?: boolean;
  /** Reports action pending state so the owning dialog can prevent closing. */
  onPendingChange?: (pending: boolean) => void;
  /** Supplies the dialog footer with the current safe confirmation action. */
  onDialogStateChange?: (controls: ImportDialogControls) => void;
  previewActionFn?: typeof previewImport;
  confirmActionFn?: typeof confirmImport;
}) {
  const policy = publishedSettingsPolicy('teams', isPublished);
  const importDisabled = policy.importDisabled;
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<ImportMode>('append');
  const [createMissingDivisions, setCreateMissingDivisions] = useState(false);
  const [rejected, setRejected] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  /** When the director last dismissed a preview. See `showPreview` below. */
  const [clearedAt, setClearedAt] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const operationRef = useRef(false);

  const [preview, previewAction, previewing] = useActionState(previewActionFn, INITIAL_PREVIEW);
  const [write, confirmAction, writing] = useActionState(confirmActionFn, INITIAL_WRITE);
  const busy = previewing || writing;

  useEffect(() => {
    if (!busy) operationRef.current = false;
    onPendingChange?.(busy);
  }, [busy, onPendingChange]);

  /**
   * A successful import is "current" only while it is newer than the preview on
   * screen. Choosing another file runs a fresh preview, whose timestamp then
   * overtakes it, and the panel goes back to showing what that new file will
   * do. `useActionState` has no reset, and this is cheaper than remounting.
   */
  const imported = write.savedAt !== null && write.savedAt > (preview.at ?? 0);

  /**
   * Dismissing a preview is the same kind of comparison: `useActionState` has
   * no reset, so "cleared" is a timestamp that only outranks the preview until
   * the next one arrives with a later one.
   */
  const showPreview = preview.preview !== null && (preview.at ?? 0) > clearedAt;

  /** 兩個 action 送的欄位完全相同，因為伺服器兩次都從頭重做一遍。 */
  const payloadFor = useCallback((next: File, nextMode: ImportMode, nextCreateMissing: boolean) => {
    const payload = new FormData();
    payload.set('tournamentId', tournamentId);
    payload.set('divisionId', divisionId);
    payload.set('mode', nextMode);
    payload.set('createMissingDivisions', nextCreateMissing ? 'on' : 'off');
    payload.set('file', next);

    return payload;
  }, [divisionId, tournamentId]);

  function submitPreview(next: File, nextMode: ImportMode, nextCreateMissing: boolean) {
    if (importDisabled || busy || operationRef.current) return;
    operationRef.current = true;
    startTransition(() => previewAction(payloadFor(next, nextMode, nextCreateMissing)));
  }

  function accept(candidate: File | null | undefined) {
    if (importDisabled || busy || operationRef.current) return;
    setRejected(null);

    const checked = checkUploadFile(candidate);

    if (!checked.ok) {
      setFile(null);
      setRejected(checked.error);
      return;
    }

    setFile(checked.file);
    submitPreview(checked.file, mode, createMissingDivisions);
  }

  function changeMode(next: string) {
    if (importDisabled || busy || operationRef.current) return;
    const nextMode: ImportMode = next === 'overwrite' ? 'overwrite' : 'append';
    setMode(nextMode);

    // The preview depends on the mode — an append is validated against the
    // names already in the tournament and an overwrite is not — so a stale
    // preview from the other mode would be a lie. Re-run it.
    if (file) submitPreview(file, nextMode, createMissingDivisions);
  }

  /** 同樣的道理：勾選會把「沒有這個組別」從錯誤變成待建立，預覽必須重跑。 */
  function changeCreateMissing(next: boolean) {
    if (importDisabled || busy || operationRef.current) return;
    setCreateMissingDivisions(next);

    if (file) submitPreview(file, mode, next);
  }

  const errorCount =
    preview.preview?.issues.filter((issue) => issue.severity === 'error').length ?? 0;
  const warningCount =
    preview.preview?.issues.filter((issue) => issue.severity === 'warning').length ?? 0;
  const canImport =
    !importDisabled &&
    !busy &&
    file !== null &&
    showPreview &&
    preview.preview !== null &&
    preview.preview.importable &&
    preview.preview.rows.length > 0 &&
    preview.blocked === null &&
    !imported;

  const confirm = useCallback(() => {
    if (importDisabled || !file || !canImport || busy || operationRef.current) return;
    operationRef.current = true;
    startTransition(() => confirmAction(payloadFor(file, mode, createMissingDivisions)));
  }, [canImport, confirmAction, createMissingDivisions, file, importDisabled, mode, busy, payloadFor]);

  const importCount = preview.preview?.rows.length ?? 0;
  /** A write failure belongs to the preview it was confirmed from. */
  const writeError = showPreview && !previewing && !imported ? write.error : null;

  useEffect(() => {
    onDialogStateChange?.({
      canImport,
      count: importCount,
      mode,
      writing,
      error: writeError,
      confirm,
    });
  }, [canImport, confirm, importCount, mode, onDialogStateChange, writing, writeError]);

  return (
    <Card
      padding={inDialog ? '0' : 'var(--space-6)'}
      className={styles.importPanel}
      style={inDialog ? { background: 'transparent', border: 0, borderRadius: 0, overflow: 'visible' } : undefined}
    >
      <div
        className={inDialog ? dialogStyles.importContent : undefined}
        style={!inDialog ? { display: 'grid', gap: 'var(--space-5)' } : undefined}
      >
        <div>
          {!inDialog && <h2 style={{ font: 'var(--text-h3)' }}>從 Excel 匯入</h2>}
          <p
            className={inDialog ? dialogStyles.intro : undefined}
            style={{
              color: 'var(--text-muted)',
              marginTop: inDialog ? 0 : 'var(--space-2)',
              font: 'var(--fw-regular) var(--fs-sm)/var(--lh-normal) var(--font-sans)',
            }}
          >
            先下載範本填寫，上傳後會顯示預覽；確認之前不會寫入任何資料。Excel
            匯入以整場賽事為範圍，檔案內容可能新增或修改目前畫面以外的多個組別。
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
          {/*
            A plain link, not a fetch: the file is a static download and the
            route is deliberately public, so this works with no JavaScript.
          */}
          <a href="/api/teams/template" download className={styles.actionLink}>
            <Icon name="download" size={18} />
            下載 Excel 範本
          </a>
        </div>

        <div style={{ display: 'grid', gap: 'var(--space-3)' }}>
          {/* Keep the page's existing Select; the dialog uses its own gray buttons. */}
          {inDialog ? (
            <div className={dialogStyles.modeGroup} role="group" aria-label="匯入方式">
              {MODE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={dialogStyles.modeButton}
                  aria-pressed={mode === option.value}
                  disabled={busy || importDisabled}
                  onClick={() => changeMode(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ) : (
            <Field className={styles.neutralControl} label="匯入方式" htmlFor="import-mode">
              <Select
                size="lg"
                id="import-mode"
                options={MODE_OPTIONS}
                value={mode}
                disabled={busy || importDisabled}
                onChange={(event) => changeMode(event.target.value)}
              />
            </Field>
          )}
          <p
            style={{
              font: 'var(--fw-regular) var(--fs-sm)/var(--lh-normal) var(--font-sans)',
              color: 'var(--text-muted)',
            }}
          >
            {/*
              覆寫的範圍要在按下之前就講清楚，而且要講的是「不會動到什麼」。這是
              整個匯入裡唯一會刪資料的動作，而預覽在結構上只顯示檔案裡有的列——檔
              案沒提到的組別安不安全，只有這句話能回答。
            */}
            {mode === 'append'
              ? '追加：保留現有隊伍與編號，新的隊伍接在後面。'
              : '覆寫：只重建檔案中出現過的組別——那些組別的隊伍會先全部刪除，再以檔案內容重新新增，編號從 1 開始。檔案沒有提到的組別完全不受影響。'}
          </p>

          {mode === 'overwrite' && divisionsWithStages.length > 0 && (
            <Callout tone="warning" title="已有階段的組別無法覆寫"
              body={`「${divisionsWithStages.join('」「')}」已新增賽制階段，若檔案中包含這些組別將無法覆寫。其他組別不受影響。`} />
          )}

          {/*
            新組別是一個決定，不是一個修正，所以它是一個要伸手勾的框而不是自動發
            生的事。沒勾的時候，認不出來的組別在預覽裡是帶著列號的錯誤——那才是拼
            錯字時想看到的東西。
          */}
          <label className={`${styles.neutralCheckbox} ${busy || importDisabled ? dialogStyles.disabledOption : ''}`}>
            <Checkbox native tone="ink"
            checked={createMissingDivisions}
            disabled={busy || importDisabled}
            onChange={(event) => changeCreateMissing(event.target.checked)}
          />
            自動建立缺少的組別
          </label>
        </div>

        {/*
          The drop zone is a label with the real file input stretched invisibly
          across it. Two things fall out of that and both matter: the control a
          keyboard user tabs to is the genuine `<input type="file">`, and a
          dropped file is handled by the browser's own file-input behaviour,
          which fires `change` exactly as the picker does. The handlers below
          only drive the highlight.
        */}
        <label
          className={`${styles.dropzone} ${dragging ? styles.dropzoneDragging : ''} ${busy || importDisabled ? dialogStyles.disabledDropzone : ''}`}
          onDragOver={(event) => {
            event.preventDefault();
            if (importDisabled) return;
            setDragging(true);
          }}
          onDragLeave={() => { if (!importDisabled) setDragging(false); }}
          onDrop={(event) => { if (importDisabled) event.preventDefault(); else setDragging(false); }}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".xlsx"
            aria-label="選擇要匯入的 .xlsx 隊伍名單檔案"
            disabled={busy || importDisabled}
            onChange={(event) => accept(event.target.files?.[0])}
            className={styles.fileInput}
          />
          <Icon name="file-spreadsheet" size={28} />
          <span style={{ font: 'var(--fw-semibold) var(--fs-md)/var(--lh-normal) var(--font-sans)' }}>
            {file ? file.name : '把 .xlsx 檔案拖放到這裡，或點擊選擇檔案'}
          </span>
          <span
            style={{
              font: 'var(--fw-regular) var(--fs-xs)/var(--lh-normal) var(--font-sans)',
              color: 'var(--text-subtle)',
            }}
          >
            只接受 .xlsx，單檔不超過 {MAX_UPLOAD_BYTES / 1024 / 1024} MB
          </span>
        </label>

        <FormError message={rejected} />
        <FormError message={preview.error} />

        <div role="status" aria-live="polite">
          {previewing && (
            <p style={{ color: 'var(--text-muted)' }}>正在讀取檔案並檢查內容…</p>
          )}

          {imported && (
            <Callout tone="success" title="匯入完成" body={`已匯入 ${write.imported} 隊。名單已更新。`} />
          )}
        </div>

        {showPreview && preview.preview && !previewing && !imported && (
          <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
            <div className={dialogStyles.stats} role="status" aria-live="polite">
              <div className={dialogStyles.stat}>
                <span>有效隊伍</span>
                <strong>{preview.preview.rows.length}</strong>
              </div>
              <div className={`${dialogStyles.stat} ${errorCount > 0 ? dialogStyles.statError : ''}`}>
                <span>錯誤</span>
                <strong>{errorCount}</strong>
              </div>
              <div className={dialogStyles.stat}>
                <span>提醒</span>
                <strong>{warningCount}</strong>
              </div>
            </div>

            <p className={dialogStyles.previewStatus} role="status">
              {preview.preview.importable && preview.blocked === null
                ? `目前可匯入 ${preview.preview.rows.length} 隊。`
                : preview.blocked !== null
                  ? `已驗證 ${preview.preview.rows.length} 隊，但整份匯入目前無法執行。`
                  : `已驗證 ${preview.preview.rows.length} 隊，請先修正錯誤。`}
            </p>

            {/*
              新組別逐一列出來，而不是只給一個數字。主辦方要判斷的是「這是我要開
              的新組別，還是我把『男子雙人』打成『男子雙入』了」，而那個判斷只有
              看到名字本身才做得出來。
            */}
            {preview.preview.newDivisions.length > 0 && (
              <p
                style={{
                  font: 'var(--fw-regular) var(--fs-sm)/var(--lh-normal) var(--font-sans)',
                  color: 'var(--text-muted)',
                }}
              >
                檔案中有 {preview.preview.newDivisions.length} 個這場賽事目前沒有的組別：「
                {preview.preview.newDivisions.join('」「')}」。
                {createMissingDivisions
                  ? '確認匯入時會一併新增。'
                  : '請確認拼字，或勾選上方的「自動建立缺少的組別」。'}
              </p>
            )}

            {errorCount > 0 && (
              <FormError message="檔案中有錯誤，必須先在 Excel 裡修正並重新上傳，才能匯入。有錯誤的列以下方標示為準，這些列不會被匯入。" />
            )}

            {warningCount > 0 && errorCount === 0 && (
              <p
                style={{
                  font: 'var(--fw-medium) var(--fs-sm)/var(--lh-normal) var(--font-sans)',
                  color: 'var(--warning)',
                }}
              >
                下列提醒不會阻擋匯入，但標示的欄位會依說明調整後才寫入。確認可以接受再匯入。
              </p>
            )}

            {preview.blocked !== null && <Callout tone="danger" title="無法匯入" body={preview.blocked} />}

            <PreviewTable preview={preview.preview} />

            {!inDialog && <FormError message={write.error} />}

            <div className={styles.neutralButtons} style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
              {!inDialog && (
                <Button
                  size="lg"
                  type="button"
                  variant="secondary"
                  iconLeft="upload"
                  loading={writing}
                  disabled={importDisabled || !canImport}
                  onClick={confirm}
                >
                  {mode === 'append'
                    ? `確認匯入 ${preview.preview.rows.length} 隊`
                    : `確認覆寫為這 ${preview.preview.rows.length} 隊`}
                </Button>
              )}

              <Button
                size="lg"
                type="button"
                variant="ghost"
                disabled={busy || importDisabled}
                onClick={() => {
                  if (importDisabled || busy || operationRef.current) return;
                  setFile(null);
                  setRejected(null);
                  setClearedAt(Date.now());
                  // The input keeps the last chosen file otherwise, and picking
                  // the same file again would fire no `change` event at all.
                  if (inputRef.current) inputRef.current.value = '';
                }}
              >
                {inDialog ? '清除預覽' : '取消'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
