import { describe, expect, it } from 'vitest';

import { isCancelSubmitDisabled, isPublishSubmitDisabled, PUBLIC_DATA_REMINDER } from './publication-ui';

describe('publication form availability', () => {
  it('disables publishing until the confirmation is checked', () => {
    expect(isPublishSubmitDisabled(false, true)).toBe(true);
    expect(isPublishSubmitDisabled(true, true)).toBe(false);
  });

  it('keeps publishing disabled until the checklist is ready or while pending', () => {
    expect(isPublishSubmitDisabled(true, false)).toBe(true);
    expect(isPublishSubmitDisabled(true, true, true)).toBe(true);
  });

  it('disables cancellation unless the exact tournament name is entered', () => {
    expect(isCancelSubmitDisabled('秋季公開賽', '秋季公開賽 ')).toBe(true);
    expect(isCancelSubmitDisabled('秋季公開賽', '秋季公開賽')).toBe(false);
    expect(isCancelSubmitDisabled('秋季公開賽', '秋季公開賽', true)).toBe(true);
  });
});

describe('public data reminder', () => {
  it('names every public field and asks for the staff’s consent', () => {
    expect(PUBLIC_DATA_REMINDER).toBe(
      '隊伍名稱、單位，以及領隊、管理、教練、隊員姓名都會公開，任何人不用登入都看得到。請確認已取得隊職員同意，發布前先看一次預覽。',
    );
  });
});
