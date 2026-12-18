'use client';

/**
 * The live half of the public scoreboard, and the only stateful code on it.
 *
 * Everything visible is rendered on the server. This component holds no data of
 * its own: it decides *when* the server should be asked again, and calls
 * `router.refresh()`. That keeps one read model — the Server Component's — and
 * means a score entered at the desk reaches a phone at the piste without the
 * spectator touching anything, and without a second copy of the standings
 * arithmetic ever existing in the browser.
 *
 * Four failure modes it is built around, all of them real at a venue:
 *
 * **1. The notification is only a hint.** The page joins the private Realtime
 * channel `board:<code>` and listens for the broadcast `changed`. Migration
 * M18b (#181, `20261023091000_public_board_broadcast.sql`) sends that event
 * from statement triggers on `matches` and `stages` (insert, update AND delete),
 * once per public tournament per statement, with an empty payload: the page
 * never learns *what* changed, only that it should ask the server again. No
 * row data travels over the socket. The trigger is fail-soft by design (a
 * failed send is a database WARNING, never a failed organiser write), and M18b
 * can be rolled back on its own at any time. Active matches have a three-minute
 * backup poll when Realtime and HTTP are healthy. Without an active match, a
 * healthy connection relies on broadcast.
 *
 * **2. The socket drops.** Cellular at a sports field does. supabase-js
 * reconnects on its own, but the events that fired while it was down were never
 * delivered and never will be, so a *fresh* subscription is treated as a reason
 * to re-read rather than as a return to a known-good state. Until it is healthy
 * again, or while HTTP is offline, the poll runs every 15 seconds during an
 * active match and every three minutes otherwise. A refused join
 * (`CHANNEL_ERROR`) is treated like a drop. The browser's offline event also
 * marks the page offline immediately.
 *
 * **3. The tournament is unpublished mid-watch.** Nothing special happens here:
 * the next refresh re-runs the Server Component, `readPublicBoard` returns null
 * because the row no longer satisfies `is_public = true`, and the route calls
 * `notFound()`. The spectator lands on the same 404 a wrong slug gives, which is
 * the correct outcome — the link has been withdrawn.
 *
 * **4. The phone was left alone.** Background tabs skip automatic refreshes.
 * After 30 minutes without input, foreground tabs pause them too. Returning to
 * the foreground or dismissing the pause veil starts a fresh read.
 *
 * The client is `createClient()` from `@/lib/supabase/client`: the anon key, plus
 * the viewer's own session when they are signed in. Who may join
 * `board:<code>` is decided by the M18b SELECT policy on `realtime.messages`
 * (the code must belong to a tournament that is public right now); there is no
 * INSERT policy, so no browser can send on the channel. A service-role key here
 * would bypass that policy.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { Icon } from '@/ds';

import { createClient } from '@/lib/supabase/client';
import { canRefreshPublicBoard } from '@/lib/public/reachability';
import { purgeSnapshot } from '@/lib/public/offline-snapshots';
import { createRefreshController, type RefreshLink } from '@/lib/public/refresh-policy';
import styles from './board.module.css';
import { usePublishOffline, usePublishPause } from './phone/live-context';

type Link = RefreshLink;

const ACTIVITY_EVENTS = ['pointerdown', 'touchstart', 'keydown', 'wheel'] as const;
const CAPTURE_PASSIVE = { capture: true, passive: true };

const LINK_TEXT: Record<Link, string> = {
  connecting: '連線中',
  live: '即時更新中',
  offline: '連線中斷，重試中',
};

/**
 * False in the server-rendered HTML, true from the first client render on.
 *
 * `useState` + `useEffect` would do the same thing at the cost of a second
 * render pass, which is what `react-hooks/set-state-in-effect` objects to. The
 * store never changes, so `subscribe` has nothing to do.
 */
const NEVER_CHANGES = () => () => {};
const ON_CLIENT = () => true;
const ON_SERVER = () => false;

const LINK_DOT_CLASS: Record<Link, string> = {
  connecting: styles.liveDotConnecting,
  live: styles.liveDotLive,
  offline: styles.liveDotOffline,
};

/** Every match is over: the header stops claiming to be live (#195). */
const FINISHED_LABEL = '已完賽';

export interface LiveStatusCopy {
  tone: Link | 'finished';
  label: string;
}

/**
 * What the header says about the link. Once the tournament is complete the
 * connection no longer matters to the spectator, so it reads as finished, not as
 * a live feed. Exported so the wording is testable without rendering.
 */
export function liveStatusCopy({
  finished,
  link,
  httpOffline,
}: {
  finished: boolean;
  link: Link;
  httpOffline: boolean;
}): LiveStatusCopy {
  if (finished) return { tone: 'finished', label: FINISHED_LABEL };

  const tone: Link = httpOffline ? 'offline' : link;
  return { tone, label: LINK_TEXT[tone] };
}

/**
 * Both the first subscription and every reconnection need a fresh server
 * snapshot: SSR may have completed before the channel became active, and
 * changes during a disconnect are not replayed. Keeping the policy here also
 * makes the initial-subscription case independently testable.
 */
export function refreshPublicBoardAfterSubscribe(
  status: string,
  refresh: () => void,
): boolean {
  if (status !== 'SUBSCRIBED') return false;

  refresh();
  return true;
}

/** The private Realtime topic M18b notifies for one public code. */
export function publicBoardTopic(code: string): string {
  return `board:${code}`;
}

/** The only event M18b sends; its payload carries no data. */
export const PUBLIC_BOARD_EVENT = 'changed';

/**
 * Joins the private channel `board:<code>` and calls `onChanged` for each
 * `changed` broadcast. `private: true` makes Realtime check the M18b policy on
 * `realtime.messages` at join time; a public (non-private) channel of the same
 * name would accept anyone's broadcasts, so it must never be used here.
 * Exported so the channel shape is testable without a socket.
 */
export function subscribePublicBoard(
  supabase: Pick<SupabaseClient, 'channel'>,
  code: string,
  onChanged: () => void,
  onStatus: (status: string) => void,
): RealtimeChannel {
  return supabase
    .channel(publicBoardTopic(code), { config: { private: true } })
    .on('broadcast', { event: PUBLIC_BOARD_EVENT }, () => onChanged())
    .subscribe((status) => onStatus(status));
}

export interface LiveStatusProps {
  code: string;
  /** When the server read the data this page is showing, as an ISO timestamp. */
  readAt: string;
  /** Every playable match is over (`progress.complete`). */
  finished?: boolean;
  /** At least one match is in progress and the tournament is not complete. */
  active: boolean;
}

export function LiveStatus({ code, readAt, finished = false, active }: LiveStatusProps) {
  const router = useRouter();
  const [link, setLink] = useState<Link>('connecting');
  const [httpOffline, setHttpOffline] = useState(false);
  const [paused, setPaused] = useState(false);
  const status = liveStatusCopy({ finished, link, httpOffline });
  const refreshController = useRef<ReturnType<typeof createRefreshController> | null>(null);
  const resume = useCallback(() => refreshController.current?.resume(), []);
  // The phone header and veil share the single poller's state.
  usePublishOffline(httpOffline);
  usePublishPause(paused, resume);

  /*
   * `readAt` is a UTC instant, and the time a spectator wants is the time on
   * their own phone. Formatting it during the server render would put the
   * server's zone into the HTML and the device's zone into the hydration, which
   * is a mismatch for every user outside that zone — so the server renders a
   * placeholder and the browser fills it in.
   */
  const mounted = useSyncExternalStore(NEVER_CHANGES, ON_CLIENT, ON_SERVER);
  const clock = mounted
    ? new Date(readAt).toLocaleTimeString('zh-Hant', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : null;

  useEffect(() => {
    let checking: AbortController | null = null;
    let probeTimeout: ReturnType<typeof setTimeout> | undefined;
    function probe() {
      const controller = new AbortController();
      checking = controller;
      const timeout = setTimeout(() => controller.abort(), 5_000);
      probeTimeout = timeout;
      // Next falls back to a document navigation if its RSC fetch fails. An
      // offline HEAD probe leaves this page alive for the next poll instead.
      void canRefreshPublicBoard(
        window.location.pathname + window.location.search,
        controller.signal,
        () => purgeSnapshot(code),
      )
        .then((reachable) => {
          if (checking !== controller) return;
          setHttpOffline(!reachable);
          if (reachable) router.refresh();
        })
        .finally(() => {
          clearTimeout(timeout);
          if (checking === controller) checking = null;
        });
    }

    const controller = createRefreshController({
      isVisible: () => document.visibilityState === 'visible',
      isChecking: () => checking !== null,
      onRefresh: probe,
      onPausedChange: setPaused,
    });
    refreshController.current = controller;

    function resumeOnKeyDown(event: KeyboardEvent) {
      if (!controller.isPaused()) return;
      event.preventDefault();
      event.stopPropagation();
      controller.resume();
    }

    function cancelProbe() {
      checking?.abort();
      checking = null;
      clearTimeout(probeTimeout);
    }

    const onOffline = () => {
      // A probe sent before the offline event cannot confirm the new connection.
      cancelProbe();
      setHttpOffline(true);
    };
    for (const event of ACTIVITY_EVENTS) {
      document.addEventListener(event, controller.recordActivity, CAPTURE_PASSIVE);
    }
    document.addEventListener('keydown', resumeOnKeyDown, true);
    document.addEventListener('visibilitychange', controller.visibilityChanged);
    window.addEventListener('online', controller.requestRefresh);
    window.addEventListener('offline', onOffline);

    const supabase = createClient();
    const refresh = () => {
      if (refreshController.current === controller) controller.requestRefresh();
    };
    const channel = subscribePublicBoard(supabase, code, refresh, (status) => {
      if (refreshController.current !== controller) return;
      if (refreshPublicBoardAfterSubscribe(status, controller.requestRefresh)) {
        setLink('live');
        return;
      }

      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        setLink('offline');
      }
    });

    return () => {
      refreshController.current = null;
      for (const event of ACTIVITY_EVENTS) {
        document.removeEventListener(event, controller.recordActivity, true);
      }
      document.removeEventListener('keydown', resumeOnKeyDown, true);
      document.removeEventListener('visibilitychange', controller.visibilityChanged);
      window.removeEventListener('online', controller.requestRefresh);
      window.removeEventListener('offline', onOffline);
      void supabase.removeChannel(channel);
      controller.dispose();
      cancelProbe();
    };
  }, [code, router]);

  useEffect(() => {
    refreshController.current?.configure({ active, link, httpOffline });
  }, [active, link, httpOffline, code, router]);

  const dotClass = status.tone === 'finished'
    ? styles.liveDotFinished
    : LINK_DOT_CLASS[status.tone];

  return (
    <p
      className={`no-print tnum ${styles.liveStatus}`}
    >
      <span
        className={styles.liveItem}
        aria-live="polite"
      >
        <span
          aria-hidden="true"
          className={`${styles.liveDot} ${dotClass} ${status.tone === 'live' ? 'bocce-live-pulse' : ''}`}
        />
        {/* The label is kept for screen readers when the header shows only the dot. */}
        <span className={styles.liveLabel}>
          {status.label}
          {finished && <>・資料更新於 {clock ?? '—'}</>}
        </span>
      </span>

      {!finished && (
        <span className={`${styles.liveItem} ${styles.liveTime}`}>
          <Icon name="5071-refresh" size={22} />
          {/* Blank until the effect runs; see the hydration note above. */}
          資料更新於 {clock ?? '—'}
        </span>
      )}

      {!finished && status.tone === 'offline' && (
        <span className={styles.liveNote}>網路不穩時畫面可能不是最新的，恢復連線後會自動更新。</span>
      )}
    </p>
  );
}
