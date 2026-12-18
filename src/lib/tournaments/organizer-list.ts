import { buildOrganizerFlow, type OrganizerFlowSnapshot } from '@/lib/organizer-flow';

export function organizerListProgress(snapshot: OrganizerFlowSnapshot) {
  const steps = buildOrganizerFlow(snapshot, null);
  const completed = steps.map((step) => step.completed);
  const nextIndex = steps.findIndex((step) => step.available && !step.completed);
  const index = nextIndex === -1 ? Math.max(completed.lastIndexOf(true), 0) : nextIndex;
  let step = steps[index];
  if (step.key === 'teams' || step.key === 'stages') {
    // The full step can be incomplete even when its first division is done.
    // Use the same completion rule for each division to choose where to resume.
    const unfinished = [...snapshot.divisions].sort((a, b) => a.divisionOrder - b.divisionOrder).find(
      (division) => !buildOrganizerFlow({ ...snapshot, divisions: [division] }, null)[index].completed,
    );
    if (unfinished) step = buildOrganizerFlow(snapshot, unfinished.id)[index];
  }
  return { number: index + 1, label: step.label, href: step.href ?? `/t/${snapshot.tournamentId}`, completed };
}

export function organizerRowActions(tournament: {
  id: string;
  isPublic: boolean;
  setupProgress?: ReturnType<typeof organizerListProgress>;
}) {
  const settingsHref = `/t/${tournament.id}`;
  return tournament.isPublic
    ? { share: true, settingsHref, boardHref: `/board/${tournament.id}`, resumeHref: null } as const
    : { share: false, settingsHref: null, boardHref: null, resumeHref: tournament.setupProgress?.href ?? settingsHref } as const;
}
