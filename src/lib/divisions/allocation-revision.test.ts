import { describe, expect, it } from 'vitest';
import {
  allocationRevisionFrom,
  reduceAllocationRevision,
  revisionForAllocation,
  type AllocationRevision,
  type DivisionWrite,
} from './allocation-revision';

const start = (kind: DivisionWrite['kind'], sent?: number) => ({
  type: 'start' as const,
  request: { kind, divisionId: 'A', editorInstance: 'editor-A', sent },
});
const snapshot = (revision: number) => ({ type: 'snapshot' as const, snapshot: { revision } });
const success = (revision?: number) => ({ type: 'finish' as const, result: { kind: 'success' as const, revision } });
type State = AllocationRevision<{ revision: number }>;
type Event = Parameters<typeof reduceAllocationRevision<{ revision: number }>>[1];
const sequence = (...events: Event[]) => events.reduce(reduceAllocationRevision, allocationRevisionFrom({ revision: 5 }) as State);

describe('division allocation revision', () => {
  it('settles a ticket before admitting only the highest pending complete snapshot', () => {
    const inFlight = sequence(start('rename'), snapshot(6), snapshot(8), snapshot(7));
    expect(inFlight).toMatchObject({
      snapshot: { revision: 5 }, pending: { revision: 8 }, highWater: 8, tail: 5, epoch: 0,
      ticket: { base: 5, highWater: 5, epoch: 0, broken: false },
    });
    const finished = reduceAllocationRevision(inFlight, success(6));
    expect(finished).toMatchObject({
      snapshot: { revision: 8 }, pending: null, ticket: null, origin: 8, tail: 8,
      highWater: 8, epoch: 1, broken: false, writes: [],
    });
    expect(revisionForAllocation(finished, 'B', 5)).toBeNull();
    expect(revisionForAllocation(finished, 'B', 8)).toBe(8);
  });

  it('fills a matching complete snapshot without resetting the proven chain', () => {
    const state = sequence(start('allocation', 5), snapshot(6), success(6));
    expect(state).toMatchObject({
      snapshot: { revision: 6 }, origin: 5, tail: 6, epoch: 0, broken: false,
      writes: [{ revision: 6, kind: 'allocation', divisionId: 'A', editorInstance: 'editor-A' }],
    });
    expect(revisionForAllocation(state, 'B', 5)).toBe(6);
    expect(revisionForAllocation(state, 'A', 5)).toBeNull();
    expect(revisionForAllocation(state, 'A', 6)).toBe(6);
  });

  it('invalidates the chain on delete without making the inferred lower bound a CAS token', () => {
    const state = sequence(start('delete', 5), success(), snapshot(5));
    expect(state).toMatchObject({
      snapshot: { revision: 5 }, broken: true, tail: 5, highWater: 6, observed: 5, epoch: 0,
    });
    expect(revisionForAllocation(state, 'B', 5)).toBeNull();
    const next = reduceAllocationRevision(state, snapshot(6));
    expect(next).toMatchObject({ origin: 6, tail: 6, observed: 6, broken: false, epoch: 1 });
    expect(revisionForAllocation(next, 'B', 6)).toBe(6);
  });

  it.each(['rejected', 'locked', 'conflict', 'unknown'] as const)(
    'settles the %s allocation outcome with the correct chain and group block',
    (kind) => {
      const state = sequence(start('allocation', 5), { type: 'finish', result: { kind, error: 'write failed' } });
      expect(state).toMatchObject({
        broken: kind === 'conflict' || kind === 'unknown',
        highWater: kind === 'conflict' ? 6 : 5,
        observed: 5, tail: 5, ticket: null,
      });
      expect(state.blocks.A?.kind).toBe(kind === 'unknown' || kind === 'locked' ? kind : undefined);
      expect(revisionForAllocation(state, 'B', 5)).toBe(kind === 'conflict' ? null : 5);
    },
  );
});
