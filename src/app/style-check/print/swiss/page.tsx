import type { Metadata } from 'next';
import { buildBracketPrint } from '@/app/(app)/t/[id]/bracket/print/build-bracket-print';
import { BracketInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { swissPrintFixture } from './fixture';

export const metadata: Metadata = { title: '瑞士制對戰表' };

export default function SwissPrintSample() {
  return <BracketInspectionPrint {...buildBracketPrint(swissPrintFixture())} />;
}
