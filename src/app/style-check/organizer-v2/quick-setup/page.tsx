import Link from 'next/link';
import type { Metadata } from 'next';
import { QuickSetupWizard } from '@/app/(app)/new/QuickSetupWizard';
import type { QuickSetupCompletion } from '@/lib/tournaments/quick-setup-completion';
import { checkQuickSetup, INITIAL_FIELDS, newQuickDivision, QUICK_STEPS, type QuickDivisionFields, type QuickQuestion, type QuickSetupFields } from '@/lib/tournaments/quick-setup-draft';
import { DEFAULT_DAY_SLOTS, type QuickSlot } from '@/lib/tournaments/quick-setup-slots';
import styles from './QuickSetupSpecimen.module.css';

export const metadata: Metadata = { title: 'S05 快速建立 · 樣本' };

const BOARDS = {
  name: '第一題 · 賽事',
  morph: '賽事卡轉場',
  days: '第二題 · 比賽日',
  'days-error': '比賽日 · 時段有誤',
  courts: '第三題 · 場地',
  divisions: '第四題 · 組別',
  'estimate-fits': '預估 · 排得進',
  'estimate-over': '預估 · 排不進',
  'estimate-missing': '預估 · 缺資料',
  done: '完成卡 · 有待補齊的設定',
  'done-all': '完成卡 · 全部填寫',
  'done-no-divisions': '完成卡 · 沒有組別',
} as const;

type Board = keyof typeof BOARDS;

const RR = 'groups-round-robin-final';
const DE = 'groups-double-elim-final';
const DIVISIONS: QuickDivisionFields[] = [
  { name: '公開組', teamCount: '32', templateId: DE, dayNos: [1, 2] },
  { name: '全齡組', teamCount: '32', templateId: DE, dayNos: [1, 2] },
  { name: 'U13組', teamCount: '12', templateId: RR, dayNos: [1, 2] },
];

const SAMPLE: QuickSetupFields = {
  ...INITIAL_FIELDS,
  name: '2026 星芽盃',
  venue: '大佳河濱公園滾球場',
  firstDate: '2026-12-12',
  daySlots: [DEFAULT_DAY_SLOTS, DEFAULT_DAY_SLOTS],
  courtCount: 8,
  divisions: DIVISIONS,
};

const SHORT_DAY: QuickSlot[] = [
  ...DEFAULT_DAY_SLOTS.slice(0, -1), { kind: 'game', start: '13:00', end: '15:00' },
];
const ERROR_DAYS: QuickSlot[][] = [
  [...DEFAULT_DAY_SLOTS.slice(0, -1),
    { kind: 'game', start: '13:00', end: '14:00' },
    { kind: 'break', start: '14:00', end: '14:30' },
    { kind: 'game', start: '14:30', end: '17:00' }],
  [...DEFAULT_DAY_SLOTS.slice(0, -1),
    { kind: 'game', start: '13:00', end: '12:30' },
    { kind: 'game', start: '12:30', end: '15:00' }],
  SHORT_DAY,
];

function completion(fields: QuickSetupFields): QuickSetupCompletion {
  const checked = checkQuickSetup({ ...fields, answered: ['name', 'days', 'courts', 'divisions'] }, 'estimate');
  if (!checked.ok) throw new Error(checked.message);
  return {
    tournamentId: '10000000-0000-4000-8000-000000000001',
    divisionIds: checked.value.divisions.map((_, index) => `20000000-0000-4000-8000-00000000000${index + 1}`),
    draft: checked.value,
  };
}

const SAMPLES: Record<Board, { fields: QuickSetupFields; open?: number; finished?: QuickSetupCompletion }> = {
  name: { fields: { ...INITIAL_FIELDS, name: SAMPLE.name, venue: SAMPLE.venue } },
  morph: { fields: { ...SAMPLE, step: 'name', divisions: [newQuickDivision(2)] } },
  days: { fields: { ...SAMPLE, step: 'days', divisions: [newQuickDivision(2)] } },
  'days-error': { fields: { ...SAMPLE, step: 'days', daySlots: ERROR_DAYS, divisions: [newQuickDivision(3)] }, open: 1 },
  courts: { fields: { ...SAMPLE, step: 'courts', divisions: [newQuickDivision(2)] } },
  divisions: { fields: { ...SAMPLE, step: 'divisions' }, open: 2 },
  'estimate-fits': { fields: { ...SAMPLE, step: 'estimate' } },
  'estimate-over': { fields: { ...SAMPLE, step: 'estimate', courtCount: 4 } },
  'estimate-missing': { fields: { ...SAMPLE, step: 'estimate', skipped: ['days', 'courts', 'divisions'] } },
  done: { fields: SAMPLE, finished: completion({
    ...SAMPLE, skipped: ['courts'], divisions: [...DIVISIONS.slice(0, 2), { ...DIVISIONS[2], templateId: null }],
  }) },
  'done-all': { fields: SAMPLE, finished: completion(SAMPLE) },
  'done-no-divisions': { fields: SAMPLE, finished: completion({ ...SAMPLE, divisions: [], skipped: ['courts'] }) },
};

export default async function QuickSetupSpecimenPage({ searchParams }: {
  searchParams: Promise<{ case?: string | string[] }>;
}) {
  const { case: raw } = await searchParams;
  const board = typeof raw === 'string' && Object.hasOwn(BOARDS, raw) ? raw as Board : null;

  if (board === null) return <main className={styles.index}>
    <h1>S05 快速建立</h1>
    <ul>
      {Object.entries(BOARDS).map(([key, label]) => <li key={key}><Link href={`?case=${key}`}>{label}</Link></li>)}
    </ul>
  </main>;

  const { fields, open, finished } = SAMPLES[board];
  const answered = QUICK_STEPS.slice(0, QUICK_STEPS.indexOf(fields.step)) as QuickQuestion[];
  return <QuickSetupWizard key={board} initial={{ ...fields, answered }} initialOpen={open} completion={finished} specimen />;
}
