/**
 * Browser Supabase client.
 *
 * For Client Components only — the realtime scoreboard subscription, and any
 * interactive form that reads or writes as the signed-in operator. Server
 * Components, Server Actions and Route Handlers use `./server` instead; the two
 * are not interchangeable, because only the server client can see the request's
 * cookies.
 *
 * No `cookies` option is passed. `createBrowserClient` falls back to
 * `document.cookie` when both `getAll` and `setAll` are omitted, which is
 * exactly what we want: the session cookies it reads are the same ones the
 * proxy (`src/proxy.ts`) refreshes and `./server` writes, so both halves of the
 * app agree on where the session lives. Supplying a custom store here is the
 * usual way to end up with a browser that thinks it is signed in and a server
 * that does not.
 *
 * `createBrowserClient` is a singleton by default (`isSingleton`), so calling
 * this repeatedly during a render does not open a second realtime socket.
 */

import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';

import type { Database } from './database.types';
import { supabaseEnv } from './env';

export function createClient(): SupabaseClient<Database> {
  const { url, anonKey } = supabaseEnv();

  return createBrowserClient<Database>(url, anonKey);
}
