'use client';

import { useRef, useState, type ReactNode } from 'react';

import { HintDisclosure } from '@/components/HintDisclosure';
import { ProductDialog } from '@/components/ProductDialog';
import { Callout, Button } from '@/ds';
import { MAX_PASTE_CHARS, type PasteTeamsPreview } from '@/lib/teams/paste';
import { publishedSettingsPolicy } from '@/lib/published-settings';

import {
  confirmPasteTeams,
  previewPasteTeams,
  type PastePreviewState,
  type PasteWriteState,
} from './actions';
import { PastePreview } from './PastePreview';
import styles from './PasteTeamsPanel.module.css';

const PLACEHOLDER = [
  '單位,隊伍名稱,領隊,管理,教練,隊員1,隊員2,隊員3,隊員4,種子序',
  '雲羽滾球促進協會,星谷 A,風虹君,風海君,海藍君,風松君,海葉君,風竹君,,1',
  '雲羽滾球促進協會,星谷 B,,,,海冬君,海虹君',
  '"星灣市,雲虹區滾球會",中正一隊,,,,風羽君,風冬君',
].join('\n');

const EMPTY_PREVIEW_STATE: PastePreviewState = {
  error: null,
  preview: null,
  blocked: null,
  at: null,
};

const EMPTY_WRITE_STATE: PasteWriteState = {
  error: null,
  savedAt: null,
  imported: 0,
  preview: null,
  blocked: null,
};

export function PasteTeamsPanel({
  tournamentId,
  divisionId,
  divisionName,
  teamCount,
  isPublished = false,
  triggerSize = 'sm',
  renderTrigger,
  previewActionFn = previewPasteTeams,
  confirmActionFn = confirmPasteTeams,
}: {
  tournamentId: string;
  divisionId: string;
  divisionName: string;
  teamCount: number;
  isPublished?: boolean;
  triggerSize?: 'sm' | 'md';
  renderTrigger?: (open: () => void, disabled: boolean) => ReactNode;
  previewActionFn?: typeof previewPasteTeams;
  confirmActionFn?: typeof confirmPasteTeams;
}) {
  const policy = publishedSettingsPolicy('teams', isPublished);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [previewState, setPreviewState] = useState<PastePreviewState | null>(null);
  const [previewFor, setPreviewFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState<'preview' | 'confirm' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const pendingRef = useRef(false);

  function payloadFor(value: string): FormData {
    const payload = new FormData();
    payload.set('tournamentId', tournamentId);
    payload.set('divisionId', divisionId);
    payload.set('text', value);
    return payload;
  }

  function updateText(value: string) {
    setText(value);
    setPreviewState(null);
    setPreviewFor(null);
    setActionError(null);
    setSuccess(null);
  }

  async function checkPaste() {
    if (policy.importDisabled || pendingRef.current) return;

    pendingRef.current = true;
    setBusy(true);
    setBusyAction('preview');
    setActionError(null);
    setSuccess(null);

    try {
      const result = await previewActionFn(EMPTY_PREVIEW_STATE, payloadFor(text));
      setPreviewState(result);
      setPreviewFor(text);
    } catch {
      setPreviewState(null);
      setPreviewFor(null);
      setActionError('無法檢查貼上名單，請稍後再試。');
    } finally {
      pendingRef.current = false;
      setBusy(false);
      setBusyAction(null);
    }
  }

  async function confirmPaste() {
    if (policy.importDisabled || pendingRef.current || !canConfirm) return;

    pendingRef.current = true;
    setBusy(true);
    setBusyAction('confirm');
    setActionError(null);
    setSuccess(null);

    try {
      const result = await confirmActionFn(EMPTY_WRITE_STATE, payloadFor(text));

      if (result.error !== null) {
        setActionError(result.error);
        if (result.preview !== null) {
          setPreviewState({
            error: null,
            preview: result.preview,
            blocked: result.blocked,
            at: Date.now(),
          });
          setPreviewFor(text);
        } else {
          setPreviewState(null);
          setPreviewFor(null);
        }
        return;
      }

      setText('');
      setPreviewState(null);
      setPreviewFor(null);
      setActionError(null);
      setSuccess(`已追加 ${result.imported} 隊，名單已更新。`);
    } catch {
      setActionError('無法新增，貼上內容仍保留；請重新檢查後再試。');
    } finally {
      pendingRef.current = false;
      setBusy(false);
      setBusyAction(null);
    }
  }

  const preview: PasteTeamsPreview | null = previewState?.preview ?? null;
  const canConfirm =
    !policy.importDisabled &&
    !busy &&
    previewFor === text &&
    preview !== null &&
    preview.importable &&
    preview.validRows.length > 0 &&
    previewState?.blocked === null;
  function closeDialog() {
    if (!pendingRef.current) setOpen(false);
  }

  return (
    <>
      {renderTrigger ? (
        renderTrigger(() => setOpen(true), policy.importDisabled)
      ) : (
        <Button type="button" variant="secondary" size={triggerSize} iconLeft="clipboard" disabled={policy.importDisabled} onClick={() => setOpen(true)}>
          貼上名單
        </Button>
      )}

      <ProductDialog
        compactControls
        open={open}
        pending={busy}
        onClose={busy ? undefined : closeDialog}
        surfaceInset="well"
        title={(
          <span className={styles.dialogTitle}>
            <span>貼上名單 · {divisionName}</span>
            <small>追加到「{divisionName}」，不會覆寫現有 {teamCount} 隊</small>
          </span>
        )}
        width={1040}
        footer={
          <>
            <Button type="button" variant="secondary" disabled={busy} onClick={closeDialog}>
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={policy.importDisabled || !canConfirm}
              loading={busyAction === 'confirm'}
              onClick={confirmPaste}
            >
              匯入 {preview?.validRows.length ?? 0} 隊
            </Button>
          </>
        }
      >
        <div className={styles.dialogRegion}>
          <label className={styles.textLabel} htmlFor="paste-teams-text">
            一行一隊，欄位用半形逗號 , 或 TAB 分隔（可直接從 Excel 複製）
          </label>
          <p className={styles.order}>
            順序：單位, 隊伍名稱, 領隊, 管理, 教練, 隊員1, 隊員2, 隊員3, 隊員4, 種子序 — 後面的欄位可以省略
          </p>
          <div className={styles.instructions}>
            第 1 行可為標題列；空白行會略過。
            <HintDisclosure label="貼上格式的細節">
              第 1 行是標題列時，依標題對應欄位。名稱含半形逗號時，請用雙引號把那一格包住。
            </HintDisclosure>
          </div>
          <textarea
            id="paste-teams-text"
            rows={6}
            maxLength={MAX_PASTE_CHARS}
            value={text}
            onChange={(event) => updateText(event.target.value)}
            onKeyDown={(event) => {
              // Tab types the column separator; Shift+Tab still leaves the field.
              if (event.key !== 'Tab' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
              event.preventDefault();
              event.stopPropagation();
              const field = event.currentTarget;
              const { selectionStart, selectionEnd, value } = field;
              if (value.length - (selectionEnd - selectionStart) >= MAX_PASTE_CHARS) return;
              updateText(`${value.slice(0, selectionStart)}\t${value.slice(selectionEnd)}`);
              requestAnimationFrame(() => field.setSelectionRange(selectionStart + 1, selectionStart + 1));
            }}
            placeholder={PLACEHOLDER}
            aria-describedby="paste-teams-hint"
            disabled={busy || policy.importDisabled}
            spellCheck={false}
          />
          <div id="paste-teams-hint" className={styles.hint}>
            隊伍名稱最多 80 字；貼上內容最多 {MAX_PASTE_CHARS.toLocaleString('zh-TW')} 字。
            <HintDisclosure label="Tab 與 Shift＋Tab 的用法">
              在框內按 Tab 會輸入分隔；按 Shift＋Tab 離開欄位。
            </HintDisclosure>
          </div>

          <div className={styles.checkRow}>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              disabled={policy.importDisabled || busy || text.length === 0}
              loading={busyAction === 'preview'}
              onClick={checkPaste}
            >
              檢查貼上名單
            </Button>
            {previewState?.at !== null && previewState?.at !== undefined && !busy && (
              <span className={styles.checkedAt}>已依目前名單重新檢查</span>
            )}
          </div>

          {actionError && <Callout tone="danger" title="追加未完成" body={actionError} />}
          {previewState?.error && !actionError && (
            <Callout tone="danger" title="名單檢查未通過" body={previewState.error} />
          )}
          {success && <Callout tone="success" title="追加完成" body={success} />}

          {preview && (
            <>
              <PastePreview preview={preview} divisionName={divisionName} />
              {previewState?.blocked && !actionError && (
                <Callout tone="danger" title="無法追加" body={previewState.blocked} />
              )}
            </>
          )}
        </div>
      </ProductDialog>
    </>
  );
}
