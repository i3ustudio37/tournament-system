'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Icon } from '@/ds';
import { AppIdentity } from '@/components/AppIdentity';
import { StatusBadge } from '@/components/StatusBadge';
import { DivisionBoard } from '@/app/(app)/t/[id]/DivisionBoard';
import { FlowNavigation } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import shellStyles from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import type { Court, Division, EventDay } from '@/lib/divisions/types';
import { buildOrganizerFlow, type OrganizerFlowSnapshot } from '@/lib/organizer-flow';
import styles from './DivisionsSpecimen.module.css';

export type DivisionsSpecimenCase = '468' | '469' | '472' | '473';

const TOURNAMENT_ID = '00000000-0000-4000-8000-000000000468';

const CASE_ITEMS: readonly { key: DivisionsSpecimenCase; label: string }[] = [
  { key: '468', label: '468 清單＋直接編輯' },
  { key: '469', label: '469 新增組別後' },
  { key: '472', label: '472 空狀態' },
  { key: '473', label: '473 複製組別後' },
];

const SAMPLE_DAYS: EventDay[] = [
  {
    id: 'day-1',
    dayOrder: 1,
    date: '2026-12-12',
    startMinute: 480,
    endMinute: 1020,
    breaks: [{ startMinute: 720, durationMinutes: 60, label: '午休' }],
  },
  {
    id: 'day-2',
    dayOrder: 2,
    date: '2026-12-13',
    startMinute: 480,
    endMinute: 1020,
    breaks: [{ startMinute: 720, durationMinutes: 60, label: '午休' }],
  },
];

const SAMPLE_COURTS: Court[] = Array.from({ length: 8 }, (_, index) => ({
  id: `court-${index + 1}`,
  courtNo: index + 1,
  name: `場地 ${index + 1}`,
}));

const BASE_DIVISIONS: Division[] = [
  {
    id: 'div-open',
    divisionOrder: 1,
    name: '公開組',
    courtNos: [1, 2, 3, 4, 5, 6, 7, 8],
    dayIndexes: [0, 1],
    dayWindows: [
      { eventDayId: 'day-1', startMinute: null, endMinute: null },
      { eventDayId: 'day-2', startMinute: null, endMinute: null },
    ],
    details: {
      teamCap: 32,
      playFormat: 'doubles',
      playFormatCustom: null,
      targetDistanceMin: 6,
      targetDistanceMax: 10,
    },
  },
  {
    id: 'div-all',
    divisionOrder: 2,
    name: '全齡組',
    courtNos: [1, 2, 3, 4, 5, 6, 7, 8],
    dayIndexes: [0, 1],
    dayWindows: [
      { eventDayId: 'day-1', startMinute: null, endMinute: null },
      { eventDayId: 'day-2', startMinute: null, endMinute: null },
    ],
  },
  {
    id: 'div-u13',
    divisionOrder: 3,
    name: 'U13',
    courtNos: [1, 2, 3, 4],
    dayIndexes: [0],
    dayWindows: [{ eventDayId: 'day-1', startMinute: null, endMinute: null }],
    details: {
      teamCap: 12,
      playFormat: 'triples',
      playFormatCustom: null,
      targetDistanceMin: 6,
      targetDistanceMax: 10,
    },
  },
];

const UNNAMED_DIVISION: Division = {
  id: 'div-unnamed',
  divisionOrder: 4,
  name: '未命名組別',
  courtNos: [1, 2, 3, 4, 5, 6, 7, 8],
  dayIndexes: [0, 1],
  dayWindows: [
    { eventDayId: 'day-1', startMinute: null, endMinute: null },
    { eventDayId: 'day-2', startMinute: null, endMinute: null },
  ],
};

const COPIED_DIVISION: Division = {
  id: 'div-open-copy',
  divisionOrder: 4,
  name: '公開組 複本',
  courtNos: [1, 2, 3, 4, 5, 6, 7, 8],
  dayIndexes: [0, 1],
  dayWindows: [
    { eventDayId: 'day-1', startMinute: null, endMinute: null },
    { eventDayId: 'day-2', startMinute: null, endMinute: null },
  ],
  details: {
    teamCap: 32,
    playFormat: 'doubles',
    playFormatCustom: null,
    targetDistanceMin: 6,
    targetDistanceMax: 10,
  },
};

function caseData(activeCase: DivisionsSpecimenCase): {
  divisions: Division[];
  selectedId: string | null;
  autoFocusId: string | null;
} {
  if (activeCase === '469') {
    return {
      divisions: [...BASE_DIVISIONS, UNNAMED_DIVISION],
      selectedId: UNNAMED_DIVISION.id,
      autoFocusId: UNNAMED_DIVISION.id,
    };
  }
  if (activeCase === '472') {
    return { divisions: [], selectedId: null, autoFocusId: null };
  }
  if (activeCase === '473') {
    return {
      divisions: [...BASE_DIVISIONS, COPIED_DIVISION],
      selectedId: COPIED_DIVISION.id,
      autoFocusId: COPIED_DIVISION.id,
    };
  }
  return {
    divisions: BASE_DIVISIONS,
    selectedId: 'div-u13',
    autoFocusId: null,
  };
}

function subscribeRootTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  mq?.addEventListener?.('change', onChange);
  return () => {
    observer.disconnect();
    mq?.removeEventListener?.('change', onChange);
  };
}

function readRootTheme(): 'light' | 'dark' {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function DivisionsSpecimenClient({ activeCase }: { activeCase: DivisionsSpecimenCase }) {
  const [themeOverride, setThemeOverride] = useState<'light' | 'dark' | null>(null);
  const systemTheme = useSyncExternalStore(subscribeRootTheme, readRootTheme, () => null);
  const effectiveTheme = themeOverride ?? systemTheme;
  useEffect(() => {
    if (themeOverride === null) return;
    const root = document.documentElement;
    const prev = root.dataset.theme;
    root.dataset.theme = themeOverride;
    return () => {
      if (prev === undefined) delete root.dataset.theme;
      else root.dataset.theme = prev;
    };
  }, [themeOverride]);
  const { divisions, selectedId, autoFocusId } = caseData(activeCase);

  const flowSnapshot: OrganizerFlowSnapshot = {
    tournamentId: TOURNAMENT_ID,
    hasTournamentName: true,
    isPublic: false,
    eventDayCount: SAMPLE_DAYS.length,
    courtCount: SAMPLE_COURTS.length,
    matchCount: 0,
    completedMatchCount: 0,
    divisions: divisions.map((div) => ({
      id: div.id,
      divisionOrder: div.divisionOrder,
      name: div.name,
      teamCount: 0,
      stageCount: 0,
      matchCount: 0,
      completedMatchCount: 0,
      resourcesReady: div.courtNos.length > 0 && div.dayIndexes.length > 0,
      scheduleGenerated: false,
    })),
  };

  const steps = buildOrganizerFlow(flowSnapshot, selectedId);

  return (
    <div className={styles.page}>
      <div className={styles.banner}>
        <span className={styles.bannerTitle}>S06 組別步驟畫板樣本</span>
        <span>合成假資料 · 無資料庫連線</span>
        <div className={styles.caseLinks}>
          <button
            type="button"
            className={`${styles.caseLink}${themeOverride !== null ? ` ${styles.caseLinkActive}` : ''}`}
            onClick={() => setThemeOverride((effectiveTheme ?? 'light') === 'dark' ? 'light' : 'dark')}
          >
            {effectiveTheme === null ? '切換深色／淺色' : effectiveTheme === 'dark' ? '切換淺色' : '切換深色'}
          </button>
          {CASE_ITEMS.map((item) => (
            <Link
              key={item.key}
              href={`/style-check/organizer-v2/divisions?case=${item.key}`}
              className={`${styles.caseLink}${activeCase === item.key ? ` ${styles.caseLinkActive}` : ''}`}
            >
              {item.label}
            </Link>
          ))}
        </div>
      </div>

      <div className={`${shellStyles.shell} ${styles.shell}`}>
        <div className={shellStyles.chrome}>
          <header className={shellStyles.orgHeader}>
            <Link href="/style-check/organizer-v2" className={shellStyles.productLink}>
              <AppIdentity compact productName="" />
              <span className={shellStyles.productNameText} style={{ marginLeft: 8, fontWeight: 600, fontSize: 14 }}>
                賽事資訊
              </span>
            </Link>
            <div className={shellStyles.identity}>
              <h1 className={shellStyles.name}>2026 星芽盃</h1>
              <div className={shellStyles.meta}>
                <span className={shellStyles.metaItem}>
                  <Icon name="calendar" size={14} />
                  12/12（六）、12/13（日）
                </span>
                <span className={shellStyles.metaItem}>
                  <Icon name="users" size={14} />
                  0 隊
                </span>
                <StatusBadge semanticColor status="lifecycle.draft" />
              </div>
            </div>
          </header>

          <FlowNavigation steps={steps} active="divisions" onBlocked={() => {}} />
        </div>

        <main className={styles.canvas}>
          <DivisionBoard
            key={activeCase}
            tournamentId={TOURNAMENT_ID}
            revision={1}
            courts={SAMPLE_COURTS}
            days={SAMPLE_DAYS}
            divisions={divisions}
            teamCounts={{}}
            formatSummaries={{}}
            unstartedMatchCounts={{}}
            isPublished={false}
            selectedDivisionId={selectedId}
            initialAutoFocusId={autoFocusId}
            specimenMode
          />
        </main>
      </div>
    </div>
  );
}
