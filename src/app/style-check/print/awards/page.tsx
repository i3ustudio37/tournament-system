import type { Metadata } from 'next';
import { PrintAwardsSheet } from '@/app/(board)/board/[id]/PrintAwardsSheet';
import { awardsPrintFixture } from './fixture';

export const metadata: Metadata = { title: '成績總表' };

export default function AwardsPrintSample() {
  return <PrintAwardsSheet {...awardsPrintFixture()} />;
}
