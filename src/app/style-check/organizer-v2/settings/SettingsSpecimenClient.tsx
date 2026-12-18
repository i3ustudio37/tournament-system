'use client';

import Link from 'next/link';
import { Icon } from '@/ds';
import { FlowNavigation } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import shellStyles from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import { SettingsWorkspace } from '@/app/(app)/t/[id]/settings/SettingsWorkspace';
import type { Court, EventDay } from '@/lib/divisions/types';
import { buildOrganizerFlow, type OrganizerFlowSnapshot } from '@/lib/organizer-flow';
import { createDefaultRulesDocument } from '@/lib/rules/model';
import type { RulesSourceInput } from '@/lib/rules/derive';
import type { SettingsSubStepKey } from '@/lib/settings-steps';
import type { TournamentUnits } from '@/lib/tournaments/units';
import specimenStyles from './SettingsSpecimen.module.css';

export type SettingsSpecimenCase = '465' | '466' | '467';

const EMPTY_TOURNAMENT_UNITS: TournamentUnits = {};
const NO_COPY_SOURCES = [] as const;

const TOURNAMENT_ID = '00000000-0000-4000-8000-000000000465';

const CASE_SUB_MAP: Record<SettingsSpecimenCase, SettingsSubStepKey> = {
  '465': 'days',
  '466': 'courts',
  '467': 'rules',
};

const CASE_ITEMS: { key: SettingsSpecimenCase; label: string }[] = [
  { key: '465', label: '465 比賽日與休息' },
  { key: '466', label: '466 場地' },
  { key: '467', label: '467 競賽規程' },
];

const SAMPLE_DAYS: EventDay[] = [
  {
    id: 'day-1',
    dayOrder: 1,
    date: '2026-12-12',
    startMinute: 480,
    endMinute: 1080,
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

const SAMPLE_FLOW_SNAPSHOT: OrganizerFlowSnapshot = {
  tournamentId: TOURNAMENT_ID,
  hasTournamentName: true,
  isPublic: false,
  eventDayCount: 2,
  courtCount: 8,
  matchCount: 0,
  completedMatchCount: 0,
  divisions: [],
};

const SAMPLE_RULES_SOURCE: Omit<RulesSourceInput, 'registration' | 'awardRule'> = {
  tournament: {
    name: '2026 星芽盃',
    venue: '星灣綜合體育場',
    units: EMPTY_TOURNAMENT_UNITS,
  },
  eventDays: SAMPLE_DAYS.map((day) => ({
    date: day.date,
    startMinute: day.startMinute,
    endMinute: day.endMinute,
  })),
  divisions: [],
};

export function SettingsSpecimenClient({
  activeCase,
  subOverride,
}: {
  activeCase: SettingsSpecimenCase;
  subOverride?: SettingsSubStepKey | null;
}) {
  const activeSub = subOverride ?? CASE_SUB_MAP[activeCase];
  const specimenCourts = activeCase === '465' ? [] : SAMPLE_COURTS;
  const steps = buildOrganizerFlow(
    {
      ...SAMPLE_FLOW_SNAPSHOT,
      courtCount: specimenCourts.length,
    },
    null,
  );

  return (
    <div className={specimenStyles.page}>
      <div className={specimenStyles.banner}>
        <span className={specimenStyles.bannerTitle}>S04 賽事設定小步畫板樣本</span>
        <span>合成假資料 · 無資料庫連線</span>
        <div className={specimenStyles.caseLinks}>
          {CASE_ITEMS.map((item) => (
            <Link
              key={item.key}
              href={`/style-check/organizer-v2/settings?case=${item.key}`}
              className={`${specimenStyles.caseLink} ${
                activeCase === item.key && !subOverride ? specimenStyles.caseLinkActive : ''
              }`}
            >
              {item.label}
            </Link>
          ))}
        </div>
      </div>

      <div className={`${shellStyles.shell} ${specimenStyles.shell}`}>
        <div className={shellStyles.chrome}>
          <header className={shellStyles.identityHeader}>
            <div className={shellStyles.identityLeft}>
              <h1 className={shellStyles.tournamentName}>2026 星芽盃</h1>
              <div className={shellStyles.metaRow}>
                <span className={shellStyles.metaItem}>
                  <Icon name="calendar" size={14} />
                  <span>12/12（六）、12/13（日）</span>
                </span>
                <span className={shellStyles.metaItem}>
                  <Icon name="users" size={14} />
                  <span>0 隊</span>
                </span>
              </div>
            </div>
          </header>

          <FlowNavigation steps={steps} active="resources" onBlocked={() => {}} />
        </div>

        <main className={specimenStyles.canvas}>
          <SettingsWorkspace
            tournamentId={TOURNAMENT_ID}
            activeSub={activeSub}
            revision={1}
            tournamentName="2026 星芽盃"
            tournamentVenue="星灣綜合體育場"
            units={EMPTY_TOURNAMENT_UNITS}
            isPublished={false}
            publicSlug="2026-starfield"
            days={SAMPLE_DAYS}
            nextDayDate="2026-12-14"
            courts={specimenCourts}
            unstartedMatchCount={0}
            rulesState={{
              ok: true,
              record: {
                tournamentId: TOURNAMENT_ID,
                revision: 1,
                publishedAt: null,
                contentUpdatedAt: '2026-11-20T00:00:00Z',
                document: createDefaultRulesDocument(),
                registration: {
                  deadline: null,
                  url: null,
                  contacts: [],
                  entryFee: null,
                },
                awardRule: null,
              },
            }}
            rulesSource={SAMPLE_RULES_SOURCE}
            specimenMode
            specimenCopySources={NO_COPY_SOURCES}
            subHrefBuilder={(sub) => {
              if (sub === 'days') return '/style-check/organizer-v2/settings?case=465';
              if (sub === 'courts') return '/style-check/organizer-v2/settings?case=466';
              if (sub === 'rules') return '/style-check/organizer-v2/settings?case=467';
              return `/style-check/organizer-v2/settings?case=${activeCase}&sub=${sub}`;
            }}
          />
        </main>
      </div>
    </div>
  );
}
