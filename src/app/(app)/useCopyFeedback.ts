'use client';

import { useEffect, useState } from 'react';

type Result = 'idle' | 'copied' | 'failed';

/** Long enough to read, short enough that it does not look like a state. */
const FEEDBACK_MS = 2000;

export function useCopyFeedback() {
  const [result, setResult] = useState<Result>('idle');

  useEffect(() => {
    if (result === 'idle') return;

    const timer = window.setTimeout(() => setResult('idle'), FEEDBACK_MS);

    return () => window.clearTimeout(timer);
  }, [result]);

  async function copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  }

  return { result, copy };
}
