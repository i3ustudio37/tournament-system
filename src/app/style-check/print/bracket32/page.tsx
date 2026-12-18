import type { Metadata } from 'next';
import { buildBracketPrint } from '@/app/(app)/t/[id]/bracket/print/build-bracket-print';
import { BracketInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { bracket32PrintFixture } from './fixture';

export const metadata: Metadata = { title: '32 強單敗淘汰' };

export default function Bracket32PrintSample() {
  return <BracketInspectionPrint {...buildBracketPrint(bracket32PrintFixture())} />;
}
