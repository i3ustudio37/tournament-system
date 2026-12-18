import type { Metadata } from 'next';
import { MatchBox, PlaceBox, PrintPage } from '@/ds';
import { PrintDocument } from '@/lib/print/PrintDocument';

export const metadata: Metadata = { title: '對戰圖' };
const diagramStyle = { display: 'flex', alignItems: 'end', gap: 'var(--space-6)' };

export default function PrintLandscapeProbe() {
  return <PrintDocument orientation="landscape">
    <PrintPage eventName="星芽盃全國石球錦標賽" documentName="對戰圖" detail="公開組">
      <div style={diagramStyle}>
        <MatchBox matchNo={25} teams={[
          { seed: 1, name: '北海岸跨校社區全民體育嘉年華石球交流邀請錦標賽代表隊', score: 13, winner: true },
          { seed: 8, name: '溪光04隊', score: 5 },
        ]} />
        <PlaceBox label="冠軍" style={{ width: 'var(--space-32)' }} />
      </div>
    </PrintPage>
    <PrintPage eventName="星芽盃全國石球錦標賽" documentName="對戰圖">
      <div style={diagramStyle}>
        <MatchBox matchNo={26} teams={[null, null]} />
        <PlaceBox label="季軍" style={{ width: 'var(--space-32)' }} />
      </div>
    </PrintPage>
  </PrintDocument>;
}
