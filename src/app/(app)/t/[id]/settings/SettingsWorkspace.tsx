'use client';

import { useLayoutEffect, useMemo, useState, useSyncExternalStore, type ComponentProps } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ButtonLink, Callout, Icon } from '@/ds';
import type { Court, EventDay } from '@/lib/divisions/types';
import { currentTiebreakHint, type RulesSourceInput } from '@/lib/rules/derive';
import { createDefaultRulesDocument } from '@/lib/rules/model';
import { EMPTY_REGISTRATION } from '@/lib/rules/organizer-input';
import type { RulesRecord } from '@/lib/rules/records';
import type { OwnerIntro } from '@/lib/intro/model';
import {
  formatCourtsRailSummary,
  formatDaysRailSummary,
  formatRegistrationRailSummary,
  formatRulesRailSummary,
  formatUnitsRailSummary,
  isBasicComplete,
  isCourtsComplete,
  isDaysComplete,
  isRegistrationComplete,
  isRulesComplete,
  isUnitsComplete,
  nextTargetForSettingsSubStep,
  SETTINGS_SUB_STEPS,
  settingsSubStepHref,
  type SettingsSubStepKey,
} from '@/lib/settings-steps';
import type { TournamentUnits } from '@/lib/tournaments/units';
import { SettingsBasicStep, type AutosavePhase } from './SettingsBasicStep';
import { SettingsCourtsStep } from './SettingsCourtsStep';
import { SettingsDaysStep } from './SettingsDaysStep';
import { SettingsRegistrationStep } from './SettingsRegistrationStep';
import { SettingsRulesStep } from './SettingsRulesStep';
import { SettingsIntroStep } from './SettingsIntroStep';
import { SettingsUnitsStep } from './SettingsUnitsStep';
import { SettingsDraftScope } from './SettingsDraftScope';
import { SettingsNavigation, SETTINGS_WAIT_MESSAGE } from './settings-navigation';
import { SettingsNavigationContext } from './useSettingsAutosave';
import feedback from '../../../feedback.module.css';
import styles from './SettingsWorkspace.module.css';

function chapterPublic(record: RulesRecord | null, key: 'registration' | 'awards'): boolean {
  if (record === null || record.publishedAt === null) return false;
  return record.document.sections.find((section) => section.key === key)?.hidden !== true;
}

export interface SettingsWorkspaceProps {
  tournamentId: string;
  activeSub: SettingsSubStepKey;
  revision: number;
  tournamentName: string;
  tournamentVenue: string | null;
  units: TournamentUnits;
  isPublished: boolean;
  publicSlug: string | null;
  days: readonly EventDay[];
  nextDayDate: string | null;
  courts: readonly Court[];
  unstartedMatchCount: number;
  lockedMatchCount?: number;
  rulesState: { ok: true; record: RulesRecord | null } | { ok: false };
  intro?: OwnerIntro | null;
  rulesSource: Omit<RulesSourceInput, 'registration' | 'awardRule'>;
  specimenMode?: boolean;
  specimenCopySources?: ComponentProps<typeof SettingsRulesStep>['specimenCopySources'];
  subHrefBuilder?: (sub: SettingsSubStepKey) => string;
}

export function SettingsWorkspace(props: SettingsWorkspaceProps) {
  return <SettingsDraftScope><SettingsWorkspaceContent {...props} /></SettingsDraftScope>;
}

function SettingsWorkspaceContent({
  tournamentId,
  activeSub,
  revision,
  tournamentName,
  tournamentVenue,
  units,
  isPublished,
  publicSlug,
  days,
  nextDayDate,
  courts,
  unstartedMatchCount,
  lockedMatchCount,
  rulesState,
  intro = null,
  rulesSource,
  specimenMode = false,
  specimenCopySources,
  subHrefBuilder,
}: SettingsWorkspaceProps) {
  const router = useRouter();
  const routeKey = `${tournamentId}:${activeSub}`;
  const search = useSearchParams().toString();
  const navigation = useMemo(() => new SettingsNavigation(routeKey, search), [routeKey, search]);
  const status = useSyncExternalStore(navigation.subscribe, navigation.getSnapshot, navigation.getSnapshot);
  useLayoutEffect(() => navigation.attach(), [navigation]);

  const navigationProps = (href: string, selected = false): Pick<ComponentProps<typeof Link>, 'onNavigate'> & { 'data-settings-navigation': string } => ({
    'data-settings-navigation': '',
    onNavigate: (event) => {
      if (!selected && navigation.request(() => router.push(href))) event.preventDefault();
    },
  });
  const rulesRecord = rulesState.ok ? rulesState.record : null;
  const initialRulesDoc = rulesRecord?.document ?? createDefaultRulesDocument();

  const [saveStatus, setSaveStatus] = useState<{
    sub: SettingsSubStepKey;
    phase: AutosavePhase;
    notice: string | null;
  }>({
    sub: activeSub,
    phase: 'idle',
    notice: null,
  });
  const handleStatusChange = (phase: AutosavePhase, notice?: string | null) => {
    setSaveStatus({ sub: activeSub, phase, notice: notice ?? null });
  };
  const [liveName, setLiveName] = useState(tournamentName);
  const [liveUnits, setLiveUnits] = useState<TournamentUnits>(units);
  const [dayCountOverride, setDayCountOverride] = useState<{ revision: number; count: number } | null>(null);
  const liveDayCount = dayCountOverride?.revision === revision ? dayCountOverride.count : days.length;
  const [liveRegDone, setLiveRegDone] = useState(() =>
    isRegistrationComplete(rulesRecord?.registration ?? null, rulesRecord?.awardRule ?? null),
  );
  const [liveRulesDone, setLiveRulesDone] = useState(() =>
    isRulesComplete(rulesRecord?.document ?? null, rulesRecord?.publishedAt ?? null),
  );

  const basicDone = isBasicComplete(liveName);
  const daysDone = isDaysComplete(liveDayCount);
  const courtsDone = isCourtsComplete(courts.length);
  const unitsDone = isUnitsComplete(liveUnits);

  const doneMap: Record<SettingsSubStepKey, boolean> = {
    basic: basicDone,
    days: daysDone,
    courts: courtsDone,
    units: unitsDone,
    registration: liveRegDone,
    rules: liveRulesDone,
    intro: intro?.public === true,
  };

  const countMap: Partial<Record<SettingsSubStepKey, { count: number; unit: string }>> = {
    days: liveDayCount > 0 ? { count: liveDayCount, unit: '天' } : undefined,
    courts: { count: courts.length, unit: '面' },
  };

  const summaryMap: Record<SettingsSubStepKey, string> = {
    basic: liveName.trim() || '填寫名稱與地點',
    days: formatDaysRailSummary(days),
    courts: formatCourtsRailSummary(courts),
    units: formatUnitsRailSummary(liveUnits),
    registration: formatRegistrationRailSummary(
      rulesRecord?.registration ?? null,
      rulesRecord?.awardRule ?? null,
    ),
    rules: formatRulesRailSummary(rulesRecord?.document ?? null, rulesRecord?.publishedAt ?? null),
    intro: intro?.public ? '公開中' : '未公開',
  };

  const requiredSteps = SETTINGS_SUB_STEPS.filter((item) => item.required);
  const optionalSteps = SETTINGS_SUB_STEPS.filter((item) => !item.required);
  const hrefFor = (sub: SettingsSubStepKey) =>
    subHrefBuilder ? subHrefBuilder(sub) : settingsSubStepHref(tournamentId, sub);
  const nextTargets = nextTargetForSettingsSubStep(tournamentId, activeSub);
  const tiebreakHint = currentTiebreakHint(rulesSource.divisions);

  const renderRailRow = (item: (typeof SETTINGS_SUB_STEPS)[number]) => {
    const selected = item.key === activeSub;
    const done = doneMap[item.key];
    const metric = countMap[item.key];
    const dotClass = done
      ? `${styles.dot} ${styles.dotDone}`
      : item.required
        ? `${styles.dot} ${styles.dotPending}`
        : `${styles.dot} ${styles.dotOptional}`;

    return (
      <Link
        key={item.key}
        href={hrefFor(item.key)}
        {...navigationProps(hrefFor(item.key), selected)}
        aria-current={selected ? 'page' : undefined}
        className={`${styles.railRow} ${selected ? styles.railRowSelected : ''}`}
      >
        <span className={dotClass} aria-hidden="true">
          {done && <Icon name="check" size={14} strokeWidth={3} />}
        </span>
        <span className={styles.railName}>{item.label}</span>
        <span className={styles.railCount}>
          {metric && (
            <>
              {metric.count}{' '}
              <small>{metric.unit}</small>
            </>
          )}
        </span>
        <span className={`${styles.railMeta} ${done ? styles.railMetaFilled : ''}`}>
          {summaryMap[item.key]}
        </span>
      </Link>
    );
  };

  const renderSaveStatus = () => {
    const activeStatus = saveStatus.sub === activeSub ? saveStatus : { phase: 'idle' as const, notice: null };
    const { phase, notice } = status.dirty || status.phase === 'saved' ? status : activeStatus;
    if (status.message && status.message !== SETTINGS_WAIT_MESSAGE) {
      return <><Icon name="alert-circle" size={16} className={styles.saveIconError} /><span>{status.message}</span></>;
    }
    if (status.confirmation) {
      return <><Icon name="circle-dot" size={16} /><span>有修改尚未儲存</span></>;
    }
    if (status.message === SETTINGS_WAIT_MESSAGE) {
      return <><Icon name="loader-circle" size={16} className={feedback.spinner} /><span>{status.message}</span></>;
    }
    if (phase === 'saving') {
      return (
        <>
          <Icon name="loader-circle" size={16} className={feedback.spinner} />
          <span>儲存中…</span>
        </>
      );
    }
    if (phase === 'error') {
      return (
        <>
          <Icon name="alert-circle" size={16} className={styles.saveIconError} />
          <span>尚未儲存，請查看錯誤提示</span>
        </>
      );
    }
    if (phase === 'draft') {
      return (
        <>
          <Icon name="circle-dot" size={16} />
          <span>離開欄位會自動儲存</span>
        </>
      );
    }
    return (
      <>
        <Icon name="check" size={16} className={styles.saveIconSuccess} />
        <span>{notice ? `已自動儲存 · ${notice}` : '已自動儲存'}</span>
      </>
    );
  };

  const primaryHref =
    specimenMode && subHrefBuilder && nextTargets.primary.href.includes('&sub=')
      ? hrefFor(nextTargets.primary.href.split('&sub=')[1] as SettingsSubStepKey)
      : nextTargets.primary.href;

  const secondaryHref =
    nextTargets.secondary && specimenMode && subHrefBuilder && nextTargets.secondary.href.includes('&sub=')
      ? hrefFor(nextTargets.secondary.href.split('&sub=')[1] as SettingsSubStepKey)
      : nextTargets.secondary?.href;

  const workspace = (
    <div className={styles.workspace} data-f6-workspace>
      <nav className={styles.rail} aria-label="賽事設定小步">
        <div className={styles.groupHeader}>必填</div>
        {requiredSteps.map(renderRailRow)}
        <div className={`${styles.groupHeader} ${styles.groupHeaderOpt}`}>選填</div>
        {optionalSteps.map(renderRailRow)}
      </nav>

      <section className={styles.main} aria-label="賽事設定內容">
        {isPublished && (
          <Callout
            tone="info"
            title="設定已鎖定"
            body="賽事已發布：比賽日、休息時段及新增／刪除場地已鎖定；賽事名稱、地點、場地名稱、賽事單位、報名與頒獎及競賽規程仍可修改。"
          />
        )}

        {activeSub === 'basic' && (
          <SettingsBasicStep
            tournamentId={tournamentId}
            initialName={tournamentName}
            initialVenue={tournamentVenue}
            onLiveNameChange={setLiveName}
          />
        )}

        {activeSub === 'days' && (
          <SettingsDaysStep
            tournamentId={tournamentId}
            revision={revision}
            days={days}
            nextDate={nextDayDate}
            isPublished={isPublished}
            unstartedMatchCount={unstartedMatchCount}
            lockedMatchCount={lockedMatchCount}
            specimenMode={specimenMode}
            onStatusChange={handleStatusChange}
            onLiveDayCountChange={(count) => setDayCountOverride({ revision, count })}
          />
        )}

        {activeSub === 'courts' && (
          <SettingsCourtsStep
            tournamentId={tournamentId}
            revision={revision}
            courts={courts}
            isPublished={isPublished}
            unstartedMatchCount={unstartedMatchCount}
            lockedMatchCount={lockedMatchCount}
            specimenMode={specimenMode}
            onStatusChange={handleStatusChange}
          />
        )}

        {activeSub === 'units' && (
          <SettingsUnitsStep
            tournamentId={tournamentId}
            units={units}
            onLiveUnitsChange={setLiveUnits}
          />
        )}

        {activeSub === 'registration' && (
          rulesState.ok ? (
            <SettingsRegistrationStep
              tournamentId={tournamentId}
              revision={rulesRecord?.revision ?? null}
              registration={rulesRecord?.registration ?? null}
              awardRule={rulesRecord?.awardRule ?? null}
              registrationPublic={chapterPublic(rulesRecord, 'registration')}
              awardsPublic={chapterPublic(rulesRecord, 'awards')}
              specimenMode={specimenMode}
              onLiveCompleteChange={setLiveRegDone}
            />
          ) : (
            <div className={styles.content}>
              <div className={styles.pageHeader}>
                <h2>報名與頒獎</h2>
              </div>
              <Callout
                tone="danger"
                title="無法載入報名與頒獎"
                body="請重新整理頁面；若仍無法載入，請稍後再試。"
              />
            </div>
          )
        )}

        {activeSub === 'rules' && (
          rulesState.ok ? (
            <SettingsRulesStep
              tournamentId={tournamentId}
              publicSlug={publicSlug}
              tournamentPublished={isPublished}
              initialDocument={initialRulesDoc}
              initialRevision={rulesRecord?.revision ?? null}
              initialPublishedAt={rulesRecord?.publishedAt ?? null}
              savedRegistration={rulesRecord?.registration ?? EMPTY_REGISTRATION}
              savedAwardRule={rulesRecord?.awardRule ?? null}
              source={rulesSource}
              tiebreakHint={tiebreakHint}
              specimenMode={specimenMode}
              specimenCopySources={specimenCopySources}
              onLiveCompleteChange={setLiveRulesDone}
            />
          ) : (
            <div className={styles.content}>
              <div className={styles.pageHeader}>
                <h2>競賽規程</h2>
              </div>
              <Callout
                tone="danger"
                title="無法載入競賽規程"
                body="請重新整理頁面；若仍無法載入，請稍後再試。"
              />
            </div>
          )
        )}

        {activeSub === 'intro' && <SettingsIntroStep tournamentId={tournamentId} initial={intro} />}

        <div className={styles.bottomBar} data-f6-save-bar>
          <span role="status" aria-live="polite" className={styles.saveIndicator}>
            {renderSaveStatus()}
          </span>

          <div className={styles.bottomActions}>
            {nextTargets.secondary && secondaryHref && (
              <ButtonLink variant="secondary" style={{ gap: 6, paddingInline: 'var(--space-4)' }} href={secondaryHref} className={styles.skipLink} {...navigationProps(secondaryHref)}>
                {activeSub === 'courts'
                  ? `選填：${nextTargets.secondary.label}`
                  : `略過，下一步：${nextTargets.secondary.label}`}
              </ButtonLink>
            )}
            <ButtonLink variant="primary" style={{ border: 0, boxShadow: 'none' }} href={primaryHref} className={styles.nextButton} {...navigationProps(primaryHref)}>
              <span>下一步：{nextTargets.primary.label}</span>
              <Icon name="arrow-right" size={16} />
            </ButtonLink>
          </div>
        </div>
      </section>
    </div>
  );

  return <SettingsNavigationContext.Provider value={navigation}>{workspace}</SettingsNavigationContext.Provider>;
}
