import { IntroPosterSheet } from '@/app/(app)/t/[id]/intro/poster/IntroPosterSheet';
import { flyerIntro, flyerStageSummaries } from './fixture';
import '@/app/(app)/t/[id]/publish/poster/poster.css';

export const metadata = { title: '宣傳單' };

export default function FlyerPrintSpecimen() {
  return <IntroPosterSheet tournamentId="demo-open" intro={flyerIntro} stageSummaries={flyerStageSummaries} />;
}
