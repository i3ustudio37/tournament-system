import { isValidElement, type ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Button, IconButton, Input } from '@/ds';
import { ProductDialog } from '@/components/ProductDialog';
import { ScoreStepper } from '@/components/ScoreStepper';
import { Callout } from '@/components/Callout';
import { MatchScoreCard, type MatchScoreCardProps } from '@/app/(app)/t/[id]/scoring/MatchScoreCard';
import { runGuardedScoreSubmission } from '@/app/(app)/t/[id]/scoring/matchSubmissionFence';
import { UNKNOWN_START_ERROR } from '@/app/(app)/t/[id]/scoring/messages';
import type { StartState } from '@/app/(app)/t/[id]/scoring/actions';

// Invoke actual component handlers and re-render their state in the Node runner.
// This is not a browser hydration, layout or focus-trap test.
const hooks = vi.hoisted(() => ({
  values: [] as unknown[], cursor: 0,
  effects: [] as (() => unknown)[],
  state: { error: null as string | null, savedAt: null as number | null }, pending: false,
  refresh: vi.fn(),
  setMatchStart: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: hooks.refresh }), unstable_rethrow: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/scoring/actions', () => ({ setMatchStart: hooks.setMatchStart, saveScore: vi.fn() }));
vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return { ...actual,
    useState: (initial: unknown) => {
      const index = hooks.cursor++;
      if (!(index in hooks.values)) hooks.values[index] = typeof initial === 'function' ? initial() : initial;
      return [hooks.values[index], (next: unknown) => {
        hooks.values[index] = typeof next === 'function' ? next(hooks.values[index]) : next;
      }];
    },
    useRef: () => ({ current: null }), useEffect: (effect: () => unknown) => { hooks.effects.push(effect); },
    useId: () => 'dialog-title',
    useCallback: (callback: unknown) => callback,
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
    useActionState: (action: (state: unknown, form: FormData) => Promise<unknown>, initial: unknown) => {
      const index = hooks.cursor++;
      if (!(index in hooks.values)) hooks.values[index] = initial;
      const state = hooks.state.error !== null || hooks.state.savedAt !== null
        ? { ...hooks.values[index] as object, ...hooks.state } : hooks.values[index];
      return [state, async (previous: unknown, form: FormData) => {
        const result = await action(previous, form);
        hooks.values[index] = result;
        return result;
      }, hooks.pending];
    },
  };
});

type Element = ReactElement<Record<string, unknown>>;
function elements(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children), ...elements(node.props.title), ...elements(node.props.action)];
}
function find(node: unknown, predicate: (element: Element) => boolean): Element {
  const result = elements(node).find(predicate);
  expect(result).toBeDefined();
  return result!;
}
function invoke(element: Element, handler = 'onClick', ...args: unknown[]) {
  const callback = element.props[handler];
  expect(typeof callback).toBe('function');
  return Reflect.apply(callback as (...parameters: unknown[]) => unknown, undefined, args);
}

const CARD: MatchScoreCardProps = {
  tournamentId: 'tournament', matchId: 'score-card', expectedRevision: 7, stageId: 'stage', matchKey: 'se:r1:m1',
  teamAId: 'a', teamBId: 'b', fullLabel: '場次 1 · 決賽', meta: '09:00', teamA: '藍隊', teamB: '紅隊',
  mode: 'timed', pointsToWin: 13, endsLimit: 0, scoreA: 13, scoreB: 8, endScores: null,
  status: 'done', conditional: false, panel: true,
};
const START_INITIAL: StartState = { error: null, savedAt: null, matchId: null, actualStartedAt: null, revision: null };
const STARTED_AT = '2026-08-01T01:05:00.123456+00:00';

function formOf(tree: unknown): FormData {
  const form = new FormData();
  for (const element of elements(tree).filter((element) => element.type === 'input')) {
    if (typeof element.props.name === 'string') form.set(element.props.name, String(element.props.value));
  }
  return form;
}
function card(props: MatchScoreCardProps = CARD) {
  hooks.cursor = 0;
  return MatchScoreCard(props);
}
beforeEach(() => {
  hooks.values = []; hooks.cursor = 0; hooks.effects = [];
  hooks.state = { error: null, savedAt: null }; hooks.pending = false;
  vi.clearAllMocks();
});

describe('scoring controls and submission', () => {
  it.each([
    { status: 'pending' as const }, { status: 'done' as const }, { scoreA: 1 }, { scoreB: 1 },
    { endScores: [] }, { actualStartedAt: null }, { actualStartedAt: undefined },
  ])('hides cancel start unless the stored match is playing 0:0 with no ends and a start (%j)', (override) => {
    const tree = card({ ...CARD, status: 'playing', scoreA: 0, scoreB: 0, actualStartedAt: STARTED_AT, ...override });
    expect(elements(tree).some((element) => element.type === Button && element.props.children === '取消開始')).toBe(false);
  });

  it('cancels start using the stored fields, refresh callback, and shared submission fence', async () => {
    const onSaved = vi.fn();
    const props: MatchScoreCardProps = { ...CARD, matchId: 'cancel-success', status: 'playing', scoreA: 0, scoreB: 0,
      actualStartedAt: STARTED_AT, onSaved };
    let resolve!: (state: StartState) => void;
    hooks.setMatchStart.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const tree = card(props);
    const cancel = find(tree, (element) => element.type === Button && element.props.children === '取消開始');
    expect(cancel.props).toMatchObject({ variant: 'ghost', disabled: false });
    // React drops a submitter's name/value for a function formAction, so the
    // form posted here carries no intent; the card's undo path must add it.
    expect(cancel.props.name).toBeUndefined();
    const form = formOf(tree);
    expect(form.has('intent')).toBe(false);
    invoke(cancel);
    let confirmation = card(props);
    invoke(find(confirmation, e => e.type === 'input' && e.props.type === 'checkbox'), 'onChange', { target: { checked: true } });
    confirmation = card(props);
    const pending = invoke(find(confirmation, e => e.type === Button && typeof e.props.formAction === 'function'), 'formAction', START_INITIAL, form);
    expect(Object.fromEntries(hooks.setMatchStart.mock.calls[0][1])).toMatchObject({ intent: 'undo', expectedRevision: '7',
      expectedStageId: 'stage', expectedMatchKey: 'se:r1:m1', expectedTeamAId: 'a', expectedTeamBId: 'b',
      expectedStatus: 'playing', expectedScoreA: '0', expectedScoreB: '0', expectedStartedAt: STARTED_AT, expectedEndScores: 'null' });
    expect(elements(card(props)).filter((element) => element.props.type === 'submit').every((element) => element.props.disabled === true)).toBe(true);
    const score = vi.fn();
    await runGuardedScoreSubmission(props.matchId, score, { error: null, savedAt: null }, new FormData());
    expect(score).not.toHaveBeenCalled();
    resolve({ ...START_INITIAL, savedAt: 3, matchId: props.matchId, revision: 8 });
    await pending;
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(find(card(props), (element) => element.type === Button && element.props.children === '取消開始').props.disabled).toBe(true);
  });

  it('keeps cancel and score disabled after an unknown undo, including after remount', async () => {
    const props: MatchScoreCardProps = { ...CARD, matchId: 'cancel-unknown', status: 'playing', scoreA: 0, scoreB: 0,
      actualStartedAt: STARTED_AT };
    hooks.setMatchStart.mockRejectedValue(new Error('lost response'));
    const tree = card(props); const form = formOf(tree); form.set('intent', 'undo');
    invoke(find(tree, (element) => element.type === Button && element.props.children === '取消開始'));
    invoke(find(card(props), e => e.type === 'input' && e.props.type === 'checkbox'), 'onChange', { target: { checked: true } });
    await invoke(find(card(props), e => e.type === Button && typeof e.props.formAction === 'function'), 'formAction', START_INITIAL, form);
    expect(find(card(props), (element) => element.type === Callout).props.body).toBe(UNKNOWN_START_ERROR);
    hooks.values = [];
    expect(elements(card(props)).filter((element) => element.props.type === 'submit').every((element) => element.props.disabled === true)).toBe(true);
    expect(hooks.refresh).not.toHaveBeenCalled();
  });

  it('closes the product dialog on Escape or the mask only while idle', () => {
    const onClose = vi.fn();
    const event = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() };
    const idle = ProductDialog({ open: true, pending: false, title: '記分', onClose });
    invoke(find(idle, (element) => element.props.onKeyDown !== undefined), 'onKeyDown', event);
    expect(onClose).toHaveBeenCalledTimes(1);
    invoke(find(idle, (element) => element.props['aria-busy'] !== undefined || element.props['aria-labelledby'] !== undefined), 'onClose');
    expect(onClose).toHaveBeenCalledTimes(2);
    const busy = ProductDialog({ open: true, pending: true, title: '記分', onClose });
    invoke(find(busy, (element) => element.props.onKeyDown !== undefined), 'onKeyDown', event);
    const maskDialog = find(busy, (element) => element.props['aria-busy'] === true);
    expect(maskDialog.props.onClose).toBeUndefined();
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(find(busy, (element) => element.type === 'button' && element.props['aria-label'] === '關閉').props.disabled).toBe(true);
  });

  it('operates +/-1, 0 and the stage target without exceeding score bounds', () => {
    let value = 7;
    const render = () => ScoreStepper({ id: 'score', name: 'scoreA', label: '藍隊', value,
      max: 21, showShortcuts: true, onValueChange: (next) => { value = next; } });
    invoke(find(render(), (element) => element.type === IconButton && element.props.icon === 'plus'));
    expect(value).toBe(8);
    invoke(find(render(), (element) => element.type === IconButton && element.props.icon === 'minus'));
    expect(value).toBe(7);
    invoke(find(render(), (element) => element.type === Button && element.props.children === 0));
    expect(value).toBe(0);
    expect(find(render(), (element) => element.type === IconButton && element.props.icon === 'minus').props.disabled).toBe(true);
    invoke(find(render(), (element) => element.type === Button && element.props.children === 21));
    expect(value).toBe(21);
    expect(find(render(), (element) => element.type === IconButton && element.props.icon === 'plus').props.disabled).toBe(true);
    invoke(find(render(), (element) => element.type === Input), 'onChange', { target: { value: '99' } });
    expect(value).toBe(21);
  });

  it('requires editing a final result before showing finish and preserves every CAS field', async () => {
    const submit = vi.fn(async () => ({ error: null, savedAt: 123 }));
    const onSaved = vi.fn();
    let tree = card({ ...CARD, submitAction: submit, onSaved });
    expect(elements(tree).some((element) => element.props.name === 'finish')).toBe(false);
    invoke(find(tree, (element) => element.type === Button && element.props.children === '編輯終場'));
    tree = card({ ...CARD, submitAction: submit, onSaved });
    expect(find(tree, (element) => element.type === Button && element.props.name === 'finish').props.value).toBe('1');
    const form = new FormData();
    for (const element of elements(tree).filter((element) => element.type === 'input')) {
      if (typeof element.props.name === 'string') form.set(element.props.name, String(element.props.value));
    }
    form.set('scoreA', '13'); form.set('scoreB', '7'); form.set('finish', '1');
    await invoke(find(tree, (element) => element.type === 'form'), 'action', { error: null, savedAt: null }, form);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(form)).toMatchObject({ expectedRevision: '7', expectedStageId: 'stage',
      expectedMatchKey: 'se:r1:m1', expectedTeamAId: 'a', expectedTeamBId: 'b', expectedScoreA: '13',
      expectedScoreB: '8', expectedStatus: 'done', expectedEndScores: 'null', scoreA: '13', scoreB: '7', finish: '1' });
  });

  it('keeps reopen on the existing intent contract with stored scores', async () => {
    const submit = vi.fn(async () => ({ error: null, savedAt: 124 }));
    const tree = card({ ...CARD, matchId: 'reopen-card', submitAction: submit });
    const reopen = find(tree, (element) => element.type === Button && element.props.name === 'intent');
    expect(reopen.props.value).toBe('reopen');
    const form = new FormData();
    for (const element of elements(tree).filter((element) => element.type === 'input')) {
      if (typeof element.props.name === 'string') form.set(element.props.name, String(element.props.value));
    }
    form.set('intent', String(reopen.props.value));
    await invoke(find(tree, (element) => element.type === 'form'), 'action', hooks.state, form);
    expect(Object.fromEntries(form)).toMatchObject({ intent: 'reopen', scoreA: '13', scoreB: '8', expectedStatus: 'done' });
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('blocks stale-target retries and leaves ordinary validation errors retryable', () => {
    hooks.state.error = '這場比賽的資料已更新，請重新整理頁面後再試。';
    let tree = card({ ...CARD, status: 'playing' });
    expect(elements(tree).filter((element) => element.props.type === 'submit').every((element) => element.props.disabled === true)).toBe(true);
    expect(elements(tree).some((element) => element.type === Button && element.props.children === '重新整理')).toBe(true);
    hooks.state.error = '同分無法結束比賽';
    tree = card({ ...CARD, status: 'playing' });
    expect(elements(tree).filter((element) => element.props.type === 'submit').every((element) => element.props.disabled === false)).toBe(true);
  });

});

it('F9 restores the conflict draft after refresh and remount, and clears it on success', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  const moved = '這場比賽的資料已更新，請重新整理頁面後再試。';
  const submit = vi.fn().mockResolvedValue({ error: moved, savedAt: null });
  const props = { ...CARD, matchId: 'conflict-draft', status: 'playing' as const, submitAction: submit };
  const form = formOf(card(props)); form.set('scoreA', '9'); form.set('scoreB', '4'); form.set('endA', '2'); form.set('endB', '0');
  await invoke(find(card(props), (element) => element.type === 'form'), 'action', { error: null, savedAt: null }, form);
  expect(hooks.refresh).toHaveBeenCalledTimes(1);
  expect(storage.size).toBe(1);
  hooks.values = []; hooks.effects = [];
  card({ ...props, scoreA: 6 }); hooks.effects.forEach((effect) => effect());
  const restored = card({ ...props, scoreA: 6 });
  const editor = find(restored, (element) => element.props.teamA === CARD.teamA && element.props.scoreA !== undefined);
  expect(editor.props).toMatchObject({ scoreA: 9, scoreB: 4 });
  expect(find(restored, (element) => element.type === Callout).props.body).toBe(moved);
  submit.mockResolvedValue({ error: null, savedAt: 42 });
  await invoke(find(restored, (element) => element.type === 'form'), 'action', { error: null, savedAt: null }, form);
  expect(storage.size).toBe(0);
  vi.unstubAllGlobals();
});

it('requires cancel start confirmation and maps a scored race to the approved copy', async () => {
  const props = { ...CARD, matchId: 'cancel-race', status: 'playing' as const, scoreA: 0, scoreB: 0, actualStartedAt: STARTED_AT, court: 2 };
  invoke(find(card(props), e => e.type === Button && e.props.children === '取消開始'));
  let tree = card(props), button = find(tree, e => e.type === Button && typeof e.props.formAction === 'function');
  expect(button.props.disabled).toBe(true);
  await invoke(button, 'formAction', START_INITIAL, formOf(tree));
  expect(hooks.setMatchStart).not.toHaveBeenCalled();
  invoke(find(tree, e => e.type === 'input' && e.props.type === 'checkbox'), 'onChange', { target: { checked: true } });
  tree = card(props); button = find(tree, e => e.type === Button && typeof e.props.formAction === 'function');
  expect(button.props.disabled).toBe(false);
  hooks.setMatchStart.mockResolvedValue({ ...START_INITIAL, error: '這場比賽已有比分，無法復原為待賽，請用記分卡更正。' });
  await invoke(button, 'formAction', START_INITIAL, formOf(tree));
  expect(hooks.setMatchStart).toHaveBeenCalledOnce();
  expect(JSON.stringify(card(props))).toContain('這場已輸入比分，無法取消開始。');
});
