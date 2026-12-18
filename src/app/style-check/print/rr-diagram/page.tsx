import type { Metadata } from 'next';
import { PrintBracketSheets } from '@/app/(app)/t/[id]/bracket/PrintBracketSheets';
import { rrDiagramPrintFixture } from './fixture';

export const metadata: Metadata = { title: '循環賽分組圖' };

export default async function RRDiagramPrintSample({ searchParams }: { searchParams: Promise<{ sample?: string }> }) {
  const { sample } = await searchParams;
  const selected = sample === 'mixed' || sample === 'two-pages' ? sample : 'five';
  return <PrintBracketSheets {...rrDiagramPrintFixture(selected)} roundRobinDocument="blankDiagram" />;
}
