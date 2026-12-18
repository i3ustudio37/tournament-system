'use client';

import { unstable_rethrow } from 'next/navigation';

import { deleteTournament, type FormState } from './actions';
import { UNKNOWN_DELETE_ERROR } from './delete-messages';

export async function submitDelete(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  try {
    return await deleteTournament(previous, form);
  } catch (error) {
    unstable_rethrow(error);
    return { error: UNKNOWN_DELETE_ERROR, savedAt: null };
  }
}
