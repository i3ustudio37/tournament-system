import type { Metadata } from 'next';
import { CrossCell, PrintPage, PrintTable } from '@/ds';
import { PrintDocument } from '@/lib/print/PrintDocument';
import { truncateTeamName } from '@/lib/print/team-name';

export const metadata: Metadata = { title: '交叉表' };
const teams = [truncateTeamName('北海岸跨校社區全民體育嘉年華石球交流邀請錦標賽代表隊'), '溪光04隊'];
const matchLabel = <tr><th scope="col">隊伍</th><th scope="col">{teams[0]}</th><th scope="col">{teams[1]}</th></tr>;

export default function PrintPortraitProbe() {
  return <PrintDocument>
    <PrintPage eventName="星芽盃全國石球錦標賽" documentName="交叉表" detail="公開組">
      <PrintTable heading="A 組" header={matchLabel}>
        <tbody>
          <tr>
            <th scope="row">{teams[0]}</th>
            <CrossCell diagonal />
            <CrossCell matches={[{ matchNo: 1, scoreA: 13, scoreB: 5, winner: 'A' }, { matchNo: 4 }]} />
          </tr>
          <tr>
            <th scope="row">{teams[1]}</th>
            <CrossCell matches={[{ matchNo: 1, scoreA: 5, scoreB: 13, winner: 'B' }, { matchNo: 4 }]} />
            <CrossCell diagonal />
          </tr>
        </tbody>
      </PrintTable>
    </PrintPage>
    <PrintPage eventName="星芽盃全國石球錦標賽" documentName="交叉表">
      <PrintTable heading="B 組" header={matchLabel}>
        <tbody>
          <tr><th scope="row">{teams[0]}</th><CrossCell diagonal /><CrossCell matches={[{ matchNo: 7 }]} /></tr>
          <tr><th scope="row">{teams[1]}</th><CrossCell matches={[{ matchNo: 7 }]} /><CrossCell diagonal /></tr>
        </tbody>
      </PrintTable>
    </PrintPage>
  </PrintDocument>;
}
