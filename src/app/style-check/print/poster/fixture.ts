import { posterSubtitle } from '@/lib/tournaments/publication-stats';
import { starfieldFixture } from '../_fixtures/sample-event';

export function posterPrintFixture(sample?: string) {
  const { tournament, schedule } = starfieldFixture();
  return {
    tournamentId: 'starfield',
    name: sample === 'long-title' ? '第十屆北臺灣國際法式滾球運動交流暨青少年與全齡公開邀請錦標賽' : tournament.name,
    slug: sample === 'long-code' ? 'test-' + 'long-code-'.repeat(5) + '123456789' : 'starfield-cup',
    subtitle: posterSubtitle(schedule.days.map(day => day.date), tournament.venue),
  };
}
