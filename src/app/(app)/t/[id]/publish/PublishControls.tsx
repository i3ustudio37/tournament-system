'use client';

import Link from 'next/link';
import { useActionState, useState, type ReactNode } from 'react';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { FlowActionBar } from '@/components/FlowActionBar';
import { StatusBadge } from '@/components/StatusBadge';
import { Badge, Button, ButtonLink, Callout, Icon, StatTile } from '@/ds';
import { divisionStandingsPath } from '@/lib/divisions/routing';
import { introPath } from '@/lib/intro/model';
import { generateScheduleHref } from '@/lib/organizer-flow';
import { publicPath } from '@/lib/tournaments/format';
import type { PublishOverview } from '@/lib/tournaments/publication-overview';
import { isCancelSubmitDisabled, isPublishSubmitDisabled, PUBLIC_DATA_REMINDER } from '@/lib/tournaments/publication-ui';
import { STATUS } from '@/lib/ui/status';

import { SettingsReloadAction } from '../settings/SettingsReloadAction';
import { DivisionPrintButton, PosterPrintButton } from '../printing/OrganizerPrintButtons';
import { useOrganizerFlowContext } from '../OrganizerFlowContext';
import type { FormState } from '../actions';
import type { CancelWriteState, PublishWriteState, SlugWriteState } from './actions';
import { DirectorySetting } from './DirectorySetting';
import { SlugEditor } from './SlugEditor';
import { TournamentShare } from './TournamentShare';
import styles from './publish.module.css';

const STALE_PUBLISH_MESSAGE = '請重新整理後再發布';

const INITIAL_PUBLISH_STATE: PublishWriteState = { error: null, savedAt: null };
const INITIAL_CANCEL_STATE: CancelWriteState = { error: null, savedAt: null };
const prepButtonStyle = { justifyContent: 'flex-start', paddingInline: 14 };

function publishedAtLabel(value: string | null): string | null {
  if (value === null) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  // Keep server and client output identical; Taipei has no DST (UTC+8).
  const taipei = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(taipei.getUTCMonth() + 1)}/${pad(taipei.getUTCDate())} ${pad(taipei.getUTCHours())}:${pad(taipei.getUTCMinutes())}`;
}

/** What the lock does, checked against `publish_locks` (a_published_settings_guard). */
const LOCKED_ITEMS = ['比賽日、休息時段', '場地數量', '組別與分配', '隊伍名單（新增、刪除、種子）', '賽制與階段設定'];
const EDITABLE_ITEMS = ['賽事、組別、階段、場地、隊伍的名稱', '隊伍單位與隊職員姓名', '記分與更正比分', '調整單場時間或場地', '抽瑞士制下一輪、晉級'];

function AudienceStats({ overview, className }: { overview: PublishOverview; className?: string }) {
  const { byeCount = 0 } = overview;
  return <div className={`${styles.stats} ${className ?? ''}`}>
    <StatTile className={styles.tile} label="組別" value={overview.divisionCount} />
    <StatTile className={styles.tile} label={byeCount > 0 ? '需出賽' : '場次'} value={overview.playableMatchCount}
      unit={byeCount > 0 ? '場' : undefined} />
    <StatTile className={styles.tile} label="日期" value={<span className={styles.dateValue}>{overview.eventDateLabel || '日期未定'}</span>} />
  </div>;
}

function PublishCard({ title, indicator, children }: {
  title: string;
  indicator?: ReactNode;
  children: ReactNode;
}) {
  return <section className={styles.section} aria-label={title}>
    <header className={styles.sectionHeading}><h2>{title}</h2>{indicator}</header>
    {children}
  </section>;
}

export function PublishControls({ tournamentId, tournamentName, overview, listedInDirectory, introPublic, publish, cancel, renameSlug, saveDirectory }: {
  tournamentId: string;
  tournamentName: string;
  overview: PublishOverview;
  listedInDirectory: boolean | null;
  introPublic?: boolean | null;
  publish: (state: PublishWriteState, data: FormData) => Promise<PublishWriteState>;
  cancel: (state: CancelWriteState, data: FormData) => Promise<CancelWriteState>;
  renameSlug: (state: SlugWriteState, data: FormData) => Promise<SlugWriteState>;
  saveDirectory: (state: FormState, data: FormData) => Promise<FormState>;
}) {
  const flowContext = useOrganizerFlowContext();
  const [publishState, publishAction, publishing] = useActionState(publish, INITIAL_PUBLISH_STATE);
  const [cancelState, cancelAction, cancelling] = useActionState(cancel, INITIAL_CANCEL_STATE);
  const [activeDialog, setActiveDialog] = useState<'publish' | 'cancel' | null>(null);
  const [publishAttempted, setPublishAttempted] = useState(false);
  const [cancelAttempted, setCancelAttempted] = useState(false);
  const publishSuccess = publishState.savedAt !== null && publishState.error === null;
  const cancelSuccess = cancelState.savedAt !== null && cancelState.error === null;
  const stale = publishAttempted && publishState.error === '賽程已變更，請重新整理後再發布。';
  const publishReady = overview.checklist.ready && overview.conflictCount === 0 && !stale;
  const warningPreview = publishAttempted && publishState.status === 'needs_confirmation' ? publishState : null;
  const passed = overview.checklist.items.filter(item => item.ready).length;
  const base = `/t/${tournamentId}`;
  const scheduleHref = generateScheduleHref(tournamentId, null, 'table');
  const publishedAt = publishedAtLabel(overview.publishedAt);
  const { byeCount = 0 } = overview;
  const clearSummary = `全部 ${overview.matchCount} 場賽程${byeCount > 0 ? `（含輪空 ${byeCount} 場）` : ''}，其中 ${overview.scoredMatchCount} 場有比分`;
  const firstDivisionId = overview.divisions[0]?.id ?? flowContext?.snapshot.divisions[0]?.id ?? null;
  const standingsHref = firstDivisionId ? divisionStandingsPath(tournamentId, firstDivisionId) : `${base}/standings`;
  const publicLinks = <>
    <ButtonLink href={overview.isPublished ? publicPath(overview.publicSlug) : `${base}/public`}
      target="_blank" rel="noopener noreferrer" variant="secondary" iconRight="external-link" iconSize={16} nativeLink>公開頁</ButtonLink>
    <ButtonLink href={overview.isPublished ? introPath(overview.publicSlug) : `${base}/intro/preview`}
      target="_blank" rel="noopener noreferrer" variant="secondary" iconRight="external-link" iconSize={16} nativeLink>賽事介紹頁</ButtonLink>
  </>;
  const directory = listedInDirectory === null ? null : <DirectorySetting key={String(listedInDirectory)}
    id={tournamentId} listed={listedInDirectory} isPublished={overview.isPublished} save={saveDirectory} />;
  const slugEditor = <SlugEditor tournamentId={tournamentId} slug={overview.publicSlug}
    isPublished={overview.isPublished} introPublic={introPublic} saveAction={renameSlug} />;

  function openDialog(dialog: 'publish' | 'cancel') {
    if (dialog === 'publish') setPublishAttempted(false);
    else setCancelAttempted(false);
    setActiveDialog(dialog);
  }

  return <main className={styles.content} data-publish-page={overview.isPublished ? 'published' : 'draft'}>
    <div className={styles.heading}>
      <div>
        <div className={styles.titleRow}><h1>發布</h1>{overview.isPublished && <StatusBadge semanticColor status="lifecycle.pub" />}</div>
        {overview.isPublished && <p>{publishedAt ? `${publishedAt} 發布 · ` : ''}公開頁上線中</p>}
      </div>
      {overview.isPublished ? (
        <div className={styles.headingActions}>
          <Link href={standingsHref} className={styles.secondaryLink}>
            <Icon name="trophy" size={16} />排名
          </Link>
          <Link href={`/board/${tournamentId}`} className={styles.boardLink}><Icon name="layout-dashboard" size={16} />前往主控板</Link>
        </div>
      ) : <Badge tone="neutral" size="md">未完成 · 尚未發布</Badge>}
    </div>
    {publishing && <Callout tone="info" title="發布中…" body="正在發布賽事，請勿關閉頁面。" />}
    {cancelling && <Callout tone="warning" title="取消中…" body="正在下架公開頁並清除賽程與比分，請勿關閉頁面。" />}
    {publishAttempted && publishState.error && !stale && !overview.isPublished && <Callout tone="danger" title="無法發布" body={publishState.error} />}
    {cancelAttempted && cancelState.error && overview.isPublished && <Callout tone="danger" title="無法取消" body={cancelState.error} />}
    {publishSuccess && overview.isPublished && <Callout tone="success" title="已發布" body="公開頁已開放觀眾瀏覽，記分已開放。" />}
    {cancelSuccess && !overview.isPublished && <Callout tone="success" title="已取消賽事"
      body={cancelState.clearedMatchCount !== undefined && cancelState.scoredMatchCount !== undefined
        ? `已清除 ${cancelState.clearedMatchCount} 場，其中 ${cancelState.scoredMatchCount} 場有比分。公開頁已下架。日期、場地、組別、隊伍、階段都已保留。`
        : '公開頁已下架，賽程與比分已清除。日期、場地、組別、隊伍、階段都已保留。'}
      action={<Link href={`${base}?step=generate`}>前往產生賽程</Link>} />}

    {overview.isPublished ? <>
      <div className={`${styles.twoColumns} ${styles.shareColumns}`}>
        <PublishCard title="分享給隊伍與觀眾">
          <div className={styles.sectionBody}>
            <TournamentShare name={tournamentName} slug={overview.publicSlug} codeAction={slugEditor}>
              {directory}
              <div className={styles.publicLinks}>{publicLinks}</div>
            </TournamentShare>
          </div>
        </PublishCard>
        <PublishCard title="賽前準備">
          <ul className={`${styles.sectionBody} ${styles.prepList}`}>
            <li><DivisionPrintButton tournamentId={tournamentId} kind="schedule" preparation variant="secondary" block
              className={styles.prepButton} style={prepButtonStyle}>列印賽程表</DivisionPrintButton></li>
            <li><DivisionPrintButton tournamentId={tournamentId} kind="bracket" preparation variant="secondary" block
              className={styles.prepButton} style={prepButtonStyle} iconLeft="network">列印賽程圖</DivisionPrintButton></li>
            <li><DivisionPrintButton tournamentId={tournamentId} kind="roster" preparation variant="secondary" block
              className={styles.prepButton} style={prepButtonStyle} iconLeft="users">列印隊伍名單</DivisionPrintButton></li>
            <li className={styles.posterRow}>
              <div>
                <PosterPrintButton tournamentId={tournamentId} className={styles.prepButton} style={prepButtonStyle} />
              </div>
              <ButtonLink href={`${base}/publish/poster`} variant="secondary" block iconLeft="eye"
                className={styles.prepButton} style={{ flexDirection: 'column', gap: 'var(--space-1)', padding: 0 }}>預覽</ButtonLink>
            </li>
          </ul>
        </PublishCard>
      </div>
      <section className={styles.cancelSection} aria-label="取消賽事">
        <div><h2>取消賽事</h2><p>公開頁下架；清除{clearSummary}；保留日期、場地、組別、隊伍、階段。無法復原。</p></div>
        <Button type="button" variant="danger" iconLeft="circle-x" disabled={cancelling} onClick={() => openDialog('cancel')}>取消賽事</Button>
      </section>
    </> : <>
      <PublishCard title="分享給隊伍與觀眾">
        <div className={`${styles.sectionBody} ${styles.draftShare}`}>
          <div className={styles.directory}><span className={styles.label}>賽事代碼</span>
            <div className={styles.codeRow}><code>{overview.publicSlug}</code>{slugEditor}</div>
          </div>
          {directory}
        </div>
      </PublishCard>
      <PublishCard title="發布前檢查" indicator={
        <Badge tone={passed === overview.checklist.total ? 'success' : 'danger'} variant="soft" size="md">
          {passed}／{overview.checklist.total} 通過
        </Badge>
      }>
        <ul className={styles.checkList}>
          {overview.checklist.items.map(item => {
            const status = STATUS[item.ready ? 'pass' : 'fail'];
            return <li key={item.key} className={styles.checkRow}>
              <div><strong>{item.key === 'generate-check' ? '賽程排得進' : item.label}</strong>
                <Badge tone={status.tone} variant="soft" size="md">
                  <Icon name={status.icon} size={12} />{status.label}
                </Badge>
              </div>
              {item.key === 'roster-schedule' && !item.ready
                ? <Callout tone="warning" body={item.detail} />
                : <span>{item.detail}</span>}
              <Link href={item.href} className={styles.checkLink}>{item.ready ? '回賽程' : item.linkLabel}
                <Icon name="arrow-up-right" size={14} />
              </Link>
            </li>;
          })}
        </ul>
      </PublishCard>
      {!publishReady && <Callout role={stale ? 'alert' : undefined} tone={overview.conflictCount > 0 ? 'danger' : 'warning'}
        title={<span id="publish-blocked-reason">{stale ? STALE_PUBLISH_MESSAGE : overview.conflictCount > 0 ? '有排程衝突，尚無法發布' : overview.matchCount === 0 ? '尚無賽程' : '發布前檢查尚未全部通過'}</span>}
        body={stale ? undefined : <>
          <p>{overview.conflictCount > 0 ? `有 ${overview.conflictCount} 個排程衝突，請先到「賽程表」調整。` : '請先完成所有發布前檢查項目，再發布賽事。'}</p>
          {overview.warnings?.length ? <ul>{overview.warnings.map(({ message }, index) => <li key={`${index}-${message}`}>{message}</li>)}</ul> : null}
        </>}
        action={stale ? <SettingsReloadAction /> : overview.conflictCount > 0 ? <Link href={scheduleHref}>前往賽程表</Link>
          : overview.matchCount === 0 ? <Link href={`${base}?step=generate`}>前往產生賽程</Link> : undefined} />}
      <div className={styles.twoColumns}>
        <PublishCard title="觀眾會看到" indicator={<Badge tone="neutral" size="md">未發布</Badge>}>
          <div className={`${styles.sectionBody} ${styles.audience}`}>
            <Callout tone="info" title="公開資料提醒" body={PUBLIC_DATA_REMINDER} />
            <div className={styles.publicLinks}>{publicLinks}</div>
          </div>
        </PublishCard>
        <PublishCard title="發布後">
          <div className={`${styles.sectionBody} ${styles.lockColumns}`}>
            <div>
              <h3><Icon name="lock" size={16} />會鎖住</h3>
              <ul>{LOCKED_ITEMS.map(item => <li key={item}>{item}</li>)}</ul>
            </div>
            <div>
              <h3><Icon name="pencil" size={16} />之後仍可改</h3>
              <ul>{EDITABLE_ITEMS.map(item => <li key={item}>{item}</li>)}</ul>
            </div>
            <p className={styles.lockNote}>要改鎖住的設定，必須取消賽事並清除賽程與比分。</p>
          </div>
        </PublishCard>
      </div>
      <FlowActionBar label="發布操作" tone={publishReady ? 'saved' : 'pending'}
        status={stale ? STALE_PUBLISH_MESSAGE : publishReady ? '檢查全部通過，可以發布' : '發布前檢查尚未全部通過'}
        actions={<>{publicLinks}<Button type="button" variant="primary" iconLeft="globe" iconSize={16} style={{ boxShadow: 'none' }}
          loading={publishing} disabled={!publishReady || publishing}
          aria-describedby={publishReady ? undefined : 'publish-blocked-reason'} onClick={() => openDialog('publish')}>
          {publishing ? '發布中…' : '發布賽事'}
        </Button></>} />
    </>}

    <form action={publishAction} className={styles.dialogForm} onSubmit={event => {
      const confirmed = new FormData(event.currentTarget).get('confirmed') === 'yes';
      if (overview.isPublished || isPublishSubmitDisabled(confirmed, publishReady, publishing)) { event.preventDefault(); return; }
      setPublishAttempted(true);
    }}>
      <input type="hidden" name="tournamentId" value={tournamentId} />
      {warningPreview && <>
        <input type="hidden" name="warningKey" value={warningPreview.warningKey} />
        <input type="hidden" name="warningRevision" value={warningPreview.revision} />
      </>}
      <ConfirmDialog resetKey={warningPreview?.warningKey} variant="sheet" nativeCheckbox open={activeDialog === 'publish' && !overview.isPublished && (publishReady || publishing)} level={2} title="發布賽事"
        body={<><p className={styles.dialogSummary}>發布「{tournamentName}」</p><AudienceStats overview={overview} /></>}
        impacts={['公開頁立即開放觀眾瀏覽', '開放記分', '鎖定結構設定；名稱類文字仍可修改']}
        checkLabel={warningPreview ? '我已確認以上情況，仍要發布' : '我了解發布後結構設定會鎖定'}
        confirmType="submit" confirmLabel="發布賽事" confirmIcon="globe"
        busy={publishing} error={publishAttempted ? publishState.error : null} onClose={() => setActiveDialog(null)}>
        {warningPreview?.warnings && <ul>{warningPreview.warnings.map(({ message }, index) => <li key={`${index}-${message}`}>{message}</li>)}</ul>}
      </ConfirmDialog>
    </form>
    <form action={cancelAction} className={`${styles.dialogForm} ${styles.cancelDialog}`} onSubmit={event => {
      const entered = new FormData(event.currentTarget).get('confirmName');
      if (!overview.isPublished || isCancelSubmitDisabled(tournamentName, typeof entered === 'string' ? entered : '', cancelling)) { event.preventDefault(); return; }
      setCancelAttempted(true);
    }}>
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <ConfirmDialog variant="sheet" nativeCheckbox open={activeDialog === 'cancel' && overview.isPublished} level={4} title="取消賽事"
        expectedName={tournamentName} compareName={(entered, expected) => !isCancelSubmitDisabled(expected, entered)}
        body="取消後需重新產生賽程並再次發布。重新產生後，分組與對戰可能和原本不同。"
        impacts={['公開頁立即下架', `清除：${clearSummary}`, '保留：日期、場地、組別、隊伍、階段', '無法復原']}
        confirmType="submit" confirmLabel="取消賽事" confirmIcon="circle-x" cancelLabel="返回" danger
        busy={cancelling} error={cancelAttempted ? cancelState.error : null} onClose={() => setActiveDialog(null)} />
    </form>
  </main>;
}
