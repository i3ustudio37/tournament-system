'use server';

import { requireUser } from '@/lib/supabase/auth';
import {
  buildQuickSetupPayload,
  validateQuickSetupDraft,
  type QuickSetupDraft,
  type QuickSetupIssue,
} from '@/lib/tournaments/quick-setup';
import {
  createQuickSetup,
  listQuickSetup,
  setQuickSetupApplied,
} from '@/lib/tournaments/quick-setup-repository';
import { generateSlug } from '@/lib/tournaments/slug';
import { parseTournamentId } from '@/lib/tournaments/validate';

const SLUG_ATTEMPTS = 4;

type CreateTournamentQuickResult =
  | { status: 'created'; tournamentId: string; divisionIds: string[] }
  | { status: 'invalid'; issues: QuickSetupIssue[] }
  | { status: 'error' };

export async function createTournamentQuick(draft: QuickSetupDraft): Promise<CreateTournamentQuickResult> {
  await requireUser();
  const validated = validateQuickSetupDraft(draft);
  if (!validated.ok) return { status: 'invalid', issues: validated.issues };

  for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt += 1) {
    const slug = generateSlug(validated.value.name);
    const result = await createQuickSetup(buildQuickSetupPayload(validated.value, slug));
    if (result.status !== 'slug_conflict') return result;
  }
  return { status: 'error' };
}

export async function markQuickSetupApplied(input: { tournamentId: string; divisionId: string }) {
  await requireUser();
  const tournamentId = parseTournamentId(input?.tournamentId);
  const divisionId = parseTournamentId(input?.divisionId);
  if (tournamentId === null || divisionId === null) return { status: 'error' } as const;
  return setQuickSetupApplied(tournamentId, divisionId);
}

export async function readQuickSetup(rawTournamentId: string) {
  await requireUser();
  const tournamentId = parseTournamentId(rawTournamentId);
  if (tournamentId === null) return { status: 'error' } as const;
  return listQuickSetup(tournamentId);
}
