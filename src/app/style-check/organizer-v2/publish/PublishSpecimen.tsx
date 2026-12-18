'use client';

import { useState } from 'react';
import { PublishControls } from '@/app/(app)/t/[id]/publish/PublishControls';
import { FlowNavigation } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import { SetupOverviewDrawer } from '@/app/(app)/t/[id]/SetupOverviewDrawer';
import { buildOrganizerFlow, type OrganizerFlowSnapshot } from '@/lib/organizer-flow';
import type { PublishOverview } from '@/lib/tournaments/publication-overview';

export function PublishSpecimenNavigation({ snapshot }: { snapshot: OrganizerFlowSnapshot }) {
  const [open, setOpen] = useState(false);
  return <>
    <FlowNavigation steps={buildOrganizerFlow(snapshot, null)} active="publish" onBlocked={() => {}}
      overviewOpen={open} onToggleOverview={() => setOpen((current) => !current)} />
    <SetupOverviewDrawer open={open} onClose={() => setOpen(false)} snapshot={snapshot} topOffset={0} />
  </>;
}

export function PublishSpecimen({ id, name, overview: initial, failDirectory }: {
  id: string;
  name: string;
  overview: PublishOverview;
  failDirectory: boolean;
}) {
  const [overview, setOverview] = useState(initial);
  const [listed, setListed] = useState(true);
  return <PublishControls tournamentId={id} tournamentName={name} overview={overview} listedInDirectory={listed}
    publish={async () => {
      setOverview((current) => ({ ...current, isPublished: true, publishedAt: '2026-12-01T05:29:00Z' }));
      return { savedAt: 1, error: null };
    }}
    cancel={async () => {
      setOverview((current) => ({
        ...current, isPublished: false, publishedAt: null, matchCount: 0, playableMatchCount: 0,
        checklist: {
          ...current.checklist, ready: false, passed: 2,
          items: current.checklist.items.map((item) => item.key === 'division-matches'
            ? { ...item, ready: false, detail: '尚無賽程', linkLabel: '前往產生賽程' } : item),
        },
      }));
      return { savedAt: 2, error: null, clearedMatchCount: overview.matchCount, scoredMatchCount: 0 };
    }}
    renameSlug={async (_previous, data) => {
      setOverview((current) => ({ ...current, publicSlug: String(data.get('slug')) }));
      return { savedAt: Date.now(), error: null };
    }}
    saveDirectory={async (_previous, data) => {
      if (failDirectory) return { savedAt: null, error: '無法儲存，請稍後再試。' };
      setListed(data.get('listedInDirectory') === 'true');
      return { savedAt: 1, error: null };
    }}
  />;
}
