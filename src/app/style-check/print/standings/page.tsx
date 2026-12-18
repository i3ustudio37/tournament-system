import type { Metadata } from 'next';
import { PrintStandingsSheet } from '@/app/(app)/t/[id]/standings/PrintStandingsSheet';
import { printStandingsFixture } from './fixture';

export const metadata: Metadata = { title: '組別排名' };

export default async function StandingsPrintSample({ searchParams }: { searchParams: Promise<{ sample?: string }> }) {
  const { sample } = await searchParams;
  const selected = sample === 'round-robin' || sample === 'draws' ? sample : 'swiss';
  return <PrintStandingsSheet {...printStandingsFixture(selected)} />;
}
