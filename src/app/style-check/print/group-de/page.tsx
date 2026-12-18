import type { Metadata } from 'next';
import { buildBracketPrint } from '@/app/(app)/t/[id]/bracket/print/build-bracket-print';
import { BracketInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { groupDoubleElimPrintFixture } from './fixture';

export const metadata: Metadata = { title: '小組雙敗淘汰賽程圖' };

export default function GroupDoubleElimPrintSample() {
  return <BracketInspectionPrint {...buildBracketPrint(groupDoubleElimPrintFixture())} />;
}
