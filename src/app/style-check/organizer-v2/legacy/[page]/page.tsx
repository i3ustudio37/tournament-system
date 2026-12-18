import { notFound } from 'next/navigation';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { Page } from '@/components/layout';
import { DivisionStandingsView } from '@/app/(app)/t/[id]/d/[divisionId]/standings/DivisionStandingsView';
import { DivisionTeamsView } from '@/app/(app)/t/[id]/d/[divisionId]/teams/DivisionTeamsView';
import { PublicPreviewView } from '@/app/(app)/t/[id]/public/PublicPreviewView';
import { PosterSheet } from '@/app/(app)/t/[id]/publish/poster/PosterSheet';
import { RulesPrintView } from '@/app/(app)/t/[id]/rules/print/RulesPrintView';
import { SummaryView } from '@/app/(app)/t/[id]/summary/SummaryView';
import { fixtureBoard, fixtureRules } from '@/lib/public/contract-fixture';
import type { TournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { posterSubtitle } from '@/lib/tournaments/publication-stats';
import { LoginSpecimen, ScoreSpecimen, SpecimenForms } from '../LegacyClient';
import SettingsSpecimenPage from '../../settings/page';
import OrganizerHomeSpecimenPage from '../../home/page';
import QuickSetupSpecimenPage from '../../quick-setup/page';

const pages = ['standings', 'scoring', 'rules', 'rules-print', 'teams', 'public', 'poster', 'summary', 'login', 'home', 'new'];
const fixture = fixtureBoard();
const rules = fixtureRules();
const teams = fixture.teams.filter((team) => team.divisionId === 'div-1');
const stages = fixture.stages.filter((stage) => stage.divisionId === 'div-1');
const tournament = {
  ...fixture.tournament, isPublic: true, publishedAt: fixture.readAt, createdAt: fixture.readAt,
  stageCount: stages.length, teamCount: teams.length,
};
const snapshot: TournamentRenderSnapshot = {
  tournament, revision: 1, schedule: fixture.schedule, teams, stages, matches: fixture.matches.map((match) => ({ ...match, endScores: null })),
};
const division = { id: 'div-1', divisionOrder: 1, name: '公開組', stageCount: stages.length };

export default async function LegacySpecimen({ params, searchParams }: {
  params: Promise<{ page: string }>;
  searchParams: Promise<{ state?: string }>;
}) {
  const [{ page }, { state }] = await Promise.all([params, searchParams]);
  if (!pages.includes(page)) notFound();

  switch (page) {
    case 'standings':
      return <SpecimenForms><DivisionStandingsView tieRevision={snapshot.revision} tournament={tournament} division={division}
        snapshot={state === 'empty' ? { ...snapshot, stages: [], matches: [] } : snapshot}
        entries={fixture.entries} tieResolutions={[]} overrides={[]} overrideAudits={[]}
        awardSettings={[]} manualRankings={[]} redrawSnapshots={new Map()} /></SpecimenForms>;
    case 'scoring':
      return <Page><SpecimenForms><ScoreSpecimen match={{
        tournamentId: tournament.id, matchId: 'score-fixture', stageId: 'stage-rr', matchKey: 'rr:g1:r3:m1',
        expectedRevision: 1, fullLabel: '預賽 · 第 3 輪', meta: '10:30 · 場地 1', court: 1,
        teamAId: 'team-1', teamA: '甲隊', teamBId: 'team-2', teamB: '乙隊',
        mode: 'timed', pointsToWin: 13, endsLimit: 0, scoreA: 13, scoreB: 7, endScores: null,
        status: state === 'final' ? 'done' : 'playing', conditional: false,
      }} /></SpecimenForms></Page>;
    case 'rules':
      return <SettingsSpecimenPage searchParams={Promise.resolve({ case: '467', sub: 'rules' })} />;
    case 'rules-print':
      return <RulesPrintView tournamentId={tournament.id} name={tournament.name} rendered={rules.rendered} draft={state === 'draft'} />;
    case 'teams': {
      const displayed = state === 'empty' ? [] : teams;
      return <SpecimenForms><DivisionTeamsView tournament={{ ...tournament, isPublic: false, teamCount: displayed.length }}
        division={division} divisions={[division]} snapshot={{ ...snapshot, teams: displayed }}
        rosterConfirmations={{ readable: true, confirmations: [] }} specimenMode /></SpecimenForms>;
    }
    case 'public':
      return <PublicPreviewView id={tournament.id} board={fixture} tournament={{ ...tournament, isPublic: state !== 'draft' }}
        query={{ view: 'schedule' }} previewRules={rules} consistent={state !== 'stale'} renderedAt={new Date(fixture.readAt)} />;
    case 'poster':
      return <PosterSheet tournamentId={tournament.id} name={tournament.name} slug={tournament.publicSlug}
        subtitle={posterSubtitle(snapshot.schedule.days.map((day) => day.date), tournament.venue)} />;
    case 'summary':
      return <SummaryView renderSnapshot={state === 'empty' ? { ...snapshot, stages: [] } : snapshot} />;
    case 'login':
      return <AuthLayout title="賽事資訊" description="主辦方登入" footer="僅限賽事管理人員使用。">
        <LoginSpecimen failed={state === 'error'} />
      </AuthLayout>;
    case 'home':
      return <OrganizerHomeSpecimenPage searchParams={Promise.resolve({ state })} />;
    case 'new':
      return <QuickSetupSpecimenPage searchParams={Promise.resolve({ case: state ?? 'name' })} />;
    default:
      notFound();
  }
}
