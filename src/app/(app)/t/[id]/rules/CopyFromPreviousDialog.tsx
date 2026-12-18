'use client';

/**
 * 「從上一場複製」對話框（#14 計畫 §4.3）。
 *
 * 第一步選同一擁有者的另一場賽事（清單由 server 以 `owner_id` 篩選）；第二步勾選要複製的
 * 項目（來源沒有填的項目停用）。確認後只把勾選的項目放進編輯頁草稿，不直接寫入。
 * 公開狀態不是項目，永遠不複製。
 */

import { useEffect, useState, useTransition } from 'react';

import { Checkbox, Radio, Button } from '@/ds';
import { ProductDialog } from '@/components/ProductDialog';
import {
  COPY_ITEM_KEYS,
  COPY_ITEM_LABELS,
  DEFAULT_COPY_ITEMS,
  type CopyItem,
  type CopyPayload,
} from '@/lib/rules/copy';
import { formatEventDate } from '@/lib/tournaments/format';

import { listCopySources, loadCopySource, type CopySourceOption } from './actions';
import styles from './RulesEditor.module.css';

export interface CopyFromPreviousDialogProps {
  open: boolean;
  tournamentId: string;
  autosave?: boolean;
  specimenSources?: readonly CopySourceOption[];
  onClose: () => void;
  onApply: (payload: CopyPayload, items: CopyItem[], sourceName: string) => void;
}

type Sources = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; sources: readonly CopySourceOption[] };

export function CopyFromPreviousDialog(props: CopyFromPreviousDialogProps) {
  // Mount fresh each time it opens: no stale step, source or checks.
  return props.open ? <CopyDialogContent {...props} /> : null;
}

function CopyDialogContent({ tournamentId, autosave = false, specimenSources, onClose, onApply }: CopyFromPreviousDialogProps) {
  const [sources, setSources] = useState<Sources>(specimenSources ? { kind: 'ready', sources: specimenSources } : { kind: 'loading' });
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [step, setStep] = useState<1 | 2>(1);
  const [checked, setChecked] = useState<CopyItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, startLoad] = useTransition();

  useEffect(() => {
    if (specimenSources !== undefined) return;
    let active = true;

    listCopySources(tournamentId).then(
      (result) => {
        if (!active) return;
        setSources(result.ok ? { kind: 'ready', sources: result.sources } : { kind: 'error', message: result.error });
      },
      () => {
        if (active) setSources({ kind: 'error', message: '無法載入其他賽事，請稍後再試。' });
      },
    );

    return () => {
      active = false;
    };
  }, [tournamentId, specimenSources]);

  const list = sources.kind === 'ready' ? sources.sources : [];
  const source = list.find((entry) => entry.id === sourceId) ?? null;

  const choose = (id: string) => {
    setSourceId(id);
    setError(null);
  };

  const next = () => {
    if (source === null) return;
    setChecked(DEFAULT_COPY_ITEMS.filter((item) => source.availability[item].available));
    setStep(2);
  };

  const toggle = (item: CopyItem, on: boolean) => {
    setChecked((current) => (on ? COPY_ITEM_KEYS.filter((key) => key === item || current.includes(key)) : current.filter((key) => key !== item)));
  };

  const apply = () => {
    if (specimenSources !== undefined || source === null || checked.length === 0 || pending) return;
    const items = [...checked];
    startLoad(async () => {
      try {
        const result = await loadCopySource(tournamentId, source.id, items);
        if (result.ok) {
          onApply(result.payload, items, source.name);
        } else {
          setError(result.error);
        }
      } catch {
        setError('無法讀取來源賽事的規程，請稍後再試。');
      }
    });
  };

  const footer = step === 1
    ? <>
      <Button type="button" variant="secondary" onClick={onClose}>取消</Button>
      <Button type="button" variant="primary" disabled={source === null || !source.hasRules} onClick={next}>下一步</Button>
    </>
    : <>
      <Button type="button" variant="secondary" disabled={pending} onClick={() => { setStep(1); setError(null); }}>上一步</Button>
      <Button type="button" variant="primary" iconLeft="copy" loading={pending} disabled={pending || checked.length === 0} onClick={apply}>
        {pending ? '讀取中…' : autosave ? '複製並套用' : '複製到草稿'}
      </Button>
    </>;

  return (
    <ProductDialog open pending={pending} onClose={onClose} width={560} placement="sheet" surfaceInset="well" error={error}
      compactControls
      title="從上一場複製" eyebrow={step === 1 ? '第 1 步 · 選擇來源賽事' : `第 2 步 · 勾選項目 · 來源：${source?.name ?? ''}`}
      footer={footer}>
      {step === 1 ? (
        sources.kind === 'loading' ? <p className={styles.dialogNote} role="status">載入中…</p>
          : sources.kind === 'error' ? <p className={styles.dialogError} role="alert">{sources.message}</p>
            : list.length === 0 ? <p className={styles.dialogNote}>尚無其他賽事可以複製。</p>
              : <fieldset className={styles.choiceList}>
                <legend className={styles.dialogNote}>只列出自己的其他賽事，依建立時間由新到舊。</legend>
                {list.map((entry) => (
                  <label key={entry.id} className={styles.choice} data-disabled={!entry.hasRules}>
                    <Radio native tone="ink" name="copy-source" value={entry.id} checked={sourceId === entry.id}
                      disabled={!entry.hasRules} onChange={() => choose(entry.id)} />
                    <span className={styles.choiceText}>
                      <span className={styles.choiceTitle}>{entry.name}</span>
                      <span className={styles.choiceMeta}>
                        {entry.eventDate === null ? '尚未設定日期' : formatEventDate(entry.eventDate)}
                        {' · '}
                        {entry.hasRules ? '有規程' : '沒有規程'}
                      </span>
                    </span>
                  </label>
                ))}
              </fieldset>
      ) : source !== null ? (
        <div className={styles.dialogStack}>
          <fieldset className={styles.choiceList}>
            <legend className={styles.dialogNote}>
              {autosave
                ? '勾選的項目會覆蓋目前內容；沒勾的維持不變。複製後會自動儲存。'
                : '勾選的項目會覆蓋目前草稿；沒勾的維持不變。複製後要按「儲存」才會寫入。'}
            </legend>
            {COPY_ITEM_KEYS.map((item) => {
              const availability = source.availability[item];
              const on = checked.includes(item);
              return (
                <label key={item} className={styles.choice} data-disabled={!availability.available}>
                  <Checkbox native tone="ink" checked={on} disabled={!availability.available || pending}
                    onChange={(event) => toggle(item, event.currentTarget.checked)} />
                  <span className={styles.choiceText}>
                    <span className={styles.choiceTitle}>{COPY_ITEM_LABELS[item]}</span>
                    {!availability.available && <span className={styles.choiceMeta}>{availability.reason}</span>}
                    {item === 'registrationDeadline' && availability.available && source.deadlinePast &&
                      <span className={styles.choiceWarning}>這個日期已經過了</span>}
                  </span>
                </label>
              );
            })}
          </fieldset>
          <p className={styles.dialogNote}>公開狀態不會複製（目前規程的公開狀態不變）。組別資訊請在組別視窗設定。</p>
          {checked.length > 0 && (
            <p className={styles.dialogNote}>
              <strong>{autosave ? '會覆蓋目前內容中勾選的項目並自動儲存。' : '會覆蓋目前草稿中勾選的項目。'}</strong>
            </p>
          )}
        </div>
      ) : null}
    </ProductDialog>
  );
}
