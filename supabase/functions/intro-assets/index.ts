import { timingSafeEqual } from 'node:crypto';

// The website is compiled without Deno's ambient runtime types.
declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};

const bucket = 'tournament-intro-images';
const limit = 1024 * 1024;
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const extensions: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const storageBase = Deno.env.get('SUPABASE_URL');
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const gatewaySecret = Deno.env.get('INTRO_ASSET_GATEWAY_SECRET');
const cleanupSecret = Deno.env.get('INTRO_ASSET_CLEANUP_SECRET');

const mediaHeaders = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: mediaHeaders });
const missing = () => new Response(null, { status: 404, headers: mediaHeaders });

function matches(value: string | null, secret: string | undefined): boolean {
  if (!value || !secret) return false;
  const encoder = new TextEncoder();
  const a = encoder.encode(value);
  const b = encoder.encode(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

function id(value: string | null): value is string {
  return value?.length === 36 && idPattern.test(value);
}

function upstream(path: string, options: RequestInit = {}, token = serviceKey): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set('apikey', serviceKey!);
  headers.set('Authorization', `Bearer ${token}`);
  return fetch(`${storageBase}${path}`, { ...options, headers, redirect: 'error', signal: AbortSignal.timeout(20_000) });
}

async function rpc<T>(name: string, parameters: Record<string, unknown> = {}): Promise<T> {
  const response = await upstream(`/rest/v1/rpc/${name}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(parameters),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('rpc_failed');
  }
  return response.json();
}

async function owner(request: Request): Promise<string | null> {
  const token = request.headers.get('x-intro-user-token');
  if (!token) return null;
  const response = await upstream('/auth/v1/user', {}, token);
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const result = await response.json();
  return id(result.id) ? result.id : null;
}

function approvedKey(value: unknown, event: string, asset: string): value is string {
  const prefix = `tournaments/${event}/${asset}.`;
  return typeof value === 'string' && value.startsWith(prefix) && ['jpg', 'png', 'webp'].includes(value.slice(prefix.length));
}

async function boundedBytes(request: Request | Response): Promise<Uint8Array<ArrayBuffer> | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const output = new Uint8Array(limit);
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (bytes + value.byteLength > limit) {
        await reader.cancel();
        return null;
      }
      output.set(value, bytes);
      bytes += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return bytes ? output.subarray(0, bytes) : null;
}

async function digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function download(key: string): Promise<Response> {
  return upstream(`/storage/v1/object/authenticated/${bucket}/${key}`);
}

async function absent(response: Response): Promise<boolean> {
  if (response.status === 404) {
    await response.body?.cancel();
    return true;
  }
  // Older Storage API versions expose the authoritative object-missing status
  // inside the JSON error while using HTTP 400 on the authenticated endpoint.
  if (response.status === 400) {
    const error = await response.json().catch(() => null);
    return String(error?.statusCode) === '404' && (error.error === 'not_found' || error.error === 'NoSuchKey');
  }
  await response.body?.cancel();
  return false;
}

async function upload(request: Request, p_event: string, p_owner: string, p_asset: string): Promise<Response> {
  const p_batch = request.headers.get('x-intro-batch');
  const p_mime = request.headers.get('Content-Type');
  const p_width = Number(request.headers.get('x-intro-width'));
  const p_height = Number(request.headers.get('x-intro-height'));
  if (!id(p_batch) || !p_mime || !Object.hasOwn(extensions, p_mime)
    || ![p_width, p_height].every((side) => Number.isInteger(side) && side >= 1 && side <= 1600)) return json({ code: 'invalid' }, 400);
  const bytes = await boundedBytes(request);
  if (!bytes) return json({ code: 'invalid' }, 400);
  const p_digest = await digest(bytes);
  const batch = { p_event, p_asset, p_batch, p_digest };
  const claim = await rpc<{ result?: 'write' | 'committed' | 'ready'; key?: string; code?: string }>('claim_tournament_intro_asset_v1', {
    ...batch, p_owner, p_mime, p_width, p_height, p_bytes: bytes.byteLength,
  });
  if (!claim.result) return json({ code: claim.code ?? 'unavailable' }, 409);
  if (claim.result === 'write') {
    if (!approvedKey(claim.key, p_event, p_asset) || claim.key !== `tournaments/${p_event}/${p_asset}.${extensions[p_mime]}`) {
      throw new Error('invalid_storage_key');
    }
    const response = await upstream(`/storage/v1/object/${bucket}/${claim.key}`, {
      method: 'POST', headers: { 'Content-Type': p_mime, 'x-upsert': 'false' }, body: bytes,
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      const code = error?.code ?? error?.error;
      // Storage rejects these before object creation. Timeouts, infrastructure
      // failures and ambiguous responses leave the batch in flight.
      if (([415, 422].includes(response.status) && code === 'InvalidMimeType')
        || (response.status === 404 && code === 'NoSuchBucket')) {
        await rpc<boolean>('report_tournament_intro_asset_write_v1', { ...batch, p_result: 'failed' });
      }
      return json({ code: 'upload_failed' }, 502);
    }
    await response.body?.cancel();
    if (!await rpc<boolean>('report_tournament_intro_asset_write_v1', { ...batch, p_result: 'committed' })) {
      return json({ code: 'upload_failed' }, 502);
    }
  }
  const result = await rpc<{ assetId?: string; count?: number; code?: string }>('finalize_tournament_intro_asset_v1', { ...batch, p_owner });
  return json(result, result.assetId ? 200 : 409);
}

async function media(p_slug: string | null, p_event: string | null, p_owner: string | null, p_asset: string): Promise<Response> {
  const entry = await rpc<{ key: string; mime: string } | null>('get_tournament_intro_asset_media_v1', { p_slug, p_event, p_owner, p_asset });
  if (!entry || !Object.hasOwn(extensions, entry.mime)) return missing();
  const event = entry.key.split('/')[1];
  if (!id(event) || (p_event !== null && p_event !== event) || !approvedKey(entry.key, event, p_asset)) return missing();
  const response = await download(entry.key);
  if (!response.ok) {
    await response.body?.cancel();
    return missing();
  }
  return new Response(response.body, { headers: { ...mediaHeaders, 'Content-Type': entry.mime } });
}

type OgProjection = { code: string } & (
  { name: string; dates: string[] } | { assetId: string; eventId: string; key: string; mime: string }
);

async function ogMedia(slug: string): Promise<Response> {
  const entry = await rpc<OgProjection | null>('get_public_tournament_intro_og_v1', { p_slug: slug });
  if (entry === null || entry.code !== slug) return missing();
  if ('name' in entry) return json({ name: entry.name, dates: entry.dates });
  if (!id(entry.eventId) || !id(entry.assetId) || !Object.hasOwn(extensions, entry.mime)
      || !approvedKey(entry.key, entry.eventId, entry.assetId)) return json({ code: 'unavailable' }, 503);

  const response = await download(entry.key);
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return json({ code: 'unavailable' }, 503);
  }
  return new Response(response.body, { headers: { ...mediaHeaders, 'Content-Type': entry.mime } });
}

interface Job {
  tournament_id: string;
  asset_id: string;
  batch_id: string | null;
  claim_id: string;
  object_key: string | null;
  digest: string | null;
  write_state: 'unstarted' | 'in_flight' | 'committed' | 'failed';
}

async function removeJobObject(job: Job): Promise<boolean> {
  const { tournament_id: p_event, asset_id: p_asset, batch_id: p_batch, digest: p_digest, object_key: key } = job;
  if (key === null) return job.write_state === 'unstarted' && p_batch === null;
  if (!id(p_event) || !id(p_asset) || !approvedKey(key, p_event, p_asset)) return false;
  if (job.write_state === 'in_flight') {
    if (!id(p_batch) || !p_digest || !digestPattern.test(p_digest)) return false;
    const current = await download(key);
    if (!current.ok) {
      await current.body?.cancel();
      return false;
    }
    const bytes = await boundedBytes(current);
    if (!bytes || await digest(bytes) !== p_digest) return false;
    if (!await rpc<boolean>('report_tournament_intro_asset_write_v1', { p_event, p_asset, p_batch, p_digest, p_result: 'committed' })) return false;
  }
  const deleted = await upstream(`/storage/v1/object/${bucket}`, {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [key] }),
  });
  const removed = deleted.ok;
  await deleted.body?.cancel();
  return removed && await absent(await download(key));
}

async function drain(): Promise<Response> {
  const jobs = await rpc<Job[]>('claim_tournament_intro_asset_deletes_v1');
  let confirmed = 0;
  await Promise.all(jobs.slice(0, 20).map(async (job) => {
    const gone = await removeJobObject(job).catch(() => false);
    const accepted = await rpc<boolean>('confirm_tournament_intro_asset_delete_v1', {
      p_event: job.tournament_id, p_asset: job.asset_id, p_batch: job.batch_id, p_claim: job.claim_id, p_gone: gone,
    }).catch(() => false);
    if (gone && accepted) confirmed++;
  }));
  return json({ claimed: jobs.length, confirmed });
}

Deno.serve(async (request) => {
  if (!storageBase || !serviceKey || !gatewaySecret || !cleanupSecret || gatewaySecret === cleanupSecret) {
    return json({ code: 'unavailable' }, 503);
  }
  const action = request.headers.get('x-intro-action');
  if (!matches(request.headers.get('x-intro-secret'), action === 'drain' ? cleanupSecret : gatewaySecret)) {
    return json({ code: 'unauthorized' }, 401);
  }
  if (request.method !== 'POST') return json({ code: 'invalid' }, 405);
  try {
    if (action === 'drain') return await drain();
    const p_asset = request.headers.get('x-intro-asset');
    if (action === 'public-og') {
      const slug = request.headers.get('x-intro-slug');
      return slug && /^[a-z0-9-]{6,64}$/.test(slug) ? await ogMedia(slug) : missing();
    }
    if (action === 'public-media') {
      const p_slug = request.headers.get('x-intro-slug');
      return p_slug && /^[a-z0-9-]{6,64}$/.test(p_slug) && id(p_asset) ? await media(p_slug, null, null, p_asset) : missing();
    }
    if (action !== 'reserve' && action !== 'upload' && action !== 'owner-media') return json({ code: 'invalid' }, 400);
    const p_event = request.headers.get('x-intro-event');
    if (!id(p_event)) return missing();
    const p_owner = await owner(request);
    if (!p_owner) return missing();
    if (action === 'reserve') {
      const p_request = request.headers.get('x-intro-request');
      if (!id(p_request)) return json({ code: 'invalid' }, 400);
      const result = await rpc<{ assetId?: string; count?: number; code?: string }>('reserve_tournament_intro_asset_v1', {
        p_event, p_owner, p_request, p_asset: crypto.randomUUID(),
      });
      return json(result, result.assetId ? 200 : 409);
    }
    if (!id(p_asset)) return missing();
    if (action === 'owner-media') return await media(null, p_event, p_owner, p_asset);
    return await upload(request, p_event, p_owner, p_asset);
  } catch {
    return json({ code: 'unavailable' }, 503);
  }
});
