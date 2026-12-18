import { expect, it } from 'vitest';
import { truncateTeamName } from './team-name';

it('keeps the first ten characters of a long team name', () => {
  expect(truncateTeamName('北海岸跨校社區全民體育嘉年華石球交流邀請錦標賽公開組代表隊'))
    .toBe('北海岸跨校社區全民體…');
});

it('counts Chinese, Latin letters, numbers and combined characters individually', () => {
  expect(truncateTeamName('溪光Ab17e\u0301隊😀甲')).toBe('溪光Ab17e\u0301隊😀甲');
  expect(truncateTeamName('溪光Ab17e\u0301隊😀甲乙')).toBe('溪光Ab17e\u0301隊😀甲…');
});
