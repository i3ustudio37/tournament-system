import type { StageRecord } from '@/lib/stages/types';

export const organizerPrintLabels = {
  schedule: '賽程表',
  bracket: '賽程圖',
  roster: '隊伍名單',
  poster: 'QR 海報',
} as const;

export type OrganizerPrintKind = keyof typeof organizerPrintLabels;
export type DivisionPrintKind = Exclude<OrganizerPrintKind, 'poster'>;

export interface PrintDivision {
  id: string;
  name: string;
  stageSummary?: string | null;
  printStages?: readonly Pick<StageRecord, 'name' | 'format'>[];
}

export function printStageNames(divisions: readonly PrintDivision[]) {
  return [...new Set(divisions.flatMap(({ printStages }) => printStages?.map(({ name }) => name) ?? []))];
}

export function defaultPrintSelection(divisions: readonly PrintDivision[], divisionId?: string | null) {
  const ids = divisions.map(({ id }) => id);
  return divisionId && ids.includes(divisionId) ? [divisionId] : ids;
}

export function printSelectionState(total: number, selected: number) {
  return {
    checked: total > 0 && selected === total,
    indeterminate: selected > 0 && selected < total,
  };
}

export function organizerPrintTitle(kind: OrganizerPrintKind, divisions: readonly Pick<PrintDivision, 'name'>[] = []) {
  return [organizerPrintLabels[kind], ...divisions.map(({ name }) => name)].join(' ');
}

export const organizerPrintReady = 'organizer-print-ready';
