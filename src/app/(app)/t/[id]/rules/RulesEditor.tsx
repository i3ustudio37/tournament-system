'use client';

/**
 * 競賽規程編輯器（#14 計畫 §4.1、§4.2、§4.3、§5.2）。
 *
 * 所有變更（排序、隱藏、標題、文字、自訂章節、從上一場複製）只改本頁草稿，按「儲存」才
 * 經 `saveRules` 寫入；儲存是 revision CAS，衝突時把草稿文字先複製到剪貼簿。
 * 公開開關是另一個 action，不改 revision，所以切換後再儲存不會誤報衝突。
 *
 * 所有文字都以 React 文字節點輸出（`white-space: pre-wrap`），不使用
 * `dangerouslySetInnerHTML`。拖曳排序照 `DivisionBoard` 的 pointer 做法（含觸控），
 * 把手上 ↑／↓／Home／End 移動、焦點留在把手、aria-live 宣告；手機另有上移／下移按鈕。
 */

import Link from 'next/link';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type KeyboardEvent,
  type PointerEvent,
  type TextareaHTMLAttributes,
} from 'react';

import { Button, Icon, IconButton, Switch } from '@/ds';
import { Callout } from '@/components/Callout';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { CopyLinkButton } from '@/app/(app)/CopyLinkButton';
import type { AwardTier } from '@/lib/rules/awards';
import {
  applyCopiedFields,
  cloneCopiedFields,
  mergeCopiedRules,
  type CopyItem,
  type CopyPayload,
} from '@/lib/rules/copy';
import { deriveAutoBlocks, type RulesSourceInput } from '@/lib/rules/derive';
import { isEmptyBuiltinChapter, tocMarker } from '@/lib/rules/render-model';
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
  numberSections,
  toStoredRules,
  type BuiltinKey,
  type RulesDocument,
  type RulesSection,
} from '@/lib/rules/model';
import type { CopiedRulesFields } from '@/lib/rules/records';
import type { RegistrationInput } from '@/lib/rules/validate';
import { codePointLength } from '@/lib/text/public-text';
import { publicPath } from '@/lib/tournaments/format';

import { saveRules, setRulesPublicAction } from './actions';
import { CopyFromPreviousDialog } from './CopyFromPreviousDialog';
import feedback from '../../../feedback.module.css';
import styles from './RulesEditor.module.css';

export interface RulesEditorProps {
  tournamentId: string;
  publicSlug: string | null;
  tournamentPublished: boolean;
  initialDocument: RulesDocument;
  /** `null` when the tournament has no rules row yet (the first save inserts one). */
  initialRevision: number | null;
  initialPublishedAt: string | null;
  savedRegistration: RegistrationInput;
  savedAwardRule: AwardTier[] | null;
  /** System data for the auto-filled blocks (organizer side: with team counts). */
  source: RulesSourceInput;
  /** Chapter 九's gray editor-only line; never printed or published. */
  tiebreakHint: string | null;
}

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saved' }
  | {
      kind: 'error';
      message: string;
      sectionKey: string | null;
      field: string | null;
      conflict: boolean;
      clipboard: 'copied' | 'failed' | null;
    };

type Target = { label: string; href: (id: string) => string };

const SETTINGS: Target = { label: '賽事設定', href: (id) => `/t/${id}?step=resources` };
const DIVISIONS: Target = { label: '組別', href: (id) => `/t/${id}?step=divisions` };
const STAGES: Target = { label: '賽制', href: (id) => `/t/${id}/stages` };

/** Chapters with an auto-filled block and where its data is edited (plan §3.1). */
const AUTO_TARGETS: Partial<Record<BuiltinKey, Target>> = {
  organizers: SETTINGS,
  coHosts: SETTINGS,
  dates: DIVISIONS,
  times: DIVISIONS,
  venue: SETTINGS,
  eligibility: DIVISIONS,
  registration: SETTINGS,
  competition: STAGES,
  awards: SETTINGS,
};

const REGISTRATION_COPY_KEYS = ['registrationDeadline', 'registrationUrl', 'contacts', 'entryFee'] as const;

function chapterLabel(section: RulesSection): string {
  const title = effectiveTitle(section).trim();

  if (title !== '') return title;

  return isBuiltinKey(section.key) ? DEFAULT_SECTION_TITLES[section.key] : '未命名章節';
}

/** A textarea that grows with its text. */
function AutoGrowTextarea(props: TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const node = ref.current;
    if (node === null) return;
    node.style.height = 'auto';
    node.style.height = `${node.scrollHeight + 2}px`;
  }, [props.value]);

  return <textarea ref={ref} rows={3} {...props} />;
}

export function RulesEditor(props: RulesEditorProps) {
  const { tournamentId, publicSlug, tournamentPublished, source, tiebreakHint } = props;
  const [document, setDocument] = useState<RulesDocument>(props.initialDocument);
  const [copiedFields, setCopiedFields] = useState<CopiedRulesFields>({});
  const [revision, setRevision] = useState<number | null>(props.initialRevision);
  const [saved, setSaved] = useState(() => ({
    fingerprint: draftFingerprint(props.initialDocument, {}),
    registration: props.savedRegistration,
    awardRule: props.savedAwardRule,
  }));
  const [publishedAt, setPublishedAt] = useState<string | null>(props.initialPublishedAt);
  const [state, setState] = useState<SaveState>({ kind: 'idle' });
  const [saving, startSave] = useTransition();
  const [publicPending, startPublic] = useTransition();
  const [publicError, setPublicError] = useState<string | null>(null);
  const [confirmPublic, setConfirmPublic] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [tocOpen, setTocOpen] = useState(false);
  const [drag, setDrag] = useState<{ key: string; over: string | null } | null>(null);
  const focusRequest = useRef<{ key: string; target: 'handle' | 'title' | 'body' | 'move-up' | 'move-down' } | null>(null);

  const dirty = draftFingerprint(document, copiedFields) !== saved.fingerprint;
  const overLimit = useMemo(() => isOverTotalLimit(document), [document]);
  const isPublic = publishedAt !== null;
  const effective = applyCopiedFields(saved.registration, saved.awardRule, copiedFields);
  const auto = useMemo(
    () => deriveAutoBlocks({ ...source, registration: effective.registration, awardRule: effective.awardRule }),
    // `effective` is rebuilt every render; its inputs are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [source, saved.registration, saved.awardRule, copiedFields],
  );
  const numbers = new Map(numberSections(document, (section) => isEmptyBuiltinChapter(section, auto)).map((entry) => [entry.key, entry]));
  const registrationCopied = REGISTRATION_COPY_KEYS.some((key) => Object.hasOwn(copiedFields, key));
  const awardCopied = Object.hasOwn(copiedFields, 'awardRule');
  const errorKey = state.kind === 'error' ? state.sectionKey : null;
  const conflict = state.kind === 'error' && state.conflict;
  const sectionKeys = document.sections.map((section) => section.key).join();

  // Leaving with unsaved changes asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // After a move, an add or a failed save, put focus where the user expects it.
  useEffect(() => {
    const request = focusRequest.current;
    if (request === null) return;
    focusRequest.current = null;
    const selector = `[data-${request.target}="${CSS.escape(request.key)}"]`;
    const node = window.document.querySelector<HTMLElement>(selector);
    if (node !== null && !(node as HTMLButtonElement).disabled) {
      node.focus();
    } else if (request.target === 'move-up' || request.target === 'move-down') {
      // At an end the pressed button is disabled; keep focus on the other one.
      window.document.querySelector<HTMLElement>(`[data-${request.target === 'move-up' ? 'move-down' : 'move-up'}="${CSS.escape(request.key)}"]`)?.focus();
    }
  }, [sectionKeys, state]);

  const edit = (update: (current: RulesDocument) => RulesDocument) => {
    setDocument(update);
    if (state.kind === 'saved' || (state.kind === 'error' && !state.conflict)) setState({ kind: 'idle' });
  };

  const move = (key: string, to: number, focusTarget: 'handle' | 'move-up' | 'move-down' = 'handle') => {
    const next = moveSection(document, key, to);
    focusRequest.current = { key, target: focusTarget };
    edit(() => next);
    setAnnouncement(moveAnnouncement(next, key));
  };

  const onHandleKey = (event: KeyboardEvent<HTMLButtonElement>, key: string, index: number) => {
    const target = keyboardMoveTarget(event.key, index, document.sections.length);
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'Home' || event.key === 'End') event.preventDefault();
    if (target === null) return;
    move(key, target);
  };

  // Pointer events rather than HTML drag-and-drop, so touch screens drag too.
  const rowUnder = (event: PointerEvent<HTMLButtonElement>) =>
    window.document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-toc-key]')?.dataset.tocKey ?? null;

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>, key: string) => {
    if (event.button !== 0) return;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Synthetic pointers cannot be captured; dragging still works. */ }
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
    const from = document.sections.findIndex((section) => section.key === drag.key);
    const target = dropTargetIndex(from, document.sections.findIndex((section) => section.key === over), document.sections.length);
    setDrag(null);
    if (target !== null) move(drag.key, target);
  };

  const dragIndex = drag === null ? -1 : document.sections.findIndex((section) => section.key === drag.key);
  const overIndex = drag?.over == null ? -1 : document.sections.findIndex((section) => section.key === drag.over);

  const addCustom = () => {
    if (!canAddSection(document)) return;
    const key = newCustomSectionKey();
    focusRequest.current = { key, target: 'title' };
    edit((current) => addCustomSection(current, key));
    setAnnouncement('已新增自訂章節，請輸入標題。');
  };

  const toggleHidden = (section: RulesSection) => {
    edit((current) => setSectionHidden(current, section.key, !section.hidden));
    setAnnouncement(`${chapterLabel(section)}${section.hidden ? ' 改為顯示' : ' 已隱藏'}`);
  };

  const confirmDelete = () => {
    if (deleting === null) return;
    const section = document.sections.find((entry) => entry.key === deleting);
    edit((current) => removeSection(current, deleting));
    setDeleting(null);
    if (section) setAnnouncement(`已刪除「${chapterLabel(section)}」（儲存後生效）`);
  };

  const requestDelete = (section: RulesSection) => {
    if (section.body === '' && (section.title ?? '').trim() === '') {
      edit((current) => removeSection(current, section.key));
      setAnnouncement('已刪除空白的自訂章節');
      return;
    }
    setDeleting(section.key);
  };

  const applyCopy = (payload: CopyPayload, items: CopyItem[], sourceName: string) => {
    const merged = mergeCopiedRules({ document, copiedFields }, payload, items);
    setDocument(merged.document);
    setCopiedFields(merged.copiedFields);
    setCopyOpen(false);
    setState({ kind: 'idle' });
    setAnnouncement(`已從「${sourceName}」複製 ${items.length} 個項目到草稿，按「儲存」後生效。`);
  };

  const copyDraftToClipboard = async (text: string): Promise<'copied' | 'failed'> => {
    try {
      await navigator.clipboard.writeText(text);
      return 'copied';
    } catch {
      return 'failed';
    }
  };

  const submit = () => {
    if (saving || overLimit || conflict) return;
    const submitted = document;
    const submittedCopied = cloneCopiedFields(copiedFields);
    const hasCopied = Object.keys(submittedCopied).length > 0;
    const draft = {
      sections: toStoredRules(prepareDocumentForSave(submitted)),
      ...(hasCopied ? { copiedFields: submittedCopied } : {}),
    };
    startSave(async () => {
      let result: Awaited<ReturnType<typeof saveRules>>;
      try {
        result = await saveRules(tournamentId, revision, draft);
      } catch {
        result = { ok: false, error: '無法儲存，請檢查網路並稍後再試。' };
      }
      if (result.ok) {
        const applied = applyCopiedFields(saved.registration, saved.awardRule, submittedCopied);
        setRevision(result.revision);
        setSaved({ fingerprint: draftFingerprint(submitted, {}), registration: applied.registration, awardRule: applied.awardRule });
        // Copied values are now saved; keep only what changed while the save ran.
        setCopiedFields((current) => (current === copiedFields ? {} : current));
        setState({ kind: 'saved' });
        setAnnouncement('規程已儲存');
        return;
      }
      if (result.conflict) {
        const clipboard = await copyDraftToClipboard(draftPlainText(submitted));
        setState({ kind: 'error', message: result.error, sectionKey: null, field: null, conflict: true, clipboard });
        return;
      }
      const sectionKey = result.sectionKey ?? null;
      if (sectionKey !== null) focusRequest.current = { key: sectionKey, target: result.field === 'title' ? 'title' : 'body' };
      setState({ kind: 'error', message: result.error, sectionKey, field: result.field ?? null, conflict: false, clipboard: null });
    });
  };

  const setPublic = (next: boolean) => {
    setPublicError(null);
    startPublic(async () => {
      try {
        const result = await setRulesPublicAction(tournamentId, next);
        if (result.ok) {
          setPublishedAt(result.publishedAt);
          setConfirmPublic(false);
          setAnnouncement(result.publishedAt === null ? '規程已取消公開' : '規程已公開');
        } else {
          setPublicError(result.error);
        }
      } catch {
        setPublicError('無法儲存公開設定，請檢查網路並稍後再試。');
      }
    });
  };

  const onSwitch = (next: boolean) => {
    if (publicPending) return;
    if (!next) { setPublic(false); return; }
    if (revision === null || dirty) {
      setPublicError('請先儲存規程，再公開（公開的是已儲存的版本）。');
      return;
    }
    setPublicError(null);
    setConfirmPublic(true);
  };

  const hiddenKeys = new Set(document.sections.filter((section) => section.hidden).map((section) => section.key));
  const allHidden = (...keys: BuiltinKey[]) => keys.every((key) => hiddenKeys.has(key));
  const exposure = (text: string, ...keys: BuiltinKey[]) => (allHidden(...keys) ? `${text}（該章已隱藏，不公開）` : text);
  const publicImpacts = [
    exposure('主辦、指導、承辦、協辦與贊助單位', 'organizers', 'coHosts'),
    exposure('報名期限、報名連結、費用，以及聯絡人的電話與 Email', 'registration'),
    exposure('比賽日與每天的時段', 'dates', 'times'),
    exposure('活動地點', 'venue'),
    exposure('組別、比賽型式、隊數上限與目標球距離', 'eligibility'),
    exposure('各組賽制摘要', 'competition'),
    exposure('頒獎名額規則', 'awards'),
    '所有未隱藏章節的文字',
  ];
  const showUrl = (isPublic || tournamentPublished) && publicSlug !== null && publicSlug !== '';
  const saveError = state.kind === 'error' ? state : null;
  const deletingSection = document.sections.find((section) => section.key === deleting) ?? null;

  return (
    <div className={styles.editor}>
      <div className={styles.toolbar} role="region" aria-label="規程工具列">
        <div className={styles.publicBox}>
          <label className={styles.publicSwitch}>
            <Switch tone="accent" checked={isPublic} disabled={publicPending} onChange={onSwitch} />
            <span>
              <strong>{isPublic ? '規程已公開' : '規程未公開'}</strong>
              <span className={styles.muted}>{isPublic ? '（報名期間就看得到）' : '（僅主辦端看得到）'}</span>
            </span>
          </label>
          {showUrl && <div className={styles.publicUrl}>
            <code>{publicPath(publicSlug)}</code>
            <CopyLinkButton slug={publicSlug} label="複製規程公開網址" />
          </div>}
          {publicError && !confirmPublic && <p className={styles.inlineError} role="alert">{publicError}</p>}
        </div>
        <div className={styles.toolbarActions}>
          <Link className={styles.toolLink} href={`/t/${tournamentId}/rules/print`}>
            <Icon name="printer" size={16} />預覽與列印 PDF
          </Link>
          <Button type="button" variant="secondary" size="sm" iconLeft="copy" onClick={() => setCopyOpen(true)}>從上一場複製</Button>
          <span className={styles.saveStatus} aria-live="polite"><span key={saving ? 'saving' : dirty ? 'dirty' : state.kind} className={!saving && !dirty && state.kind === 'saved' ? feedback.saved : undefined}>
            {saving ? '儲存中…' : dirty ? '尚未儲存' : state.kind === 'saved' ? '已儲存' : ''}
          </span></span>
          <Button type="button" variant="primary" size="sm" iconLeft="save" loading={saving}
            disabled={saving || overLimit || conflict || (!dirty && revision !== null)} onClick={submit}>
            儲存
          </Button>
        </div>
      </div>

      {isPublic && <Callout tone="info" title="規程已公開"
        body="修改賽事設定、組別、賽制也會立刻反映在公開的規程。" />}
      {overLimit && <Callout tone="danger" title="規程總長已達上限"
        body={`請縮短部分章節的文字（整份規程最多約 ${Math.floor(RULES_LIMITS.maxTotalBytes / 1024)} KB）。`} />}
      {saveError && <Callout tone="danger" title="無法儲存"
        body={<>
          <span>{saveError.message}</span>
          {saveError.clipboard === 'copied' && <span className={styles.block}>草稿文字已複製到剪貼簿。</span>}
          {saveError.clipboard === 'failed' && <span className={styles.block}>無法自動複製到剪貼簿，請先手動複製要保留的文字再重新整理。</span>}
        </>} />}

      <div className={styles.layout}>
        <nav className={styles.toc} aria-label="章節目錄">
          <button type="button" className={styles.tocToggle} aria-expanded={tocOpen} aria-controls="rules-toc-list"
            onClick={() => setTocOpen((open) => !open)}>
            <Icon name="list-ordered" size={16} />章節目錄（{document.sections.length} 章）
            <Icon name={tocOpen ? 'chevron-up' : 'chevron-down'} size={16} />
          </button>
          <ol id="rules-toc-list" className={styles.tocList} data-open={tocOpen}>
            {document.sections.map((section, index) => {
              const marker = tocMarker(section, auto, numbers.get(section.key));
              const label = chapterLabel(section);
              const insert = index === overIndex && dragIndex >= 0 ? (dragIndex > index ? 'before' : 'after') : undefined;
              return (
                <li key={section.key} data-toc-key={section.key} data-insert={insert} data-hidden={section.hidden}
                  data-dragging={drag?.key === section.key} className={styles.tocRow}>
                  <button type="button" className={styles.handle} data-handle={section.key}
                    aria-label={`移動「${label}」，目前第 ${index + 1} 章，共 ${document.sections.length} 章`}
                    title="拖曳或按方向鍵調整順序"
                    onPointerDown={(event) => onPointerDown(event, section.key)} onPointerMove={onPointerMove}
                    onPointerUp={onPointerUp} onPointerCancel={() => setDrag(null)}
                    onKeyDown={(event) => onHandleKey(event, section.key, index)}>
                    <Icon name="grip-vertical" size={16} />
                  </button>
                  <a className={styles.tocLink} href={`#rules-${section.key}`} onClick={() => setTocOpen(false)}>
                    <span className={styles.tocNo}>{marker.text}</span>
                    <span className={styles.tocTitle}>{label}</span>
                    {marker.note && <span className={styles.tocNote}>{marker.note}</span>}
                  </a>
                  <button type="button" className={styles.eye} aria-pressed={section.hidden}
                    aria-label={`隱藏「${label}」`}
                    title={section.hidden ? '目前隱藏，按一下顯示' : '按一下隱藏'}
                    onClick={() => toggleHidden(section)}>
                    <Icon name={section.hidden ? 'eye-off' : 'eye'} size={16} />
                  </button>
                </li>
              );
            })}
          </ol>
          <p className={styles.live} role="status" aria-live="polite">{announcement}</p>
        </nav>

        <div className={styles.chapters}>
          {document.sections.map((section, index) => {
            const entry = numbers.get(section.key);
            const builtin = isBuiltinKey(section.key);
            const label = chapterLabel(section);
            const target = builtin ? AUTO_TARGETS[section.key as BuiltinKey] : undefined;
            const block = builtin ? auto[section.key as BuiltinKey] : null;
            const empty = !section.hidden && isEmptyBuiltinChapter(section, auto);
            const length = codePointLength(section.body);
            const tooLong = length > RULES_LIMITS.maxBodyLength;
            const titleId = `rules-title-${section.key}`;
            const bodyId = `rules-body-${section.key}`;
            const copiedNote = (section.key === 'registration' && registrationCopied) || (section.key === 'awards' && awardCopied);
            const cardError = errorKey === section.key && saveError ? saveError.message : null;
            return (
              <section key={section.key} id={`rules-${section.key}`} className={styles.card} data-hidden={section.hidden}
                aria-labelledby={titleId}>
                <header className={styles.cardHead}>
                  <span className={styles.no} aria-hidden="true">
                    {section.hidden || empty ? '—' : entry?.no ? `${entry.no}、` : '附件'}
                  </span>
                  <label className={styles.srOnly} htmlFor={titleId}>第 {index + 1} 章標題</label>
                  <input id={titleId} data-title={section.key} className={styles.titleInput}
                    value={section.title ?? (builtin ? DEFAULT_SECTION_TITLES[section.key as BuiltinKey] : '')}
                    placeholder={builtin ? DEFAULT_SECTION_TITLES[section.key as BuiltinKey] : '自訂章節標題（以「附件」開頭不編號、另起一頁）'}
                    maxLength={RULES_LIMITS.maxTitleLength * 2}
                    aria-invalid={cardError !== null && saveError?.field === 'title'}
                    onChange={(event) => { const value = event.currentTarget.value; edit((current) => setSectionTitle(current, section.key, value)); }} />
                  <div className={styles.cardActions}>
                    {builtin && hasCustomTitle(section) && <Button type="button" variant="ghost" size="sm" iconLeft="rotate-ccw"
                      onClick={() => edit((current) => restoreDefaultTitle(current, section.key))}>恢復預設標題</Button>}
                    <IconButton type="button" variant="ghost" size="sm" icon={section.hidden ? 'eye-off' : 'eye'}
                      aria-pressed={section.hidden} aria-label={`隱藏「${label}」`}
                      onClick={() => toggleHidden(section)} />
                    {!builtin && <IconButton type="button" variant="ghost" size="sm" icon="trash-2"
                      aria-label={`刪除「${label}」`} onClick={() => requestDelete(section)} />}
                    <span className={styles.mobileMove}>
                      <IconButton type="button" variant="ghost" size="sm" icon="chevron-up" data-move-up={section.key}
                        disabled={index === 0} aria-label={`把「${label}」上移`}
                        onClick={() => move(section.key, index - 1, 'move-up')} />
                      <IconButton type="button" variant="ghost" size="sm" icon="chevron-down" data-move-down={section.key}
                        disabled={index === document.sections.length - 1} aria-label={`把「${label}」下移`}
                        onClick={() => move(section.key, index + 1, 'move-down')} />
                    </span>
                  </div>
                </header>

                {section.hidden && <p className={styles.hiddenNote}>
                  <Icon name="eye-off" size={14} />不會出現在規程，帶入的資料也不公開
                </p>}

                {empty && <p className={styles.hiddenNote}>
                  <Icon name="info" size={14} />沒有內容，不會顯示在規程（編號自動接續）
                </p>}

                {target && <div className={styles.auto}>
                  <div className={styles.autoHead}>
                    <span className={styles.autoLabel}>系統資料</span>
                    {copiedNote && <span className={styles.copiedNote}>（從上一場複製，儲存後生效）</span>}
                    <Link className={styles.autoLink} href={target.href(tournamentId)}>{`去修改 →`}<span className={styles.srOnly}>（{target.label}）</span></Link>
                  </div>
                  {block === null || block.lines.length === 0
                    ? <p className={styles.autoEmpty}>尚未設定（<Link href={target.href(tournamentId)}>去修改 →</Link>）</p>
                    : <ul className={styles.autoLines}>{block.lines.map((line, n) => <li key={n}>{line}</li>)}</ul>}
                </div>}

                {section.key === 'competition' && tiebreakHint && <p className={styles.hint}>{tiebreakHint}</p>}

                <label className={styles.srOnly} htmlFor={bodyId}>{label}的內容</label>
                <AutoGrowTextarea id={bodyId} data-body={section.key} className={styles.body} value={section.body}
                  placeholder={target ? '補充說明（選填）：系統資料以外要寫的內容' : '輸入這一章的內容（純文字，可換行）'}
                  aria-invalid={tooLong || (cardError !== null && saveError?.field !== 'title')}
                  aria-describedby={`${bodyId}-count`}
                  onChange={(event) => { const value = event.currentTarget.value; edit((current) => setSectionBody(current, section.key, value)); }} />
                <div className={styles.bodyFoot}>
                  {cardError && <span className={styles.inlineError} role="alert">{cardError}</span>}
                  <span id={`${bodyId}-count`} className={styles.counter} data-over={tooLong}>
                    {length}／{RULES_LIMITS.maxBodyLength}
                  </span>
                </div>
              </section>
            );
          })}

          <button type="button" className={styles.addCustom} disabled={!canAddSection(document)} onClick={addCustom}>
            <Icon name="plus" size={18} />新增自訂章節
            {!canAddSection(document) && <span className={styles.muted}>（最多 {RULES_LIMITS.maxSections} 章）</span>}
          </button>
        </div>
      </div>

      <ConfirmDialog variant="sheet" nativeCheckbox level={1} open={confirmPublic} title="公開競賽規程" confirmLabel="公開規程" confirmIcon="globe"
        busy={publicPending} error={publicError} onClose={() => { if (!publicPending) setConfirmPublic(false); }}
        onConfirm={() => setPublic(true)}
        body={<>
          <p>公開後，任何拿到公開網址的人都能看到已儲存的規程，包括：</p>
        </>}
        impacts={publicImpacts}>
        <p className={styles.dialogNote}><strong>不會公開隊伍名單與賽程。</strong>隱藏的章節連同它帶入的資料都不公開；隨時可以取消公開。</p>
      </ConfirmDialog>

      <ConfirmDialog variant="sheet" nativeCheckbox level={1} open={deletingSection !== null} title="刪除自訂章節" confirmLabel="刪除" confirmIcon="trash-2" danger
        onClose={() => setDeleting(null)} onConfirm={confirmDelete}
        body={deletingSection ? `「${chapterLabel(deletingSection)}」和它的文字會從草稿移除，按「儲存」後生效。` : undefined} />

      <CopyFromPreviousDialog open={copyOpen} tournamentId={tournamentId} onClose={() => setCopyOpen(false)} onApply={applyCopy} />
    </div>
  );
}
