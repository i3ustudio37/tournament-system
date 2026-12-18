// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { BOARD_EDITING, BOARD_ESCAPE_EDITING, boardEnterConfirms, boardScoreTabOrder, boardShortcutAllowed, scoreDigit } from './keyboard';
describe('board keyboard', () => {
  it('selects a single digit', () => expect(scoreDigit(null, 7, 0, 13).value).toBe(7));
  it('combines two digits within one second up to the match limit', () => {
    expect(scoreDigit({ digit: 1, at: 0 }, 3, 999, 13)).toEqual({ value: 13, previous: null });
    expect(scoreDigit({ digit: 1, at: 0 }, 9, 500, 21).value).toBe(19);
  });
  it('uses the last digit after timeout or above the limit', () => {
    for (const at of [1000, 1200]) expect(scoreDigit({ digit: 1, at: 0 }, 3, at, 13).value).toBe(3);
    expect(scoreDigit({ digit: 1, at: 0 }, 9, 500, 13).value).toBe(9);
  });
  it('starts a new pair after a completed pair', () => {
    const result = scoreDigit({ digit: 1, at: 0 }, 3, 100, 13);
    expect(scoreDigit(result.previous, 7, 200, 13).value).toBe(7);
  });
  it('ignores editing, composition and command modifiers', () => {
    const keys = { metaKey: false, ctrlKey: false, altKey: false };
    expect(boardShortcutAllowed(keys, false)).toBe(true);
    expect(boardShortcutAllowed(keys, true)).toBe(false);
    for (const key of ['metaKey', 'ctrlKey', 'altKey', 'isComposing']) expect(boardShortcutAllowed({ ...keys, [key]: true }, false)).toBe(false);
  });
});

describe('board Enter focus policy', () => {
  const control = { editing: false, interactive: true, scoreButton: false };
  it('leaves a secondary button to native activation', () => expect(boardEnterConfirms(control)).toBe(false));
  it('leaves a primary button to native activation', () => expect(boardEnterConfirms(control)).toBe(false));
  it('only overrides score buttons in the match score view', () => {
    const score = { ...control, scoreButton: true };
    expect(boardEnterConfirms(score, true)).toBe(true);
    expect(boardEnterConfirms(score)).toBe(false);
  });
  it('confirms with container focus', () => expect(boardEnterConfirms({ ...control, interactive: false })).toBe(true));
  it('leaves inputs and editing controls alone', () => expect(boardEnterConfirms({ ...control, editing: true }, true)).toBe(false));
});

describe('board score Tab order', () => {
  it('visits both scores before every other control and closes the cycle last', () => {
    const order = boardScoreTabOrder(['close', 'a-other', 'b-other', 'forfeit', 'move', 'save'], ['a', 'b'], 'close');
    expect(order).toEqual(['a', 'b', 'a-other', 'b-other', 'forfeit', 'move', 'save', 'close']);
    expect([...order].reverse()).toEqual(['close', 'save', 'move', 'forfeit', 'b-other', 'a-other', 'b', 'a']);
  });
  it('keeps input stops and omits disabled controls removed by the caller', () => {
    expect(boardScoreTabOrder(['a-input', 'b-other', 'forfeit', 'move'], ['a', 'b'], undefined))
      .toEqual(['a', 'b', 'a-input', 'b-other', 'forfeit', 'move']);
  });
  it('does not duplicate score stops or close', () => {
    expect(boardScoreTabOrder(['close', 'a', 'b', 'cancel', 'save'], ['a', 'b'], 'close'))
      .toEqual(['a', 'b', 'cancel', 'save', 'close']);
    expect(boardScoreTabOrder([], [], undefined)).toEqual([]);
  });
});

describe('board Escape editing policy', () => {
  it.each(['checkbox', 'radio'])('allows Escape only from %s while preserving other editing guards', (type) => {
    const input = document.createElement('input'); input.type = type;
    expect(input.matches(BOARD_ESCAPE_EDITING)).toBe(false);
    expect(input.matches(BOARD_EDITING)).toBe(true);
  });
  it.each(['input', 'textarea', 'select', 'div'])('preserves the editing guard for %s', (tag) => {
    const input = document.createElement(tag);
    if (tag === 'div') input.setAttribute('contenteditable', 'true');
    expect(input.matches(BOARD_ESCAPE_EDITING)).toBe(true);
  });
});
