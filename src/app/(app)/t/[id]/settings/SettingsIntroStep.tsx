'use client';

import { useContext, useId, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import { Badge, ButtonLink, Callout, Card, IconButton, Switch } from '@/ds';
import { formatIntroMinute, introPhaseLabel, type OwnerIntro } from '@/lib/intro/model';
import { EMPTY_INTRO_CONTENT, type IntroContent } from '@/lib/intro/content';
import { SerialAutosave } from '@/lib/serial-autosave';
import { useIntroShare } from '@/lib/tournaments/use-intro-share';
import { countIntroAssets, saveIntroContent, saveIntroHero, setIntroPublic } from '../intro/actions';
import { HeroEditor } from '../intro/HeroEditor';
import { SettingsDrafts } from './SettingsDraftScope';
import type { SettingsNavigation } from './settings-navigation';
import { SettingsNavigationContext } from './useSettingsAutosave';
import styles from './SettingsWorkspace.module.css';

const IntroEditor = dynamic(() => import('../intro/IntroEditor'), { ssr: false });

const detached = () => false;

class IntroDraft {
  readonly content: SerialAutosave<IntroContent, undefined>;
  private view: { owner: OwnerIntro; assetCount: number | null; switching: boolean; error: string | null };
  private listeners = new Set<() => void>();
  private isCurrent = detached;
  private writeTail = Promise.resolve();
  private toggleWork: Promise<void> | null = null;
  private heroWrites = 0;
  private flushes = 0;
  private autosave: ReturnType<typeof setTimeout> | undefined;
  private recount: ReturnType<typeof setTimeout> | undefined;
  private countGeneration = 0;

  constructor(private readonly tournamentId: string, owner: OwnerIntro) {
    this.view = { owner, assetCount: owner.assetCount ?? null, switching: false, error: null };
    // Content, hero and public status advance the same acknowledged owner revision.
    this.content = new SerialAutosave<IntroContent, undefined>(owner.intro.content ?? EMPTY_INTRO_CONTENT, undefined, (value) => {
      const current = this.isCurrent;
      return this.enqueueWrite(async () => {
        if (!current()) return { ok: false, canceled: true };
        try {
          const { owner } = this.view;
          const result = await saveIntroContent(this.tournamentId, owner.revision, JSON.stringify(value));
          if (!result.ok) return result;
          const hadImages = owner.intro.content?.blocks.some(block => block.type === 'image');
          this.update({ owner: { ...owner, revision: result.revision, intro: { ...owner.intro, content: value } } });
          if (hadImages) this.updateCount();
          return { ok: true, token: undefined };
        } catch { return { ok: false, error: '無法儲存內文，請稍後再試。' }; }
      });
    }, (first, second) => JSON.stringify(first) === JSON.stringify(second));
  }

  getView = () => this.view;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(patch: Partial<IntroDraft['view']>) {
    this.view = { ...this.view, ...patch };
    this.listeners.forEach(listener => listener());
  }

  private get navigationSnapshot() {
    const content = this.content.getSnapshot();
    const writing = this.view.switching || this.heroWrites > 0;
    return {
      ...content,
      dirty: content.dirty || writing,
      phase: (writing || this.flushes > 0) && content.phase !== 'error' ? 'saving' as const : content.phase,
    };
  }

  canRestore(initial: OwnerIntro) {
    return this.navigationSnapshot.dirty || this.view.owner.revision > initial.revision;
  }

  attach(navigation: SettingsNavigation | null) {
    const current = () => this.isCurrent === current && (navigation?.isCurrent() ?? true);
    this.isCurrent = current;
    const unregister = navigation?.register({
      getSnapshot: () => this.navigationSnapshot,
      subscribe: listener => {
        const unsubscribe = this.subscribe(listener);
        const unsubscribeContent = this.content.subscribe(listener);
        return () => { unsubscribe(); unsubscribeContent(); };
      },
      flush: () => this.flushNavigation(current),
      cancelQueued: this.cancelQueued,
    });
    return () => {
      this.isCurrent = detached;
      unregister?.();
      this.cancelQueued();
      clearTimeout(this.recount);
      this.countGeneration++;
    };
  }

  private cancelQueued = () => {
    clearTimeout(this.autosave);
    this.content.cancelQueued();
  };

  private enqueueWrite<T>(write: () => Promise<T>): Promise<T> {
    const next = this.writeTail.then(write);
    this.writeTail = next.then(() => {}, () => {});
    return next;
  }

  private async flushNavigation(current: () => boolean) {
    // The navigation intent stays pending between saves when another edit arrives.
    this.flushes++;
    try {
      while (current() && this.navigationSnapshot.dirty) {
        clearTimeout(this.autosave);
        await this.toggleWork;
        await this.writeTail;
        if (!current() || this.content.getSnapshot().phase === 'error') return;
        if (!this.toggleWork) await this.content.flush();
      }
    } finally {
      this.flushes--;
      if (this.content.getSnapshot().phase === 'error') clearTimeout(this.autosave);
    }
  }

  updateCount = (count?: number) => {
    if (count !== undefined) this.update({ assetCount: count });
    const current = this.isCurrent;
    const generation = ++this.countGeneration;
    clearTimeout(this.recount);
    if (!current()) return;
    const refresh = async (attempt: number) => {
      try {
        const actual = await countIntroAssets(this.tournamentId);
        if (!current() || generation !== this.countGeneration) return;
        if (actual !== null) this.update({ assetCount: actual });
      } catch { /* Keep the last count from the server. */ }
      if (current() && generation === this.countGeneration && attempt < 2) {
        this.recount = setTimeout(() => { void refresh(attempt + 1); }, (attempt + 1) * 1000);
      }
    };
    this.recount = setTimeout(() => { void refresh(0); }, 250);
  };

  private queueSave() {
    clearTimeout(this.autosave);
    if (!this.toggleWork && !this.flushes && this.isCurrent()) this.autosave = setTimeout(this.save, 700);
  }

  edit = (content: IntroContent) => {
    this.content.edit(content);
    this.queueSave();
  };

  save = () => {
    const current = this.isCurrent;
    clearTimeout(this.autosave);
    void this.writeTail.then(() => {
      if (current() && !this.toggleWork) return this.content.flush();
    });
  };

  changePublic(enabled: boolean) {
    if (this.toggleWork) return;
    const current = this.isCurrent;
    const saving = this.content.getSnapshot().phase === 'saving';
    clearTimeout(this.autosave);
    this.toggleWork = this.applyPublic(enabled, current, saving).finally(() => {
      this.toggleWork = null;
      this.update({ switching: false });
      if (this.content.getSnapshot().phase === 'draft') this.queueSave();
    });
    this.update({ switching: true, error: null });
  }

  private async applyPublic(enabled: boolean, current: () => boolean, saving: boolean) {
    try {
      await this.writeTail;
      if (enabled) {
        if (saving && this.content.getSnapshot().phase === 'error') return;
        while (current() && this.content.getSnapshot().dirty) {
          await this.content.flush();
          if (this.content.getSnapshot().phase === 'error') return;
        }
      }
      await this.enqueueWrite(async () => {
        if (!current()) return;
        const { owner } = this.view;
        const result = await setIntroPublic(this.tournamentId, owner.revision, enabled);
        if (result.ok) {
          const { revision, enabled, hideAt, code } = result;
          this.update({ owner: {
            ...owner, revision, enabled, public: enabled,
            intro: {
              ...owner.intro, code: code ?? owner.intro.code, hideAt,
              indexable: enabled && owner.listedInDirectory,
            },
          } });
        } else this.update({ error: result.error });
      });
    } catch {
      this.update({ error: '無法儲存公開設定，請稍後再試。' });
    }
  }

  commitHero = async (assetId: string | null) => {
    const current = this.isCurrent;
    this.heroWrites++;
    this.update({});
    try {
      return await this.enqueueWrite(async () => {
        if (!current()) return '無法儲存主視覺，請稍後再試。';
        const { owner } = this.view;
        const result = await saveIntroHero(this.tournamentId, owner.revision, assetId);
        if (!result.ok) return result.error;
        this.update({ owner: { ...owner, revision: result.revision, intro: { ...owner.intro, heroAssetId: assetId } } });
        this.updateCount();
        return null;
      });
    } catch { return '無法儲存主視覺，請稍後再試。'; }
    finally {
      this.heroWrites--;
      this.update({});
    }
  };
}

export function SettingsIntroStep({ tournamentId, initial }: { tournamentId: string; initial: OwnerIntro | null }) {
  const drafts = useContext(SettingsDrafts);
  const draftKey = `${tournamentId}:intro`;
  const retained = drafts?.get(draftKey) as IntroDraft | undefined;
  const seed = retained && (!initial || retained.canRestore(initial)) ? retained : initial;
  return <div className={styles.content}>
    {seed
      ? <IntroControls key={tournamentId} tournamentId={tournamentId} seed={seed} draftKey={draftKey} drafts={drafts} />
      : <><div className={styles.pageHeader}><h2>落地頁</h2></div>
        <Callout tone="danger" title="無法載入落地頁設定" body="請重新整理頁面。" /></>}
  </div>;
}

function IntroControls({ tournamentId, seed, draftKey, drafts }: {
  tournamentId: string;
  seed: OwnerIntro | IntroDraft;
  draftKey: string;
  drafts: Map<string, unknown> | null;
}) {
  const navigation = useContext(SettingsNavigationContext);
  const [draft] = useState(() => seed instanceof IntroDraft ? seed : new IntroDraft(tournamentId, seed));
  const { owner, assetCount, switching, error } = useSyncExternalStore(draft.subscribe, draft.getView, draft.getView);
  const content = useSyncExternalStore(draft.content.subscribe, draft.content.getSnapshot, draft.content.getSnapshot);
  useLayoutEffect(() => {
    drafts?.set(draftKey, draft);
    return draft.attach(navigation);
  }, [draft, draftKey, drafts, navigation]);

  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const switchLabel = useId();
  const { intro } = owner;
  const share = useIntroShare(intro.code, owner.public);
  const url = share?.url ?? '';
  const hideDate = formatIntroMinute(intro.hideAt)?.split(' ')[0];

  function change(enabled: boolean) {
    setCopyStatus(null);
    draft.changePublic(enabled);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopyStatus('已複製網址');
    } catch {
      setCopyStatus('無法複製網址');
    }
  }

  return <>
    <div className={styles.pageHeader} aria-busy={switching}>
      <h2>落地頁</h2>
      <Switch checked={owner.public} disabled={switching} aria-labelledby={switchLabel} onChange={change} />
      <span id={switchLabel}>公開落地頁</span>
      {owner.public && <Badge tone="success">公開中</Badge>}
      <span className={styles.spacer} />
      <ButtonLink href={`/t/${tournamentId}/intro/preview`} target="_blank" rel="noopener noreferrer"
        variant="secondary" iconRight="external-link" nativeLink>預覽</ButtonLink>
    </div>

    {error && <Callout tone="danger" role="alert" body={error} />}
    {share && <Card padding="var(--space-3)">
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)' }}>
        <span>公開網址</span>
        <a href={url} target="_blank" rel="noopener noreferrer"><code>{url.replace(/^https?:\/\//, '')}</code></a>
        <IconButton icon="copy" size="sm" variant="ghost" aria-label="複製網址" onClick={copy} />
        {copyStatus && <span role="status">{copyStatus}</span>}
        <span className={styles.spacer} />
        {hideDate && <span>{hideDate} 起自動收起</span>}
        <ButtonLink href={share.downloadHref} download={share.downloadName} nativeLink variant="secondary" size="sm">下載 QR code</ButtonLink>
        <ButtonLink href={`/t/${tournamentId}/intro/poster`} variant="secondary" size="sm">列印宣傳單</ButtonLink>
      </div>
    </Card>}

    <HeroEditor intro={intro} tournamentId={tournamentId} assetCount={assetCount} onCount={draft.updateCount} commit={draft.commitHero} />

    <Card padding="var(--space-4)">
      <div className={styles.formGrid}>
        <p>報名狀態　{introPhaseLabel(intro.registration) ?? '未設定報名期間'}</p>
        <div>
          <h3>會帶入的聯絡資料</h3>
          {owner.registrationHidden ? <p>規程已隱藏報名章節，不帶入聯絡資料</p>
            : intro.registration.contacts.length === 0 ? <p>尚未填寫聯絡資料</p>
            : <ul>{intro.registration.contacts.map(({ name, phone, email }, index) =>
              <li key={index}>{[name, phone, email].filter(Boolean).join(' · ')}</li>)}</ul>}
        </div>
        <p>{intro.indexable ? '會被搜尋引擎收錄' : owner.listedInDirectory
          ? '公開後會被搜尋引擎收錄' : '搜尋引擎不會收錄'} · <a href={`/t/${tournamentId}/publish`}>列在賽事列表</a></p>
      </div>
    </Card>
    {content.error && <Callout tone="danger" role="alert" body={content.error} />}
    <IntroEditor tournamentId={tournamentId} content={content.value} assetCount={assetCount}
      status={content.phase === 'draft' ? 'dirty' : content.phase}
      switching={switching} onChange={draft.edit} onSave={draft.save} onCount={draft.updateCount} />
  </>;
}
