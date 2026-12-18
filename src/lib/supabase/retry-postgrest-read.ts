export function retryPostgrestRead(supabaseUrl: string, upstreamFetch: typeof fetch): typeof fetch {
  const restUrl = new URL('rest/v1/', supabaseUrl.endsWith('/') ? supabaseUrl : supabaseUrl + '/');

  return async (input, init) => {
    const response = await upstreamFetch(input, init);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (response.status !== 401 || !/^(GET|HEAD)$/i.test(method)) return response;

    const { origin, pathname: path } = new URL(input instanceof Request ? input.url : input);
    if (origin !== restUrl.origin || !path.startsWith(restUrl.pathname) ||
        path.startsWith(restUrl.pathname + 'rpc/')) return response;

    const error = await response.clone().json().catch(() => null);
    if (error?.code !== 'PGRST303') return response;

    let ok = false;
    try {
      // Opt out of Next.js request memoization so the retry reaches PostgREST.
      const signal = init?.signal ?? (input instanceof Request ? input.signal : new AbortController().signal);
      const retry = await upstreamFetch(input, { ...init, signal });
      ok = retry.ok;
      return retry;
    } finally {
      console.warn('[supabase] PGRST303 retried', { path, ok });
    }
  };
}
