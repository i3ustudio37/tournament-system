'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { Icon, Toast } from '@/ds';
import {
  activeOrganizerStep,
  buildOrganizerFlow,
  legacyOrganizerHref,
  organizerRailScope,
  readOrganizerFlowMemory,
  resolveOrganizerDivision,
  organizerRailCollapsed,
  scheduleViewKind,
  usesScheduleRailMemory,
  stepDotKind,
  stepLineKind,
  writeOrganizerFlowMemory,
  type OrganizerFlowSnapshot,
  type OrganizerFlowStep,
  type OrganizerStepKey,
} from '@/lib/organizer-flow';
import { DivisionRail } from './DivisionRail';
import { OrganizerFlowProvider } from './OrganizerFlowContext';
import { SetupOverviewDrawer } from './SetupOverviewDrawer';
import { DivisionDraftScope } from '@/lib/divisions/draft-scope';
import { SettingsDraftScope } from './settings/SettingsDraftScope';
import styles from './OrganizerFlowShell.module.css';

const RING_RADIUS = 10;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function safeSessionStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function StepRing({ doneCount, totalCount }: { doneCount: number; totalCount: number }) {
  const ratio = totalCount > 0 ? Math.min(1, Math.max(0, doneCount / totalCount)) : 0;
  const dash = (ratio * RING_CIRCUMFERENCE).toFixed(2);
  const circ = RING_CIRCUMFERENCE.toFixed(2);

  return (
    <svg width={24} height={24} viewBox="0 0 24 24" aria-hidden="true">
      <circle
        cx={12}
        cy={12}
        r={RING_RADIUS}
        fill="var(--bg-elevated)"
        stroke="var(--surface-3)"
        strokeWidth={4}
      />
      <circle
        cx={12}
        cy={12}
        r={RING_RADIUS}
        fill="none"
        stroke="var(--accent)"
        strokeWidth={4}
        strokeLinecap="round"
        strokeDasharray={`${dash} ${circ}`}
        transform="rotate(-90 12 12)"
      />
    </svg>
  );
}

export function FlowNavigation({
  steps,
  active,
  onBlocked,
  overviewOpen = false,
  onToggleOverview,
  overviewButtonRef,
}: {
  steps: readonly OrganizerFlowStep[];
  active: OrganizerStepKey | null;
  onBlocked: (reason: string) => void;
  overviewOpen?: boolean;
  onToggleOverview?: () => void;
  overviewButtonRef?: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <div className={styles.stepperBar}>
      <nav className={styles.navigation} aria-label="籌備流程">
        <ol className={styles.stepList}>
          {steps.map((step, index) => {
            const isCurrent = step.key === active;
            const blocked = step.href === null;
            const dotKind = stepDotKind(step, index, steps, active);
            const lineKind = index > 0 ? stepLineKind(steps, index, active) : null;
            const dotClass = dotKind === 'blocked'
              ? styles.dotBlocked
              : dotKind === 'done'
                ? styles.dotDone
                : dotKind === 'partial'
                  ? styles.dotPartial
                  : styles.dotPending;

            const blockedReason = step.blockedReason ?? step.status;
            const blockedLabel = step.status === '尚未新增組別' ? step.status : blockedReason;
            const stateLabel = blocked
              ? blockedLabel
              : dotKind === 'partial' && step.doneCount !== undefined && step.totalCount !== undefined
                ? <><b>{step.doneCount}</b>／{step.totalCount} {step.countUnit ?? '組'}</>
                : step.key === 'publish' && step.completed
                  ? '已發布'
                  : step.completed
                    ? '已完成'
                    : '未開始';

            const body = (
              <>
                <span className={`${styles.dot} ${dotClass}`} aria-hidden="true">
                  {dotKind === 'done' ? (
                    <Icon name="check" size={14} strokeWidth={2} />
                  ) : dotKind === 'partial' ? (
                    <StepRing
                      doneCount={step.doneCount ?? 0}
                      totalCount={step.totalCount ?? 0}
                    />
                  ) : null}
                </span>
                <span className={styles.stepLabel}>{step.label}</span>
                <span className={styles.stepState}>{stateLabel}</span>
              </>
            );

            const targetClass = [
              styles.stepTarget,
              step.completed ? styles.stepDone : '',
              blocked ? styles.stepBlocked : '',
            ].filter(Boolean).join(' ');

            return (
              <li key={step.key} className={styles.stepItem}>
                {lineKind !== null && (
                  <span
                    className={`${styles.line}${
                      lineKind === 'solid'
                        ? ` ${styles.lineDone}`
                        : lineKind === 'dashed'
                          ? ` ${styles.lineDashed}`
                          : ''
                    }`}
                    aria-hidden="true"
                  />
                )}
                {step.href === null ? (
                  <button
                    type="button"
                    className={targetClass}
                    aria-current={isCurrent ? 'step' : undefined}
                    aria-disabled="true"
                    aria-label={`${step.label}：${blockedLabel === blockedReason ? blockedReason : `${blockedLabel}。${blockedReason}`}`}
                    onClick={() => onBlocked(blockedReason)}
                  >
                    {body}
                  </button>
                ) : (
                  <Link
                    className={targetClass}
                    href={step.href}
                    aria-current={isCurrent ? 'step' : undefined}
                  >
                    {body}
                  </Link>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
      {onToggleOverview && (
        <>
          <span className={styles.overviewDivider} aria-hidden="true" />
          <button
            ref={overviewButtonRef}
            type="button"
            className={`${styles.overviewButton}${overviewOpen ? ` ${styles.overviewButtonActive}` : ''}`}
            aria-expanded={overviewOpen}
            onClick={onToggleOverview}
          >
            <Icon name="panels-top-left" size={18} />
            設定總覽
          </button>
        </>
      )}
    </div>
  );
}

const MEMORY_EVENT = 'organizer-flow-memory';

function subscribeFlowMemory(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(MEMORY_EVENT, callback);
  window.addEventListener('resize', callback);
  return () => {
    window.removeEventListener(MEMORY_EVENT, callback);
    window.removeEventListener('resize', callback);
  };
}

function readDivisionMemory(snapshot: OrganizerFlowSnapshot): string | null {
  const mem = readOrganizerFlowMemory(safeSessionStorage(), snapshot.tournamentId);
  return mem.divisionId && snapshot.divisions.some((d) => d.id === mem.divisionId)
    ? mem.divisionId
    : null;
}

function readCollapsedMemory(tournamentId: string, isScheduleOrBracket: boolean): boolean {
  const mem = readOrganizerFlowMemory(safeSessionStorage(), tournamentId);
  const narrow = typeof window !== 'undefined' && window.innerWidth < 1280;
  return organizerRailCollapsed(mem, isScheduleOrBracket, narrow);
}

export function OrganizerFlowShell({
  snapshot,
  children,
  header,
  scheduleConflicts,
  routePrefix,
}: Readonly<{
  snapshot: OrganizerFlowSnapshot;
  children?: ReactNode;
  header?: ReactNode;
  scheduleConflicts?: React.ComponentProps<typeof DivisionRail>['scheduleConflicts'];
  /** Base path for the style-check route that hosts this shell. */
  routePrefix?: string;
}>) {
  const actualPathname = usePathname();
  const pathname = routePrefix && actualPathname.startsWith(routePrefix)
    ? actualPathname.slice(routePrefix.length) : actualPathname;
  const searchParams = useSearchParams();
  const router = useRouter();
  const [hash, setHash] = useState('');
  const [blockedMessage, setBlockedMessage] = useState('');
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [drawerTopOffset, setDrawerTopOffset] = useState(0);
  const chromeRef = useRef<HTMLDivElement>(null);
  const overviewButtonRef = useRef<HTMLButtonElement>(null);

  const location = `${pathname}?${searchParams.toString()}`;
  const lastLocation = useRef(location);

  useEffect(() => {
    if (lastLocation.current === location) return;
    lastLocation.current = location;
    // App Router retains layouts across steps. Refresh the persisted header,
    // flow counts and generation gate even when a different tab made the edit.
    router.refresh();
  }, [location, router]);

  useEffect(() => {
    if (blockedMessage === '') return;
    const timeout = window.setTimeout(() => setBlockedMessage(''), 5000);
    return () => window.clearTimeout(timeout);
  }, [blockedMessage]);

  useEffect(() => {
    const syncHash = () => {
      const currentHash = window.location.hash;
      setHash(currentHash);
      const migrated = legacyOrganizerHref(pathname, currentHash, snapshot.tournamentId);
      // Keep explicit step anchors: checklist links should scroll to their field.
      if (migrated !== null && !searchParams.has('step')) router.replace(migrated, { scroll: false });
    };
    syncHash();
    window.addEventListener('hashchange', syncHash);
    window.addEventListener('popstate', syncHash);
    return () => {
      window.removeEventListener('hashchange', syncHash);
      window.removeEventListener('popstate', syncHash);
    };
  }, [pathname, router, snapshot.tournamentId, searchParams]);

  const queriedDivision = searchParams.get('d');
  const queryStep = searchParams.get('step');
  const resolvedDivision = resolveOrganizerDivision(pathname, queriedDivision, snapshot.divisions);
  const suppliedDivision = queriedDivision !== null || /\/d\/[^/?#]+(?:\/|$)/.test(pathname);
  const railScope = organizerRailScope(pathname, snapshot.tournamentId, queryStep);
  const scheduleView = searchParams.getAll('view');
  const isScheduleOrBracket = usesScheduleRailMemory(railScope, scheduleViewKind(
    scheduleView.length === 1 ? scheduleView[0] : null, resolvedDivision !== null,
  ));

  // Persist explicit URL division into sessionStorage so step switches remember it.
  useEffect(() => {
    if (resolvedDivision !== null) {
      writeOrganizerFlowMemory(safeSessionStorage(), snapshot.tournamentId, { divisionId: resolvedDivision });
    }
  }, [resolvedDivision, snapshot.tournamentId]);

  const rememberedDivisionId = useSyncExternalStore(
    subscribeFlowMemory,
    () => readDivisionMemory(snapshot),
    () => null,
  );
  const railCollapsed = useSyncExternalStore(
    subscribeFlowMemory,
    () => readCollapsedMemory(snapshot.tournamentId, isScheduleOrBracket),
    () => false,
  );

  useEffect(() => {
    if (!overviewOpen) return;
    const measure = () => {
      const rect = chromeRef.current?.getBoundingClientRect();
      setDrawerTopOffset(rect ? Math.max(0, Math.round(rect.bottom)) : 0);
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, { passive: true });
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure);
    };
  }, [overviewOpen]);

  const effectiveDivisionForFlow = resolvedDivision
    ?? (suppliedDivision ? '' : rememberedDivisionId);
  const steps = buildOrganizerFlow(snapshot, effectiveDivisionForFlow);
  const active = activeOrganizerStep(pathname, hash, queryStep);

  const handleToggleRail = () => {
    const next = !railCollapsed;
    const storage = safeSessionStorage();
    const narrow = typeof window !== 'undefined' && window.innerWidth < 1280;
    if (isScheduleOrBracket && narrow) {
      writeOrganizerFlowMemory(storage, snapshot.tournamentId, { narrowScheduleCollapsed: next });
    } else {
      writeOrganizerFlowMemory(storage, snapshot.tournamentId, { collapsed: next });
    }
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(MEMORY_EVENT));
  };

  const handleSelectRailDivision = (divisionId: string | null) => {
    if (divisionId !== null) {
      writeOrganizerFlowMemory(safeSessionStorage(), snapshot.tournamentId, { divisionId });
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(MEMORY_EVENT));
    }
  };

  const handleToggleOverview = () => {
    if (!overviewOpen) {
      const rect = chromeRef.current?.getBoundingClientRect();
      setDrawerTopOffset(rect ? Math.max(0, Math.round(rect.bottom)) : 0);
    }
    setOverviewOpen((prev) => !prev);
  };

  const shell = (
    <OrganizerFlowProvider value={{ snapshot, steps }}>
      <div className={styles.shell}>
        <div ref={chromeRef} className={styles.chrome}>
          {header ? <div className={styles.header}>{header}</div> : null}
          <FlowNavigation
            steps={steps}
            active={active}
            onBlocked={setBlockedMessage}
            overviewOpen={overviewOpen}
            onToggleOverview={handleToggleOverview}
            overviewButtonRef={overviewButtonRef}
          />
        </div>
        <Toast as="p" className={styles.announcement} message={blockedMessage} style={blockedMessage ? undefined : { visibility: 'hidden' }} />

        {railScope !== null ? (
          <div
            className={
              railScope === 'standings'
                ? `${styles.workspace} ${styles.workspaceSplit} ${styles.standingsSplitRow}`
                : railScope === 'teams' || railScope === 'stages'
                ? `${styles.workspace} ${styles.workspaceSplit} ${styles.workspaceSplitRow}`
                : `${styles.workspace} ${styles.workspaceSplit}`
            }
          >
            <DivisionRail
              scope={railScope}
              snapshot={snapshot}
              currentDivisionId={resolvedDivision}
              collapsed={railCollapsed}
              onToggleCollapse={handleToggleRail}
              onSelectDivision={handleSelectRailDivision}
              scheduleConflicts={scheduleConflicts}
            />
            <div className={styles.workspaceMain}>{children}</div>
          </div>
        ) : (
          <div className={styles.workspace}>{children}</div>
        )}

        <SetupOverviewDrawer
          open={overviewOpen}
          onClose={() => setOverviewOpen(false)}
          snapshot={snapshot}
          topOffset={drawerTopOffset}
          returnFocusRef={overviewButtonRef}
        />
      </div>
    </OrganizerFlowProvider>
  );
  return <SettingsDraftScope><DivisionDraftScope key={snapshot.tournamentId}>{shell}</DivisionDraftScope></SettingsDraftScope>;
}
