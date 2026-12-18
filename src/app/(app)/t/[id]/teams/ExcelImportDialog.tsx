'use client';

import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/ds';
import { ProductDialog } from '@/components/ProductDialog';
import { publishedSettingsPolicy } from '@/lib/published-settings';
import type { confirmImport, previewImport } from './actions';
import { ImportPanel } from './ImportPanel';
import type { ImportDialogControls } from './ImportPanel';

type DialogControls = Pick<ImportDialogControls, 'canImport' | 'count' | 'mode' | 'writing' | 'error'>;

const INITIAL_CONTROLS: DialogControls = {
  canImport: false,
  count: 0,
  mode: 'append',
  writing: false,
  error: null,
};

export function ExcelImportDialog({
  tournamentId,
  divisionId,
  divisionsWithStages,
  isPublished = false,
  triggerSize = 'sm',
  renderTrigger,
  previewActionFn,
  confirmActionFn,
}: {
  tournamentId: string;
  divisionId: string;
  divisionsWithStages: readonly string[];
  isPublished?: boolean;
  triggerSize?: 'sm' | 'md';
  renderTrigger?: (open: () => void, disabled: boolean) => ReactNode;
  previewActionFn?: typeof previewImport;
  confirmActionFn?: typeof confirmImport;
}) {
  const policy = publishedSettingsPolicy('teams', isPublished);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [controls, setControls] = useState(INITIAL_CONTROLS);
  const pendingRef = useRef(false);
  const confirmRef = useRef<() => void>(() => undefined);

  const reportPending = useCallback((nextPending: boolean) => {
    pendingRef.current = nextPending;
    setPending(nextPending);
  }, []);

  const reportControls = useCallback((next: ImportDialogControls) => {
    confirmRef.current = next.confirm;
    setControls((current) => {
      if (
        current.canImport === next.canImport &&
        current.count === next.count &&
        current.mode === next.mode &&
        current.writing === next.writing &&
        current.error === next.error
      ) {
        return current;
      }

      return {
        canImport: next.canImport,
        count: next.count,
        mode: next.mode,
        writing: next.writing,
        error: next.error,
      };
    });
  }, []);

  const closeDialog = useCallback(() => {
    if (!pendingRef.current) setOpen(false);
  }, []);

  const confirmLabel =
    controls.mode === 'append'
      ? '確認匯入 ' + controls.count + ' 隊'
      : '確認覆寫為這 ' + controls.count + ' 隊';

  return (
    <>
      {renderTrigger ? (
        renderTrigger(() => setOpen(true), policy.importDisabled)
      ) : (
        <Button
          type="button"
          variant="secondary"
          size={triggerSize}
          iconLeft="file-spreadsheet"
          disabled={policy.importDisabled}
          onClick={() => setOpen(true)}
        >
          Excel 匯入
        </Button>
      )}

      <ProductDialog
        compactControls
        open={open}
        pending={pending}
        onClose={pending ? undefined : closeDialog}
        title="Excel 匯入預覽"
        width={720}
        surfaceInset="well"
        error={controls.error}
        footer={
          <>
            <Button type="button" variant="secondary" disabled={pending} onClick={closeDialog}>
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={policy.importDisabled || pending || !controls.canImport}
              loading={controls.writing}
              onClick={() => { if (!policy.importDisabled) confirmRef.current(); }}
            >
              {controls.writing ? '正在匯入…' : confirmLabel}
            </Button>
          </>
        }
      >
        <ImportPanel
          tournamentId={tournamentId}
          divisionId={divisionId}
          divisionsWithStages={divisionsWithStages}
          isPublished={isPublished}
          inDialog
          onPendingChange={reportPending}
          onDialogStateChange={reportControls}
          previewActionFn={previewActionFn}
          confirmActionFn={confirmActionFn}
        />
      </ProductDialog>
    </>
  );
}
