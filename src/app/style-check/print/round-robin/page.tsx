import type { Metadata } from 'next';
import { BracketInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { roundRobinPrintFixture, roundRobinSamples } from './fixture';

export const metadata: Metadata = { title: '循環賽交叉表' };

export default async function RoundRobinPrintSample({ searchParams }: { searchParams: Promise<{ sample?: string }> }) {
  const { sample } = await searchParams;
  const selected = roundRobinSamples.find(option => option === sample) ?? 'single';
  return <BracketInspectionPrint {...roundRobinPrintFixture(selected)} />;
}
