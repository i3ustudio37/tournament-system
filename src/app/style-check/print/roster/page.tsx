import type { Metadata } from 'next';
import { PrintRosterSheet } from '@/app/(app)/t/[id]/teams/PrintRosterSheet';
import { rosterPrintFixture } from './fixture';

export const metadata: Metadata = { title: '隊伍名單' };

export default async function RosterPrintSample({ searchParams }: {
  searchParams: Promise<{ sample?: string }>;
}) {
  const { sample } = await searchParams;
  return <PrintRosterSheet {...rosterPrintFixture(sample === 'stress')} />;
}
