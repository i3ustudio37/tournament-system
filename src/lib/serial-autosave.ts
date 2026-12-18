/** Serial, coalescing saves. Tokens advance only after this editor's acknowledged write. */
type SaveBlock = 'conflict' | 'confirmation';

export type SaveResult<T, Token> =
  | { ok: true; token: Token; value?: T; notice?: string | null }
  | { ok: false; canceled: true }
  | { ok: false; error: string; block?: SaveBlock };

export interface AutosaveSnapshot<T> {
  value: T;
  dirty: boolean;
  phase: 'idle' | 'draft' | 'saving' | 'saved' | 'error';
  error: string | null;
  notice: string | null;
  block: SaveBlock | 'confirmation-dismissed' | null;
}

export class SerialAutosave<T, Token> {
  private snapshot: AutosaveSnapshot<T>;
  private saved: T;
  private token: Token;
  private externalValue: T;
  private externalToken: Token;
  private pendingExternal: { value: T; token: Token } | null = null;
  private busy = false;
  private requested = false;
  private work: Promise<void> | null = null;
  private listeners = new Set<() => void>();

  constructor(value: T, token: Token, private save: (value: T, token: Token) => Promise<SaveResult<T, Token>>, private equal: (a: T, b: T) => boolean = Object.is) {
    this.saved = value;
    this.token = token;
    this.externalValue = value;
    this.externalToken = token;
    this.snapshot = { value, dirty: false, phase: 'idle', error: null, notice: null, block: null };
  }

  setSave(save: (value: T, token: Token) => Promise<SaveResult<T, Token>>) {
    this.save = save;
  }

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<AutosaveSnapshot<T>>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  edit(value: T) {
    const conflict = this.snapshot.block === 'conflict';
    const dirty = conflict || this.busy || !this.equal(value, this.saved);
    this.update({
      value, dirty,
      phase: conflict ? 'error' : this.busy ? 'saving' : dirty ? 'draft' : 'idle',
      error: conflict ? this.snapshot.error : null,
      block: dirty ? this.snapshot.block : null,
      notice: null,
    });
    this.adoptPending();
  }

  discard = () => {
    if (this.busy) return;
    this.requested = false;
    this.update({ value: this.saved, dirty: false, phase: 'idle', error: null, notice: null, block: null });
    this.adoptPending();
  };

  /** Clean editors may adopt a fresh server snapshot. Drafts never borrow its newer token. */
  sync(value: T, token: Token) {
    if (typeof token === 'number' && typeof this.externalToken === 'number' && token < this.externalToken) return;
    if (this.equal(value, this.externalValue) && Object.is(token, this.externalToken)) return;
    this.externalValue = value;
    this.externalToken = token;
    this.pendingExternal = { value, token };
    this.adoptPending();
  }

  cancelQueued = () => { this.requested = false; };

  setConfirmationOpen(open: boolean) {
    if (this.snapshot.dirty && !this.busy && this.snapshot.block !== 'conflict') {
      this.update({ phase: 'draft', block: open ? 'confirmation' : 'confirmation-dismissed' });
    }
  }

  confirm = (): Promise<void> => {
    if (this.snapshot.block !== 'confirmation') return Promise.resolve();
    this.update({ block: null });
    return this.flush();
  };

  private adoptPending() {
    if (!this.pendingExternal || this.busy || this.snapshot.dirty) return;
    const { value, token } = this.pendingExternal;
    this.pendingExternal = null;
    if (typeof token === 'number' && typeof this.token === 'number' && token < this.token) return;
    if (this.equal(value, this.saved) && Object.is(token, this.token)) return;
    this.saved = value;
    this.token = token;
    this.update({ value, phase: 'idle', error: null, notice: null });
  }

  flush = (): Promise<void> => {
    if (this.snapshot.block || !this.snapshot.dirty) return this.work ?? Promise.resolve();
    this.requested = true;
    if (this.work) return this.work;

    let complete!: () => void;
    const work = new Promise<void>((resolve) => { complete = resolve; });
    this.work = work;
    void this.drain().then(complete);
    return work;
  };

  private async drain(): Promise<void> {
    try {
      while (this.requested && this.snapshot.dirty && !this.snapshot.block) {
        this.requested = false;
        this.busy = true;
        const submitted = this.snapshot.value;
        this.update({ phase: 'saving', error: null, notice: null });
        let result: SaveResult<T, Token>;
        try { result = await this.save(submitted, this.token); }
        catch { result = { ok: false, error: '無法確認儲存結果。輸入已保留；請重新整理核對後再修改。' }; }
        this.busy = false;
        if (!result.ok) {
          this.requested = false;
          if ('canceled' in result) {
            const dirty = !this.equal(this.snapshot.value, this.saved);
            this.update({ phase: dirty ? 'draft' : 'idle', dirty });
            this.adoptPending();
          } else {
            this.update({
              phase: result.block === 'confirmation' ? 'draft' : 'error',
              dirty: true, error: result.error, block: result.block ?? null,
            });
          }
          return;
        }
        this.token = result.token;
        this.saved = result.value ?? submitted;
        const unchanged = this.equal(this.snapshot.value, submitted);
        const value = unchanged ? this.saved : this.snapshot.value;
        const dirty = !this.equal(value, this.saved);
        this.update({ value, dirty, phase: dirty ? 'draft' : 'saved', notice: result.notice ?? null });
        this.adoptPending();
      }
    } finally {
      this.requested = false;
      this.work = null;
    }
  }
}
