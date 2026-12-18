import type { AutosaveSnapshot } from '@/lib/serial-autosave';

interface Editor {
  getSnapshot(): AutosaveSnapshot<unknown>;
  subscribe(listener: () => void): () => void;
  flush(): Promise<void>;
  cancelQueued(): void;
}

export const SETTINGS_LEAVE_MESSAGE = '尚有未儲存的修改，請先完成儲存，或重新整理後再離開。';
export const SETTINGS_WAIT_MESSAGE = '儲存中…完成後會前往所選頁面。';

function currentLocation() {
  return window.location.pathname + window.location.search;
}

function ordinaryLink(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
  if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return null;
  return link;
}

export class SettingsNavigation {
  private editors = new Set<Editor>();
  private listeners = new Set<() => void>();
  private snapshot = { dirty: false, phase: 'idle' as AutosaveSnapshot<unknown>['phase'], notice: null as string | null, confirmation: false, message: null as string | null };
  private destination: { go: () => void; submitted: Set<Editor> } | null = null;
  private blocked = false;
  private location: string | null = null;
  private pressedLink: { link: HTMLAnchorElement; deferredBlur?: () => void } | null = null;
  private scheduled = false;

  constructor(readonly scope: string, private readonly search: string) {}

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  register(editor: Editor) {
    this.editors.add(editor);
    const unsubscribe = editor.subscribe(this.changed);
    this.changed();
    return () => {
      unsubscribe();
      this.editors.delete(editor);
      this.changed();
    };
  }

  private changed = () => {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.advance();
      this.publish();
    });
  };

  private drafts() { return [...this.editors].filter((editor) => editor.getSnapshot().dirty); }

  private publish() {
    const rows = [...this.editors].map((editor) => editor.getSnapshot());
    const dirty = rows.some((row) => row.dirty);
    const confirmation = rows.some((row) => row.block === 'confirmation' || row.block === 'confirmation-dismissed');
    const phase = rows.some((row) => row.phase === 'error') ? 'error'
      : rows.some((row) => row.phase === 'saving') ? 'saving'
      : dirty ? 'draft' : rows.some((row) => row.phase === 'saved') ? 'saved' : 'idle';
    const notice = rows.find((row) => row.notice)?.notice ?? null;
    if (!dirty) this.blocked = false;
    const message = this.blocked ? SETTINGS_LEAVE_MESSAGE
      : this.destination && !confirmation ? SETTINGS_WAIT_MESSAGE : null;
    const previous = this.snapshot;
    if (previous.dirty === dirty && previous.phase === phase && previous.notice === notice
      && previous.confirmation === confirmation && previous.message === message) return;
    this.snapshot = { dirty, phase, notice, confirmation, message };
    this.listeners.forEach((listener) => listener());
  }

  isCurrent = () => this.location !== null && this.location === currentLocation()
    && this.search === new URLSearchParams(window.location.search).toString();

  private cancel = () => {
    this.destination = null;
    this.blocked = false;
    this.pressedLink = null;
    this.editors.forEach((editor) => editor.cancelQueued());
    this.changed();
  };

  private advance() {
    const intent = this.destination;
    if (!intent || !this.isCurrent()) return;
    const dirty = this.drafts();
    if (dirty.length === 0) {
      this.destination = null;
      intent.go();
      return;
    }
    if (dirty.some((editor) => {
      const { block, phase } = editor.getSnapshot();
      return phase === 'error' || block === 'confirmation-dismissed';
    })) {
      this.destination = null;
      this.blocked = true;
      return;
    }
    if (dirty.some((editor) => editor.getSnapshot().block === 'confirmation')) return;

    // Wait with any write started by blur before beginning another card.
    // A repeated flush on that editor queues the current input if it changed.
    const saving = dirty.filter((editor) => editor.getSnapshot().phase === 'saving');
    for (const editor of saving) {
      if (intent.submitted.has(editor)) continue;
      intent.submitted.add(editor);
      void editor.flush().then(this.changed);
    }
    if (saving.length > 0) return;

    const next = dirty.find((editor) => !intent.submitted.has(editor));
    if (next) {
      intent.submitted.add(next);
      void next.flush().then(this.changed);
    } else {
      this.destination = null;
      this.blocked = true;
    }
  }

  request(go: () => void): boolean {
    if (!this.isCurrent()) return true;
    if (this.destination) return true;
    if (this.drafts().length === 0) return false;
    this.blocked = false;
    this.destination = { go, submitted: new Set() };
    this.advance();
    this.publish();
    return true;
  }

  // Opening the day dialog on blur would make the link inert before its click.
  // Let an actual link activation initiate the save, or fall back to blur if
  // the pointer press ends without clicking the link.
  deferPointerBlur(action: () => void): boolean {
    if (!this.pressedLink || !this.isCurrent()) return false;
    this.pressedLink.deferredBlur = action;
    return true;
  }

  attach() {
    this.location = currentLocation();
    const unload = (event: BeforeUnloadEvent) => {
      if (this.drafts().length === 0) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const historyChanged = () => { if (!this.isCurrent()) this.cancel(); };
    const pointerDown = (event: PointerEvent) => {
      const link = ordinaryLink(event);
      if (link?.hasAttribute('data-settings-navigation') && link.getAttribute('aria-current') !== 'page') {
        this.pressedLink = { link };
      }
    };
    const pointerEnd = () => {
      const press = this.pressedLink;
      if (!press) return;
      window.setTimeout(() => {
        if (this.pressedLink !== press) return;
        this.pressedLink = null;
        if (this.isCurrent()) press.deferredBlur?.();
      }, 0);
    };
    const handleLink = (event: MouseEvent) => {
      const link = ordinaryLink(event);
      if (!link || !this.isCurrent()) return;
      if (link.hasAttribute('data-settings-navigation')) {
        if (this.pressedLink?.link === link) this.pressedLink = null;
        return;
      }
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname + url.search === currentLocation()) return;
      if (this.drafts().length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      this.blocked = true;
      this.publish();
    };
    document.addEventListener('pointerdown', pointerDown, true);
    document.addEventListener('pointerup', pointerEnd, true);
    document.addEventListener('pointercancel', pointerEnd, true);
    document.addEventListener('click', handleLink, true);
    window.addEventListener('popstate', historyChanged);
    let unloadAttached = false;
    const syncUnload = () => {
      if (this.snapshot.dirty === unloadAttached) return;
      unloadAttached = this.snapshot.dirty;
      if (unloadAttached) window.addEventListener('beforeunload', unload);
      else window.removeEventListener('beforeunload', unload);
    };
    const unsubscribe = this.subscribe(syncUnload);
    syncUnload();
    return () => {
      this.location = null;
      this.cancel();
      unsubscribe();
      document.removeEventListener('pointerdown', pointerDown, true);
      document.removeEventListener('pointerup', pointerEnd, true);
      document.removeEventListener('pointercancel', pointerEnd, true);
      document.removeEventListener('click', handleLink, true);
      window.removeEventListener('popstate', historyChanged);
      window.removeEventListener('beforeunload', unload);
    };
  }
}
