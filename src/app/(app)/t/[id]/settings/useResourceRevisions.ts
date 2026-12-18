'use client';

import { useEffect, useRef, useState } from 'react';
import type { ResourceWriteState } from '../resource-actions';

export function useResourceRevisions(tournamentId: string, serverRevision: number) {
  const writes = useRef(new Map<string, { revision: number; editedId?: string }>());
  const pending = useRef<Promise<{ error: string | null } | null> | null>(null);
  const currentServerRevision = useRef(serverRevision);
  const [deleted, setDeleted] = useState<ReadonlyMap<string, number>>(() => new Map());

  useEffect(() => {
    currentServerRevision.current = serverRevision;
  }, [serverRevision]);

  function latest(base: number, editedId?: string): number {
    // Only follow acknowledged writes from this step. A gap may be another tab's write.
    let revision = base;
    let write = writes.current.get(`${tournamentId}:${revision}`);
    while (write && (editedId === undefined || write.editedId !== editedId)) {
      revision = write.revision;
      write = writes.current.get(`${tournamentId}:${revision}`);
    }
    return revision;
  }

  function acknowledgeWrite(base: number, revision: number, editedId?: string) {
    if (revision > base) writes.current.set(`${tournamentId}:${base}`, { revision, editedId });
  }

  function enqueue(write: () => Promise<ResourceWriteState>, stopOnFailure = false): Promise<ResourceWriteState> {
    const previous = pending.current;
    const result = Promise.resolve(previous).then((failure) => {
      if (stopOnFailure && failure) {
        if (failure.error === null) throw new Error('Preceding resource write failed');
        return { error: failure.error, savedAt: null };
      }
      return write();
    });
    // Keep a failure visible to deletions already queued behind it. Later
    // user-initiated writes start a fresh queue once this batch has settled.
    const tail = result.then(
      async ({ error }) => (await previous) ?? (error ? { error } : null),
      async () => (await previous) ?? { error: null },
    );
    pending.current = tail;
    void tail.then(() => {
      if (pending.current === tail) pending.current = null;
    });
    return result;
  }

  function enqueueSingleRevisionWrite(write: () => Promise<ResourceWriteState>) {
    const base = currentServerRevision.current;
    return enqueue(async () => {
      const submittedRevision = latest(base);
      const result = await write();
      // The append and rename actions each commit one statement. The schedule
      // trigger advances once per transaction, including a batch court insert.
      // Count only that increment so other tabs' writes still leave a gap.
      if (!result.error) acknowledgeWrite(submittedRevision, submittedRevision + 1);
      return result;
    });
  }

  function enqueueDeletion(base: number, id: string, write: (revision: number) => Promise<ResourceWriteState>) {
    return enqueue(async () => {
      const revision = latest(base);
      const result = await write(revision);
      const nextRevision = result.revision;
      if (!result.error && nextRevision !== undefined && nextRevision > revision) {
        acknowledgeWrite(revision, nextRevision);
        setDeleted((previous) => new Map(previous).set(id, nextRevision));
      }
      return result;
    }, true);
  }

  function isDeleted(id: string, serverRevision: number) {
    return (deleted.get(id) ?? serverRevision) > serverRevision;
  }

  return { enqueue, enqueueDeletion, enqueueSingleRevisionWrite, latest, acknowledgeWrite, isDeleted };
}
