import type { DivisionDraft } from './board';

export interface DivisionWrite {
  kind: 'rename' | 'details' | 'allocation' | 'add' | 'copy' | 'delete';
  divisionId: string | null;
  editorInstance: string | null;
}

export interface AllocationFailure {
  kind: 'rejected' | 'conflict' | 'locked' | 'unknown';
  error: string;
}

type WriteResult =
  | { kind: 'success'; revision?: number; createdDivisionId?: string }
  | (AllocationFailure & { revision?: number });

type WriteRequest = DivisionWrite & { sent?: number; allocation?: DivisionDraft };

interface Ticket extends WriteRequest {
  base: number;
  epoch: number;
  highWater: number;
  broken: boolean;
}

export interface AllocationRevision<Snapshot> {
  snapshot: Snapshot;
  pending: Snapshot | null;
  ticket: Ticket | null;
  origin: number;
  tail: number;
  epoch: number;
  broken: boolean;
  highWater: number;
  observed: number;
  writes: ReadonlyArray<DivisionWrite & { revision: number }>;
  blocks: Readonly<Record<string, AllocationFailure | undefined>>;
}

export function allocationRevisionFrom<Snapshot extends { revision: number }>(
  snapshot: Snapshot,
): AllocationRevision<Snapshot> {
  return {
    snapshot,
    pending: null,
    ticket: null,
    origin: snapshot.revision,
    tail: snapshot.revision,
    epoch: 0,
    broken: false,
    highWater: snapshot.revision,
    observed: snapshot.revision,
    writes: [],
    blocks: {},
  };
}

export function isAllocationRevision(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

function receiveSnapshot<Snapshot extends { revision: number }>(
  state: AllocationRevision<Snapshot>,
  snapshot: Snapshot,
): AllocationRevision<Snapshot> {
  const { revision } = snapshot;
  if (revision < state.tail || revision < state.highWater) return state;
  if (state.ticket) {
    return { ...state, pending: snapshot, observed: revision, highWater: revision };
  }
  if (revision === state.tail) {
    return state.broken || snapshot === state.snapshot ? state : { ...state, snapshot };
  }
  return {
    ...state,
    snapshot,
    origin: revision,
    tail: revision,
    epoch: state.epoch + 1,
    highWater: revision,
    observed: revision,
    broken: false,
    writes: [],
  };
}

type Event<Snapshot> =
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'start'; request: WriteRequest }
  | { type: 'finish'; result: WriteResult };

export function reduceAllocationRevision<Snapshot extends { revision: number }>(
  state: AllocationRevision<Snapshot>,
  event: Event<Snapshot>,
): AllocationRevision<Snapshot> {
  if (event.type === 'snapshot') return receiveSnapshot(state, event.snapshot);
  if (event.type === 'start') {
    return {
      ...state,
      ticket: {
        ...event.request,
        base: state.tail,
        epoch: state.epoch,
        highWater: state.highWater,
        broken: state.broken,
      },
    };
  }

  const { ticket, pending } = state;
  if (!ticket) return state;
  const result = event.result;
  let next = { ...state, ticket: null, pending: null };
  if (result.kind === 'success') {
    const { base, sent, kind, divisionId, editorInstance } = ticket;
    const observed = isAllocationRevision(result.revision) ? result.revision : state.observed;
    const localMetadata = kind === 'rename' || kind === 'details';
    const minimum = localMetadata || kind === 'add' ? ticket.highWater + 1
      : kind === 'delete' && sent !== undefined ? sent + 1
      : 0;
    const highWater = Math.max(state.highWater, observed, minimum);
    const continues = !ticket.broken && !state.broken && ticket.epoch === state.epoch
      && state.tail === base && result.revision === base + 1 && isAllocationRevision(result.revision)
      && highWater === result.revision
      && (localMetadata || ((kind === 'allocation' || kind === 'copy') && sent === base));
    next = {
      ...next,
      observed: Math.max(state.observed, observed),
      highWater,
      broken: !continues,
      tail: continues ? result.revision! : state.tail,
      writes: continues ? [...state.writes, {
        revision: result.revision!,
        kind,
        divisionId: kind === 'copy' ? result.createdDivisionId ?? null : divisionId,
        editorInstance,
      }] : state.writes,
    };
  } else if (result.kind === 'conflict') {
    next.broken = true;
    if (ticket.sent !== undefined) next.highWater = Math.max(state.highWater, ticket.sent + 1);
  } else if (result.kind === 'unknown') {
    next.broken = true;
    if (isAllocationRevision(result.revision)) {
      next.highWater = Math.max(state.highWater, result.revision);
      next.observed = Math.max(state.observed, result.revision);
    }
  }
  if (ticket.kind === 'allocation' && ticket.divisionId !== null
    && (result.kind === 'unknown' || result.kind === 'locked')) {
    next.blocks = { ...state.blocks, [ticket.divisionId]: result };
  }

  return pending ? receiveSnapshot(next, pending) : next;
}

/** Null means an observed version is newer than an unproven pairing. */
export function revisionForAllocation(
  state: AllocationRevision<{ revision: number }>,
  divisionId: string,
  pairedRevision: number,
): number | null {
  if (!state.broken && state.highWater === state.tail
    && pairedRevision >= state.origin && pairedRevision <= state.tail
    && !state.writes.some((write) =>
      write.kind === 'allocation' && write.divisionId === divisionId && write.revision > pairedRevision)) {
    return state.tail;
  }
  return state.highWater > pairedRevision ? null : pairedRevision;
}
