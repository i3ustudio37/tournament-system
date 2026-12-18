import type { Metadata } from 'next';
import { buildBracketPrint } from '@/app/(app)/t/[id]/bracket/print/build-bracket-print';
import { BracketInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { bracketPrintFixture } from './fixture';

export const metadata: Metadata = { title: '單敗淘汰' };

export default async function BracketPrintSample({ searchParams }: { searchParams: Promise<{ size?: string }> }) {
  const size = (await searchParams).size === '8' ? 8 : 16;
  return <BracketInspectionPrint {...buildBracketPrint(bracketPrintFixture(size))} />;
}
