'use client';

import {
  createContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode,
} from 'react';

/** The editor owns the view and consent. Its draft and write result can outlive the view. */
export class DivisionDraftStore<T> {
  private listeners = new Set<() => void>();
  private owner: string | null = null;
  private work: Promise<void> | null = null;
  private cancel: (() => void) | null = null;

  getOwner() { return this.owner; }
  getWork() { return this.work; }
  attachOwner(owner: string) {
    this.owner = owner;
    return () => { if (this.owner === owner) this.owner = null; };
  }
  startWork(drain: () => Promise<void>, cancel: () => void) {
    this.cancel = cancel;
    this.work ??= Promise.resolve().then(drain);
    return this.work;
  }
  finishWork() {
    this.work = null;
    this.cancel = null;
  }
  cancelQueued() { this.cancel?.(); }

  constructor(private state: T) {}

  get = () => this.state;

  set = (value: T) => {
    if (Object.is(value, this.state)) return;
    this.state = value;
    this.listeners.forEach((listener) => listener());
  };

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
}

export class DivisionDraftRegistry {
  private drafts = new Map<string, {
    store: DivisionDraftStore<unknown>;
    retained: () => boolean;
    unsubscribe: () => void;
  }>();
  private onChange: (() => void) | null = null;
  private board: unknown = null;

  boardSession<T>(create: () => T): T {
    return this.board as T | null ?? create();
  }

  attachBoard<T>(session: T) {
    this.board = session;
  }

  find<T>(key: string, restoreSettled?: (state: T) => boolean): DivisionDraftStore<T> | undefined {
    const entry = this.drafts.get(key);
    if (!entry) return;
    const store = entry.store as DivisionDraftStore<T>;
    if (entry.retained() || restoreSettled?.(store.get())) return store;
  }

  register<T>(key: string, store: DivisionDraftStore<T>, retained: () => boolean) {
    const previous = this.drafts.get(key);
    const entry = store as DivisionDraftStore<unknown>;
    if (previous?.store === entry) {
      previous.retained = retained;
      return;
    }
    previous?.unsubscribe();
    this.drafts.set(key, {
      store: entry, retained, unsubscribe: store.subscribe(() => this.onChange?.()),
    });
    this.onChange?.();
  }

  deleteDivision(divisionId: string) {
    for (const field of ['name', 'details', 'allocation']) {
      const key = `${divisionId}:${field}`;
      this.drafts.get(key)?.unsubscribe();
      this.drafts.delete(key);
    }
    this.onChange?.();
  }

  inactiveDrafts() {
    return [...this.drafts.values()]
      .filter(({ store, retained }) => store.getOwner() === null && retained())
      .map(({ store }) => store.getWork());
  }

  cancelQueued() {
    for (const { store } of this.drafts.values()) store.cancelQueued();
  }

  attachUnload() {
    let attached = false;
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    const sync = () => {
      const dirty = [...this.drafts.values()].some((entry) => entry.retained());
      if (dirty === attached) return;
      attached = dirty;
      if (dirty) window.addEventListener('beforeunload', unload);
      else window.removeEventListener('beforeunload', unload);
    };
    this.onChange = sync;
    sync();
    return () => {
      this.onChange = null;
      window.removeEventListener('beforeunload', unload);
    };
  }
}

export const DivisionDraftContext = createContext<DivisionDraftRegistry | null>(null);

export function DivisionDraftScope({ children }: { children: ReactNode }) {
  const [registry] = useState(() => new DivisionDraftRegistry());
  useLayoutEffect(() => registry.attachUnload(), [registry]);
  return <DivisionDraftContext.Provider value={registry}>{children}</DivisionDraftContext.Provider>;
}

export function useDivisionDraftState<T>(
  registry: DivisionDraftRegistry,
  key: string,
  owner: string,
  initial: () => T,
  retained: (state: T) => boolean,
  restoreSettled?: (state: T) => boolean,
) {
  const [store] = useState(() => registry.find(key, restoreSettled) ?? new DivisionDraftStore(initial()));
  const state = useSyncExternalStore(store.subscribe, store.get, store.get);
  useLayoutEffect(() => {
    registry.register(key, store, () => retained(store.get()));
  }, [key, registry, retained, store]);
  useLayoutEffect(() => store.attachOwner(owner), [owner, store]);
  return { state, store };
}

export type DivisionDraftStatus = 'clean' | 'ready' | 'submitted' | 'blocked';

export interface DivisionEditorNavigation {
  read: () => { status: DivisionDraftStatus; work: Promise<void>[] };
  flush: () => void;
  reportBlocked: () => void;
  dismissConfirmation: () => void;
}

export function divisionNavigationLink(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
  if (!link || (link.target && link.target.toLowerCase() !== '_self') || link.hasAttribute('download')) return null;
  const destination = new URL(link.href, window.location.href);
  if (destination.origin !== window.location.origin || !/^https?:$/.test(destination.protocol)
    || (destination.pathname === window.location.pathname && destination.search === window.location.search)) return null;
  return { link, href: destination.pathname + destination.search + destination.hash };
}
