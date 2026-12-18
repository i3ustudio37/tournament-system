import { divisionStagesPath, divisionTeamsPath } from '@/lib/divisions/routing';
import { parseTournamentId } from './validate';
import type { QuickSetupDraft } from './quick-setup';

export interface QuickSetupCompletion {
  tournamentId: string;
  divisionIds: string[];
  draft: QuickSetupDraft;
}

const MARKER_KEY = 'organizer-quick-setup-completion';

export function markQuickSetupCompletion(storage: Storage, tournamentId: string) {
  storage.setItem(MARKER_KEY, tournamentId);
}

export function clearQuickSetupCompletion(storage: Storage) {
  storage.removeItem(MARKER_KEY);
}

export function takeQuickSetupCompletion(storage: Storage): string | null {
  const value = storage.getItem(MARKER_KEY);
  if (value === null) return null;
  clearQuickSetupCompletion(storage);
  const id = parseTournamentId(value);
  return id === value ? id : null;
}

export function quickSetupCompletionEntries({ tournamentId, divisionIds, draft }: QuickSetupCompletion) {
  const overview = `/t/${tournamentId}`;
  const setDivisions = `${overview}?step=divisions`;
  const divisions = draft.divisions.map(({ name }, index) => ({
    name, href: divisionTeamsPath(tournamentId, divisionIds[index]),
  }));
  const first = divisionIds[0];
  const needsResources = draft.days.length === 0 || draft.courtCount === 0;
  const missing = [
    draft.days.length === 0 && '比賽日',
    draft.courtCount === 0 && '場地',
    draft.divisions.length === 0 && '組別',
  ].filter(Boolean);
  const entries = [
    { label: '加入隊伍', href: divisions[0]?.href ?? setDivisions, divisions },
    { label: '選擇賽制並抽籤', href: first ? divisionStagesPath(tournamentId, first) : setDivisions },
    { label: '產生賽程', href: `${overview}?step=generate` },
  ];
  if (missing.length) entries.push({
    label: '補齊賽事設定',
    href: needsResources ? `${overview}?step=resources` : setDivisions,
  });
  return { overview, entries, missing: missing.length ? `${missing.join('、')}尚未設定` : null };
}
