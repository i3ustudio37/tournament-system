/** Shared deadline for optional public-page sections. */
export const PUBLIC_SECONDARY_READ_TIMEOUT_MS = 3000;

export async function withAbortTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>, ms: number, label: string,
): Promise<T> {
  const controller = new AbortController();
  return withTimeout(run(controller.signal), ms, label, () => controller.abort());
}

/** `onTimeout` runs after the deadline rejects, e.g. to abort the read. */
export async function withTimeout<T>(
  promise: Promise<T>, ms: number, label: string, onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out`));
          onTimeout?.();
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
