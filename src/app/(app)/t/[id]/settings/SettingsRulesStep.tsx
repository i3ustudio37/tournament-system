'use client';

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useTransition,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Callout, Badge, Button, Card, Icon, IconButton, SortableChapterRow, Switch } from '@/ds';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { useSettingsAutosave } from './useSettingsAutosave';
import { CopyLinkButton } from '@/app/(app)/CopyLinkButton';
import type { AwardTier } from '@/lib/rules/awards';
import {
  applyCopiedFields,
  cloneCopiedFields,
  mergeCopiedRules,
  remainingCopiedFields,
  type CopyItem,
  type CopyPayload,
} from '@/lib/rules/copy';
import { deriveAutoBlocks, type RulesSourceInput } from '@/lib/rules/derive';
import {
  addCustomSection,
  canAddSection,
  draftFingerprint,
  draftPlainText,
  dropTargetIndex,
  hasCustomTitle,
  isOverTotalLimit,
  keyboardMoveTarget,
  moveAnnouncement,
  moveSection,
  prepareDocumentForSave,
  removeSection,
  restoreDefaultTitle,
  setSectionBody,
  setSectionHidden,
  setSectionTitle,
} from '@/lib/rules/editor-draft';
import {
  DEFAULT_SECTION_TITLES,
  RULES_LIMITS,
  effectiveTitle,
  isBuiltinKey,
  newCustomSectionKey,
  toStoredRules,
  type BuiltinKey,
  type RulesDocument,
  type RulesSection,
} from '@/lib/rules/model';
import type { CopiedRulesFields } from '@/lib/rules/records';
import { isEmptyBuiltinChapter } from '@/lib/rules/render-model';
import type { RegistrationInput } from '@/lib/rules/validate';
import { codePointLength } from '@/lib/text/public-text';
import type { SerialAutosave } from '@/lib/serial-autosave';
import { isRulesComplete, settingsSubStepHref } from '@/lib/settings-steps';
import { saveRules, setRulesPublicAction } from '../rules/actions';
import { CopyFromPreviousDialog } from '../rules/CopyFromPreviousDialog';
import type { CopySourceOption } from '../rules/actions';
import type { AutosavePhase } from './SettingsBasicStep';
import styles from './SettingsWorkspace.module.css';

interface RulesDraftValue {
  document: RulesDocument;
  copiedFields: CopiedRulesFields;
}

type RulesErrorDetail = {
  sectionKey: string | null;
  field: string | null;
};

type Target = { label: string; href: (id: string) => string };

const AUTO_TARGETS: Partial<Record<BuiltinKey, Target>> = {
  organizers: { label: '賽事單位', href: (id) => settingsSubStepHref(id, 'units') },
  coHosts: { label: '賽事單位', href: (id) => settingsSubStepHref(id, 'units') },
  venue: { label: '基本資料', href: (id) => settingsSubStepHref(id, 'basic') },
  dates: { label: '比賽日與休息', href: (id) => settingsSubStepHref(id, 'days') },
  times: { label: '比賽日與休息', href: (id) => settingsSubStepHref(id, 'days') },
  registration: { label: '報名與頒獎', href: (id) => settingsSubStepHref(id, 'registration') },
  awards: { label: '報名與頒獎', href: (id) => settingsSubStepHref(id, 'registration') },
  eligibility: { label: '組別', href: (id) => `/t/${id}?step=divisions` },
  competition: { label: '組別與賽制', href: (id) => `/t/${id}?step=divisions` },
};

const REGISTRATION_COPY_KEYS = ['registrationDeadline', 'registrationUrl', 'contacts', 'entryFee'] as const;

function chapterLabel(section: RulesSection): string {
  const title = effectiveTitle(section).trim();
  if (title !== '') return title;
  return isBuiltinKey(section.key) ? DEFAULT_SECTION_TITLES[section.key] : '未命名章節';
}

function sameRulesDraft(a: RulesDraftValue, b: RulesDraftValue): boolean {
  return draftFingerprint(a.document, a.copiedFields) === draftFingerprint(b.document, b.copiedFields);
}

async function copyDraftToClipboard(text: string): Promise<'copied' | 'failed'> {
  try {
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    return 'failed';
  }
}

export interface SettingsRulesStepProps {
  tournamentId: string;
  publicSlug: string | null;
  tournamentPublished: boolean;
  initialDocument: RulesDocument;
  initialRevision: number | null;
  initialPublishedAt: string | null;
  savedRegistration: RegistrationInput;
  savedAwardRule: AwardTier[] | null;
  source: Omit<RulesSourceInput, 'registration' | 'awardRule'>;
  tiebreakHint: string | null;
  specimenMode?: boolean;
  specimenCopySources?: readonly CopySourceOption[];
  onStatusChange?: (phase: AutosavePhase) => void;
  onLiveCompleteChange?: (done: boolean) => void;
}

export function SettingsRulesStep(props: SettingsRulesStepProps) {
  const {
    tournamentId,
    publicSlug,
    source,
    tiebreakHint,
    specimenMode = false,
    specimenCopySources,
    onStatusChange,
    onLiveCompleteChange,
  } = props;
  const router = useRouter();

  const [savedAuto, setSavedAuto] = useState<{
    revision: number | null;
    savedRegistration: RegistrationInput;
    savedAwardRule: AwardTier[] | null;
  }>(() => ({
    revision: props.initialRevision,
    savedRegistration: props.savedRegistration,
    savedAwardRule: props.savedAwardRule,
  }));
  const savedAutoRef = useRef(savedAuto);
  const [activeKey, setActiveKey] = useState<string>(() => props.initialDocument.sections[0]?.key ?? 'organizers');
  const [publishedAt, setPublishedAt] = useState<string | null>(props.initialPublishedAt);
  const [errorDetail, setErrorDetail] = useState<RulesErrorDetail | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [publicPending, startPublic] = useTransition();
  const [publicError, setPublicError] = useState<string | null>(null);
  const [confirmPublic, setConfirmPublic] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [drag, setDrag] = useState<{ key: string; over: string | null } | null>(null);
  const focusRequest = useRef<{ key: string; target: 'handle' | 'title' | 'body' | 'move-up' | 'move-down' } | null>(null);

  const serverDraft: RulesDraftValue = {
    document: props.initialDocument,
    copiedFields: {},
  };

  const editorRef = useRef<SerialAutosave<RulesDraftValue, number | null>>(null);
  const state = useSettingsAutosave<RulesDraftValue, number | null>(
    'form',
    serverDraft,
    props.initialRevision,
    async (value, currentRevision, { canWrite, latest }) => {
      if (isOverTotalLimit(value.document)) {
        setErrorDetail({ sectionKey: null, field: null });
        return {
          ok: false,
          error: '所有章節總字數超過上限，請刪減部分內容再試。',
        };
      }

      if (specimenMode) {
        const applied = applyCopiedFields(
          savedAutoRef.current.savedRegistration,
          savedAutoRef.current.savedAwardRule,
          value.copiedFields,
        );
        const nextAuto = {
          revision: (currentRevision ?? 0) + 1,
          savedRegistration: applied.registration,
          savedAwardRule: applied.awardRule,
        };
        savedAutoRef.current = nextAuto;
        setSavedAuto(nextAuto);
        setErrorDetail(null);
        onLiveCompleteChange?.(isRulesComplete(value.document, publishedAt));
        return {
          ok: true,
          token: nextAuto.revision,
          value: { document: value.document, copiedFields: {} },
        };
      }

      const submittedCopied = cloneCopiedFields(value.copiedFields);
      const hasCopied = Object.keys(submittedCopied).length > 0;
      const payload = {
        sections: toStoredRules(prepareDocumentForSave(value.document)),
        ...(hasCopied ? { copiedFields: submittedCopied } : {}),
      };

      let result: Awaited<ReturnType<typeof saveRules>>;
      try {
        result = await saveRules(tournamentId, currentRevision, payload);
      } catch {
        setErrorDetail({ sectionKey: null, field: null });
        return { ok: false, error: '無法儲存，請檢查網路並稍後再試。' };
      }

      if (result.ok) {
        const applied = applyCopiedFields(
          savedAutoRef.current.savedRegistration,
          savedAutoRef.current.savedAwardRule,
          submittedCopied,
        );
        const nextAuto = {
          revision: result.revision,
          savedRegistration: applied.registration,
          savedAwardRule: applied.awardRule,
        };
        savedAutoRef.current = nextAuto;
        setSavedAuto(nextAuto);
        setErrorDetail(null);
        if (hasCopied) {
          const draft = latest();
          const copiedFields = remainingCopiedFields(draft.copiedFields, submittedCopied);
          if (Object.keys(copiedFields).length < Object.keys(draft.copiedFields).length) {
            editorRef.current?.edit({ ...draft, copiedFields });
          }
        }
        onLiveCompleteChange?.(isRulesComplete(value.document, publishedAt));
        return {
          ok: true,
          token: result.revision,
          value: { document: value.document, copiedFields: {} },
        };
      }

      if (result.conflict) {
        if (canWrite()) {
          const text = draftPlainText(latest().document);
          void copyDraftToClipboard(text).then((outcome) => {
            if (outcome === 'copied') setCopiedText(text);
          });
        }
        return { ok: false, error: result.error, block: 'conflict' };
      }

      const sectionKey = result.sectionKey ?? null;
      if (sectionKey !== null) {
        setActiveKey(sectionKey);
        focusRequest.current = { key: sectionKey, target: result.field === 'title' ? 'title' : 'body' };
      }
      setErrorDetail({
        sectionKey,
        field: result.field ?? null,
      });
      return { ok: false, error: result.error };
    },
    sameRulesDraft,
  );

  useLayoutEffect(() => {
    editorRef.current = state.editor;
  }, [state.editor]);
  useEffect(() => {
    if (specimenMode) return;
    const editor = state.editor;
    return editor.subscribe(() => {
      const { phase } = editor.getSnapshot();
      if (phase === 'saved') setAnnouncement('規程已儲存');
      if (phase === 'saving') setAnnouncement((previous) => previous === '規程已儲存' ? '' : previous);
    });
  }, [specimenMode, state.editor]);

  const doc = state.value.document;
  const copiedFields = state.value.copiedFields;
  const isPublic = publishedAt !== null;
  const conflict = state.block === 'conflict';
  const dirty = draftFingerprint(doc, copiedFields) !== draftFingerprint(serverDraft.document, {});
  const overLimit = isOverTotalLimit(doc);
  const done = isRulesComplete(doc, publishedAt);

  const effective = applyCopiedFields(savedAuto.savedRegistration, savedAuto.savedAwardRule, copiedFields);
  const auto = deriveAutoBlocks({
    ...source,
    registration: effective.registration,
    awardRule: effective.awardRule,
  });

  const sectionKeys = doc.sections.map((section) => section.key).join();
  useEffect(() => {
    const request = focusRequest.current;
    if (request === null) return;
    focusRequest.current = null;
    const selector = `[data-${request.target}="${CSS.escape(request.key)}"]`;
    const node = window.document.querySelector<HTMLElement>(selector);
    if (node !== null && !(node as HTMLButtonElement).disabled) {
      node.focus();
    } else if (request.target === 'move-up' || request.target === 'move-down') {
      window.document
        .querySelector<HTMLElement>(`[data-${request.target === 'move-up' ? 'move-down' : 'move-up'}="${CSS.escape(request.key)}"]`)
        ?.focus();
    }
  }, [sectionKeys, state.phase, activeKey]);

  const flushSave = () => {
    if (conflict) return;
    if (!state.editor.getSnapshot().dirty) {
      onStatusChange?.('idle');
      return;
    }
    onStatusChange?.('saving');
    void state.flush().then(() => {
      onStatusChange?.(state.editor.getSnapshot().phase);
    });
  };

  const editDoc = (update: (current: RulesDocument) => RulesDocument, nextCopied?: CopiedRulesFields) => {
    const snap = state.editor.getSnapshot();
    const nextValue: RulesDraftValue = {
      document: update(snap.value.document),
      copiedFields: nextCopied ?? snap.value.copiedFields,
    };
    if (!conflict) setErrorDetail(null);
    state.editor.edit(nextValue);
    onStatusChange?.('draft');
    return nextValue;
  };

  const move = (key: string, to: number, focusTarget: 'handle' | 'move-up' | 'move-down' = 'handle') => {
    const currentDoc = state.editor.getSnapshot().value.document;
    const next = moveSection(currentDoc, key, to);
    focusRequest.current = { key, target: focusTarget };
    editDoc(() => next);
    setAnnouncement(moveAnnouncement(next, key));
    queueMicrotask(flushSave);
  };

  const onHandleKey = (event: KeyboardEvent<HTMLButtonElement>, key: string, index: number) => {
    const target = keyboardMoveTarget(event.key, index, doc.sections.length);
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
    }
    if (target === null) return;
    move(key, target);
  };

  const rowUnder = (event: PointerEvent<HTMLButtonElement>) =>
    window.document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-toc-key]')?.dataset.tocKey ?? null;

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>, key: string) => {
    if (event.button !== 0) return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* Synthetic pointers cannot be captured. */
    }
    setDrag({ key, over: null });
  };

  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag === null) return;
    const over = rowUnder(event);
    const next = over !== drag.key ? over : null;
    if (next !== drag.over) setDrag({ key: drag.key, over: next });
  };

  const onPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag === null) return;
    const over = rowUnder(event);
    const from = doc.sections.findIndex((section) => section.key === drag.key);
    const target = dropTargetIndex(
      from,
      doc.sections.findIndex((section) => section.key === over),
      doc.sections.length,
    );
    setDrag(null);
    if (target !== null) move(drag.key, target);
  };

  const dragIndex = drag === null ? -1 : doc.sections.findIndex((section) => section.key === drag.key);
  const overIndex = drag?.over == null ? -1 : doc.sections.findIndex((section) => section.key === drag.over);

  const toggleHidden = (section: RulesSection) => {
    editDoc((current) => setSectionHidden(current, section.key, !section.hidden));
    setAnnouncement(`${chapterLabel(section)}${section.hidden ? ' 改為顯示' : ' 已隱藏'}`);
    queueMicrotask(flushSave);
  };

  const addCustom = () => {
    if (!canAddSection(doc)) return;
    const key = newCustomSectionKey();
    focusRequest.current = { key, target: 'title' };
    editDoc((current) => addCustomSection(current, key));
    setActiveKey(key);
    setAnnouncement('已新增自訂章節，請輸入標題。');
  };

  const removeAndSelectFallback = (key: string) => {
    const sections = state.editor.getSnapshot().value.document.sections;
    const removedIndex = sections.findIndex((section) => section.key === key);
    editDoc((current) => removeSection(current, key));
    if (activeKey === key) {
      const remaining = sections.filter((section) => section.key !== key);
      const fallback = remaining[Math.min(removedIndex, remaining.length - 1)]?.key ?? remaining[0]?.key ?? 'organizers';
      setActiveKey(fallback);
    }
    queueMicrotask(flushSave);
  };

  const requestDelete = (section: RulesSection) => {
    if (section.body === '' && (section.title ?? '').trim() === '') {
      removeAndSelectFallback(section.key);
      setAnnouncement('已刪除空白的自訂章節');
      return;
    }
    setDeletingKey(section.key);
  };

  const confirmDelete = () => {
    if (deletingKey === null) return;
    const section = doc.sections.find((entry) => entry.key === deletingKey);
    removeAndSelectFallback(deletingKey);
    setDeletingKey(null);
    if (section) setAnnouncement(`已刪除「${chapterLabel(section)}」`);
  };

  const applyCopy = (payload: CopyPayload, items: CopyItem[], sourceName: string) => {
    const snap = state.editor.getSnapshot().value;
    const merged = mergeCopiedRules({ document: snap.document, copiedFields: snap.copiedFields }, payload, items);
    editDoc(() => merged.document, merged.copiedFields);
    setCopyOpen(false);
    setAnnouncement(`已從「${sourceName}」複製 ${items.length} 個項目。`);
    queueMicrotask(flushSave);
  };

  const setPublic = (next: boolean) => {
    if (specimenMode) {
      setPublishedAt(next ? '2026-11-21T00:00:00Z' : null);
      setConfirmPublic(false);
      onLiveCompleteChange?.(isRulesComplete(doc, next ? '2026-11-21T00:00:00Z' : null));
      return;
    }
    setPublicError(null);
    startPublic(async () => {
      try {
        const result = await setRulesPublicAction(tournamentId, next);
        if (result.ok) {
          setPublishedAt(result.publishedAt);
          setConfirmPublic(false);
          setAnnouncement(result.publishedAt === null ? '規程已取消公開' : '規程已公開');
          onLiveCompleteChange?.(isRulesComplete(doc, result.publishedAt));
          router.refresh();
        } else {
          setPublicError(result.error);
        }
      } catch {
        setPublicError('無法儲存公開設定，請檢查網路並稍後再試。');
      }
    });
  };

  const onSwitchPublic = (next: boolean) => {
    if (publicPending) return;
    if (!next) {
      setPublic(false);
      return;
    }
    if (!specimenMode && (savedAuto.revision === null || dirty || state.editor.getSnapshot().dirty)) {
      setPublicError('請等自動儲存完成，再公開競賽規程。');
      return;
    }
    setPublicError(null);
    setConfirmPublic(true);
  };

  const activeIndex = Math.max(0, doc.sections.findIndex((section) => section.key === activeKey));
  const activeSection = doc.sections[activeIndex] ?? doc.sections[0];
  const deletingSection = deletingKey === null ? null : doc.sections.find((section) => section.key === deletingKey) ?? null;

  const hiddenKeys = new Set(doc.sections.filter((section) => section.hidden).map((section) => section.key));
  const allHidden = (...keys: BuiltinKey[]) => keys.every((key) => hiddenKeys.has(key));
  const exposure = (text: string, ...keys: BuiltinKey[]) => (allHidden(...keys) ? `${text}（該章已隱藏，不公開）` : text);
  const publicImpacts = [
    exposure('主辦、指導、承辦、協辦與贊助單位', 'organizers', 'coHosts'),
    exposure('報名期限、報名連結、費用，以及聯絡人的電話與 Email', 'registration'),
    exposure('比賽日與每天的時段', 'dates', 'times'),
    exposure('活動地點', 'venue'),
    exposure('組別、比賽型式、隊數上限與目標球距離', 'eligibility'),
    exposure('各組賽制摘要', 'competition'),
    exposure('獎勵規則', 'awards'),
  ];

  const activeBuiltin = activeSection ? isBuiltinKey(activeSection.key) : false;
  const activeLabel = activeSection ? chapterLabel(activeSection) : '';
  const activeEmpty = activeSection ? !activeSection.hidden && isEmptyBuiltinChapter(activeSection, auto) : false;
  const activeTarget = activeSection && activeBuiltin ? AUTO_TARGETS[activeSection.key as BuiltinKey] : undefined;
  const activeBlock = activeSection && activeBuiltin ? auto[activeSection.key as BuiltinKey] : null;
  const activeLength = activeSection ? codePointLength(activeSection.body) : 0;
  const activeTooLong = activeLength > RULES_LIMITS.maxBodyLength;
  const activeCopiedNote =
    activeSection !== undefined && (
      (activeSection.key === 'registration' && REGISTRATION_COPY_KEYS.some((key) => Object.hasOwn(copiedFields, key)))
      || (activeSection.key === 'awards' && Object.hasOwn(copiedFields, 'awardRule'))
    );
  const activeCardError =
    activeSection !== undefined && state.phase === 'error' && errorDetail?.sectionKey === activeSection.key
      ? state.error
      : null;

  return (
    <div className={styles.content}>
      <div className={styles.pageHeader}>
        <h2>競賽規程</h2>

        <Badge tone={done ? 'success' : 'neutral'} variant="soft" size="md">
          {done && <Icon name="check" size={14} />}
          <span>{done ? '完成' : '選填'}</span>
        </Badge>

        <span className={styles.spacer} />

        <span className={styles.rulesSwitchWrap}>
          <Switch
            checked={isPublic}
            disabled={publicPending}
            onChange={(checked) => onSwitchPublic(checked)}
          />
          <span>{isPublic ? '規程已公開' : '規程未公開'}</span>
        </span>

        {specimenMode ? (
          <Button type="button" variant="secondary" iconLeft="eye" iconSize={16} disabled>預覽與列印 PDF</Button>
        ) : (
          <Link
            href={`/t/${tournamentId}/rules/print`}
            target="_blank"
            rel="noopener noreferrer"
            className={styles.rulesLinkButton}
          >
            <Icon name="eye" size={16} />
            <span>預覽與列印 PDF</span>
          </Link>
        )}

        <Button
          type="button"
          variant="secondary"
          iconLeft="clipboard"
          iconSize={16}
          disabled={specimenMode && specimenCopySources === undefined}
          onClick={() => setCopyOpen(true)}
        >
          從上一場複製
        </Button>
      </div>

      <div role="status" aria-live="polite" className={styles.srOnly}>{announcement}</div>

      {isPublic && publicSlug && (
        <div className={styles.rulesUrlBar}>
          <span>公開網址：</span>
          <code>/p/{publicSlug}/rules</code>
          <span className={styles.spacer} />
          <CopyLinkButton slug={`${publicSlug}/rules`} label="複製競賽規程公開網址" />
        </div>
      )}

      {publicError && (
        <Callout tone="danger" role="alert" title="尚未修改公開設定" body={publicError} />
      )}

      {conflict && state.error && (
        <Callout
          tone="danger"
          role="alert"
          title="資料已在其他頁面修改"
          body={`${state.error} ${copiedText === draftPlainText(doc)
            ? '草稿文字已複製到剪貼簿。請重新整理頁面。'
            : '無法確認目前的草稿文字已複製。請先手動複製要保留的文字，再重新整理頁面。'}`}
          action={(
            <Button type="button" variant="secondary" size="sm" onClick={() => window.location.reload()}>
              重新整理
            </Button>
          )}
        />
      )}

      {state.phase === 'error' && state.error && !conflict && !errorDetail?.sectionKey && (
        <Callout tone="danger" role="alert" title="競賽規程未儲存" body={state.error} />
      )}

      {activeSection && (
        <div className={styles.rulesGrid}>
          <Card className={`${styles.card} ${styles.chaptersCard}`} padding="0">
            <div className={styles.cardHeader}>
              <h3>章節順序</h3>
              <span className={styles.spacer} />
              <span className={styles.breakHint}>{doc.sections.length}／{RULES_LIMITS.maxSections}</span>
            </div>

            <ol className={styles.chapterList} aria-label="競賽規程章節目錄">
              {doc.sections.map((section, index) => {
                const empty = !section.hidden && isEmptyBuiltinChapter(section, auto);
                const label = chapterLabel(section);
                const isDragged = dragIndex === index;
                const isOver = overIndex === index && dragIndex !== -1 && dragIndex !== index;
                const insertPosition = isOver
                  ? (dragIndex > index ? 'before' : 'after')
                  : null;
                const rowNote = section.hidden || (empty && section.key !== 'purpose')
                  ? '不顯示'
                  : isBuiltinKey(section.key) && AUTO_TARGETS[section.key]
                    ? '系統帶入'
                    : undefined;

                return (
                  <SortableChapterRow
                    key={section.key}
                    title={label}
                    note={rowNote}
                    selected={section.key === activeSection.key}
                    hidden={section.hidden}
                    dragging={isDragged}
                    insertPosition={insertPosition}
                    eyeLabel={section.hidden ? `顯示「${label}」` : `隱藏「${label}」`}
                    onSelect={() => setActiveKey(section.key)}
                    onToggleHidden={() => toggleHidden(section)}
                    handleProps={{
                      'data-handle': section.key,
                      'data-toc-key': section.key,
                      'aria-label': `調整「${label}」順序，可用上下方向鍵移動`,
                      onKeyDown: (event) => onHandleKey(event, section.key, index),
                      onPointerDown: (event) => onPointerDown(event, section.key),
                      onPointerMove,
                      onPointerUp,
                      onPointerCancel: () => setDrag(null),
                    }}
                  />
                );
              })}
            </ol>

            <div className={styles.chapterAddFoot}>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                iconLeft="plus"
                disabled={!canAddSection(doc)}
                onClick={addCustom}
              >
                新增自訂章節
              </Button>
            </div>
          </Card>

          <Card className={styles.card} padding="0" aria-labelledby={`settings-rules-title-${activeSection.key}`}>
            <div className={styles.cardHeader}>
              <div className={styles.chapterTitleGroup}>
                <label className={styles.srOnly} htmlFor={`settings-rules-title-${activeSection.key}`}>
                  第 {activeIndex + 1} 章標題
                </label>
                <input
                  id={`settings-rules-title-${activeSection.key}`}
                  data-title={activeSection.key}
                  className={styles.chapterTitleInput}
                  value={activeSection.title ?? (activeBuiltin ? DEFAULT_SECTION_TITLES[activeSection.key as BuiltinKey] : '')}
                  placeholder={
                    activeBuiltin
                      ? DEFAULT_SECTION_TITLES[activeSection.key as BuiltinKey]
                      : '自訂章節標題（以「附件」開頭不編號、另起一頁）'
                  }
                  maxLength={RULES_LIMITS.maxTitleLength * 2}
                  aria-invalid={activeCardError !== null && errorDetail?.field === 'title'}
                  onChange={(event) => {
                    const nextTitle = event.currentTarget.value;
                    editDoc((current) => setSectionTitle(current, activeSection.key, nextTitle));
                  }}
                  onBlur={flushSave}
                />
              </div>

              <div className={styles.chapterHeaderActions}>
                {activeBuiltin && hasCustomTitle(activeSection) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    iconLeft="rotate-ccw"
                    onClick={() => {
                      editDoc((current) => restoreDefaultTitle(current, activeSection.key));
                      queueMicrotask(flushSave);
                    }}
                  >
                    恢復預設標題
                  </Button>
                )}

                <IconButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  icon={activeSection.hidden ? 'eye-off' : 'eye'}
                  aria-pressed={activeSection.hidden}
                  aria-label={activeSection.hidden ? `顯示「${activeLabel}」` : `隱藏「${activeLabel}」`}
                  onClick={() => toggleHidden(activeSection)}
                />

                {!activeBuiltin && (
                  <IconButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    icon="trash-2"
                    aria-label={`刪除「${activeLabel}」`}
                    onClick={() => requestDelete(activeSection)}
                  />
                )}

                <IconButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  icon="chevron-up"
                  data-move-up={activeSection.key}
                  disabled={activeIndex === 0}
                  aria-label={`把「${activeLabel}」上移`}
                  onClick={() => move(activeSection.key, activeIndex - 1, 'move-up')}
                />

                <IconButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  icon="chevron-down"
                  data-move-down={activeSection.key}
                  disabled={activeIndex === doc.sections.length - 1}
                  aria-label={`把「${activeLabel}」下移`}
                  onClick={() => move(activeSection.key, activeIndex + 1, 'move-down')}
                />
              </div>
            </div>

            <div className={`${styles.cardBody} ${styles.chapterBody}`}>
              {activeSection.hidden && (
                <p className={styles.inlineNote}>
                  <Icon name="eye-off" size={14} />
                  <span>不會出現在規程，帶入的資料也不公開</span>
                </p>
              )}

              {activeEmpty && (
                <p className={styles.inlineNote}>
                  <Icon name="info" size={14} />
                  <span>沒有內容，不會顯示在規程（編號自動接續）</span>
                </p>
              )}

              {activeTarget && (
                <div className={styles.autoBlock}>
                  <div className={styles.autoBlockHead}>
                    <span className={styles.autoBlockLabel}>系統資料</span>
                    {activeCopiedNote && <span className={styles.breakHint}>（從上一場複製）</span>}
                    {specimenMode ? (
                      <span className={styles.autoBlockLink}>去修改 →</span>
                    ) : (
                      <Link className={styles.autoBlockLink} href={activeTarget.href(tournamentId)}>
                        去修改 →<span className={styles.srOnly}>（{activeTarget.label}）</span>
                      </Link>
                    )}
                  </div>

                  {activeBlock === null || activeBlock.lines.length === 0 ? (
                    <p className={styles.autoBlockEmpty}>
                      尚未設定
                      {!specimenMode && (
                        <>
                          （<Link href={activeTarget.href(tournamentId)}>去修改 →</Link>）
                        </>
                      )}
                    </p>
                  ) : (
                    <ul className={styles.autoBlockLines}>
                      {activeBlock.lines.map((line, lineIndex) => (
                        <li key={lineIndex}>{line}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {activeSection.key === 'competition' && tiebreakHint && (
                <p className={styles.breakHint}>{tiebreakHint}</p>
              )}

              <label className={styles.srOnly} htmlFor={`settings-rules-body-${activeSection.key}`}>
                {activeLabel}的內容
              </label>
              <textarea
                id={`settings-rules-body-${activeSection.key}`}
                data-body={activeSection.key}
                className={styles.rulesTextarea}
                value={activeSection.body}
                placeholder={
                  activeTarget
                    ? '補充說明（選填）：系統資料以外要寫的內容'
                    : '輸入這一章的內容（純文字，可換行）'
                }
                aria-invalid={activeTooLong || (activeCardError !== null && errorDetail?.field !== 'title')}
                aria-describedby={`settings-rules-body-${activeSection.key}-count`}
                onChange={(event) => {
                  const nextBody = event.currentTarget.value;
                  editDoc((current) => setSectionBody(current, activeSection.key, nextBody));
                }}
                onBlur={flushSave}
              />

              <div className={styles.rulesBodyFoot}>
                {activeCardError && <span className={styles.inlineError} role="alert">{activeCardError}</span>}
                <span
                  id={`settings-rules-body-${activeSection.key}-count`}
                  className={styles.charCounter}
                  data-over={activeTooLong || overLimit}
                >
                  {activeLength}／{RULES_LIMITS.maxBodyLength}
                </span>
              </div>
            </div>
          </Card>
        </div>
      )}

      <ConfirmDialog
        variant="sheet" nativeCheckbox
        level={1}
        open={confirmPublic}
        title="公開競賽規程"
        confirmLabel="公開規程"
        confirmIcon="globe"
        busy={publicPending}
        error={publicError}
        onClose={() => {
          if (!publicPending) setConfirmPublic(false);
        }}
        onConfirm={() => setPublic(true)}
        body="公開後，任何拿到公開網址的人都能看到已儲存的規程，包括："
        impacts={publicImpacts}
      >
        <p className={styles.breakHint}>
          <strong>不會公開隊伍名單與賽程。</strong>隱藏的章節連同它帶入的資料都不公開；隨時可以取消公開。
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        variant="sheet" nativeCheckbox
        level={1}
        open={deletingSection !== null}
        title="刪除自訂章節"
        confirmLabel="刪除"
        confirmIcon="trash-2"
        danger
        onClose={() => setDeletingKey(null)}
        onConfirm={confirmDelete}
        body={deletingSection ? `「${chapterLabel(deletingSection)}」和它的文字會從規程移除。` : undefined}
      />

      {(!specimenMode || specimenCopySources !== undefined) && (
        <CopyFromPreviousDialog
          open={copyOpen}
          tournamentId={tournamentId}
          autosave
          specimenSources={specimenCopySources}
          onClose={() => setCopyOpen(false)}
          onApply={applyCopy}
        />
      )}
    </div>
  );
}
