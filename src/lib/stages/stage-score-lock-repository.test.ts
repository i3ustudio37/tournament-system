import { expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { stageUpdateError } from './repository';

it.each([
  ['stage_has_scores', '這個階段已有比分，比序無法修改。'],
  ['tournament_published', '賽事已發布，設定已鎖定。要修改請先到『發布』取消比賽。'],
  ['other failure', '儲存失敗，請稍後再試一次。'],
])('maps a 55000 %s response to its stage edit message', (message, expected) => {
  expect(stageUpdateError({ code: '55000', message })).toBe(expected);
});
