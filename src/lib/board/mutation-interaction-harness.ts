import { createElement, startTransition, use, useEffect, useState, type ReactNode } from 'react';

function AfterRefresh({ response, children }: { response: Promise<void> | null; children?: ReactNode }) {
  if (response) use(response);
  return children;
}

/** Mirrors the router rendering its replacement tree in the refresh transition. */
export function delayedBoardRefresh(render: (fresh: boolean) => ReactNode) {
  let finish!: () => void;
  const response = new Promise<void>((resolve) => { finish = resolve; });
  let refresh!: () => void;
  function BoardUnderTest() {
    const [requested, setRequested] = useState(false);
    useEffect(() => { refresh = () => startTransition(() => setRequested(true)); }, []);
    return createElement(AfterRefresh, { response: requested ? response : null }, render(requested));
  }
  return { BoardUnderTest, refresh: () => refresh(), finish };
}
