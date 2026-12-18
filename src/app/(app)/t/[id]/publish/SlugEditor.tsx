'use client';

/**
 * 修改 button beside the tournament code, and its dialogs (#410 P2, boards
 * 296–299). Prefilled with the current code; capitals are lowered as typed;
 * every error is one line in the same place under the input. With a public
 * introduction or published scores, 儲存 first asks 「改賽事代碼？」.
 * Success shows nothing: the share area re-renders with the new code.
 *
 * One form wraps both dialogs, and the code travels in a hidden input, so the
 * confirm dialog's submit button sends the value typed in the edit dialog even
 * though that dialog is not rendered while the confirm is up.
 */

import { useActionState, useId, useRef, useState, type KeyboardEvent } from 'react';

import { ProductDialog } from '@/components/ProductDialog';
import { Button, Icon, Input } from '@/ds';
import {
  decideSlugSave,
  hasIllegalSlugCharacter,
  normalizeSlugInput,
  SLUG_ERROR_INVALID,
  SLUG_RULE_HINT,
} from '@/lib/tournaments/slug-rename';

import type { SlugWriteState } from './actions';
import styles from './publish.module.css';

const INITIAL: SlugWriteState = { error: null, savedAt: null };

export function SlugEditor({ tournamentId, slug, isPublished, introPublic = false, saveAction }: {
  tournamentId: string;
  slug: string;
  isPublished: boolean;
  introPublic?: boolean | null;
  saveAction: (state: SlugWriteState, form: FormData) => Promise<SlugWriteState>;
}) {
  const [state, formAction, pending] = useActionState(saveAction, INITIAL);
  // The action state when the dialog opened; `undefined` while closed. Same
  // derivation as TeamDialog: open until a save succeeds after this opening.
  const [openedWith, setOpenedWith] = useState<SlugWriteState | undefined>(undefined);
  const [value, setValue] = useState(slug);
  const [formatError, setFormatError] = useState(false);
  // A server error stays up until the code is edited again.
  const [dismissed, setDismissed] = useState<SlugWriteState | null>(null);
  // The action state when the confirm step was entered; a newer state (the
  // save's result) ends that step.
  const [confirmFor, setConfirmFor] = useState<SlugWriteState | null>(null);
  const submitApproved = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const inputId = useId();
  const messageId = `${inputId}-message`;

  const open = openedWith !== undefined && (state.savedAt === openedWith.savedAt || state.error !== null);
  const confirming = open && confirmFor !== null && confirmFor === state;
  const serverError = open && state !== openedWith && state !== dismissed ? state.error : null;
  const error = formatError || hasIllegalSlugCharacter(value) ? SLUG_ERROR_INVALID : serverError;

  function start() {
    setValue(slug);
    setFormatError(false);
    setConfirmFor(null);
    setOpenedWith(state);
  }

  function close() {
    setConfirmFor(null);
    setOpenedWith(undefined);
  }

  function submit() {
    submitApproved.current = true;
    formRef.current?.requestSubmit();
  }

  function save() {
    if (pending) return;
    const decision = decideSlugSave(value, slug);
    if (decision === 'unchanged') { close(); return; }
    if (decision === 'invalid') { setFormatError(true); return; }
    if (isPublished || introPublic !== false) setConfirmFor(state);
    else submit();
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    save();
  }

  return <>
    <Button type="button" variant="ghost" size="sm" iconLeft="pencil" onClick={start}>修改</Button>
    <form ref={formRef} action={formAction} className={styles.slugForm} onSubmit={event => {
      // Only 儲存 (before publishing) or 改代碼 (after) may send the form.
      if (!submitApproved.current) event.preventDefault();
      submitApproved.current = false;
    }}>
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="slug" value={value} />
      <ProductDialog compactControls surfaceInset="well" open={open && !confirming} pending={pending} onClose={close} width={440}
        title="修改賽事代碼"
        footer={<>
          <Button type="button" variant="secondary" disabled={pending} onClick={close}>取消</Button>
          <Button type="button" variant="primary" loading={pending} onClick={save}>儲存</Button>
        </>}>
        <div className={styles.slugField}>
          <Input id={inputId} aria-label="賽事代碼" value={value} invalid={error !== null}
            autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            aria-invalid={error !== null} aria-describedby={messageId} disabled={pending}
            style={{ fontFamily: 'var(--font-mono)' }}
            onKeyDown={keyDown}
            onChange={event => {
              setValue(normalizeSlugInput(event.currentTarget.value));
              setFormatError(false);
              setDismissed(state);
            }} />
          <div id={messageId}>
            {error !== null && <span className={styles.slugError} role="alert"><Icon name="circle-alert" size={14} />{error}</span>}
            {error !== SLUG_ERROR_INVALID && <span className={styles.slugHint}>{SLUG_RULE_HINT}</span>}
          </div>
        </div>
      </ProductDialog>
      <ProductDialog compactControls surfaceInset="well" open={confirming} pending={pending} onClose={() => setConfirmFor(null)} width={440}
        title="改賽事代碼？"
        footer={<>
          <Button type="button" variant="secondary" disabled={pending} onClick={() => setConfirmFor(null)}>取消</Button>
          <Button type="button" variant="danger" loading={pending} onClick={() => { if (!pending) submit(); }}>改代碼</Button>
        </>}>
        {isPublished && <p className={styles.slugConfirmBody}>舊的連結、印好的 QR 和 App 裡已加入的人，都要改用新代碼。</p>}
        {introPublic !== false && <p className={styles.slugConfirmBody}>
          {introPublic === null ? '若賽事介紹已公開，換碼後請重新下載賽事介紹 QR，並更新已印的宣傳單。'
            : '舊的賽事介紹連結與 QR 將失效。請重新下載賽事介紹 QR，並更新已印的宣傳單。'}
        </p>}
      </ProductDialog>
    </form>
  </>;
}
