import { describe, expect, it } from 'vitest';

import { awaitingAdvancementStageId } from './standings-default-stage';

const prelim = { stageId: 'prelim', advances: true, blockedReason: null, advancedCount: 0 };
const final = { stageId: 'final', advances: false, blockedReason: null, advancedCount: 0 };

describe('awaitingAdvancementStageId (#93 W4)', () => {
  it('opens the finished stage whose advancement list has not been sent', () => {
    expect(awaitingAdvancementStageId([prelim, final])).toBe('prelim');
  });

  it('leaves the default alone while the stage is still being played', () => {
    expect(awaitingAdvancementStageId([{ ...prelim, blockedReason: '還有 2 場沒有結束' }, final])).toBeNull();
  });

  it('leaves the default alone once the list has been sent', () => {
    expect(awaitingAdvancementStageId([{ ...prelim, advancedCount: 4 }, final])).toBeNull();
  });

  it('never picks a stage that feeds nothing', () => {
    expect(awaitingAdvancementStageId([final])).toBeNull();
  });

  it('picks the earliest waiting stage', () => {
    const semi = { stageId: 'semi', advances: true, blockedReason: null, advancedCount: 0 };
    expect(awaitingAdvancementStageId([prelim, semi, final])).toBe('prelim');
  });
});
