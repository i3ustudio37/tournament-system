export const INTRO_CONTENT_LIMIT = 128 * 1024;
export const INTRO_ASSET_LIMIT = 20;
export const INTRO_IMAGE_BYTES = 1024 * 1024;
export const INTRO_IMAGE_SIDE = 1600;
export const INTRO_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type IntroImageMime = typeof INTRO_IMAGE_MIMES[number];

const contexts = {
  blocks: ['paragraph', 'h2', 'h3', 'h4', 'ul', 'ol', 'table', 'image', 'youtube'],
  inline: ['text', 'br', 'strong', 'link'],
  link: ['text', 'br', 'strong'],
  strong: ['text', 'br'],
  list: ['li'],
  item: ['paragraph', 'ul', 'ol'],
  table: ['tr'],
  row: ['td', 'th'],
  cell: ['paragraph', 'ul', 'ol'],
} as const;

type Context = keyof typeof contexts;
type Kind = typeof contexts[Context][number];
type Container = Exclude<Kind, 'text' | 'br' | 'image' | 'youtube' | 'link'>;
export type IntroNode =
  | { type: 'text'; text: string }
  | { type: 'br' }
  | { type: 'image'; assetId: string; alt: string }
  | { type: 'youtube'; videoId: string }
  | { type: 'link'; href: string; children: IntroNode[] }
  | { type: Container; children: IntroNode[] };
export interface IntroContent {
  version: 1;
  blocks: IntroNode[];
}
export const EMPTY_INTRO_CONTENT: IntroContent = { version: 1, blocks: [] };

const childrenOf: Record<Container, Context> = {
  paragraph: 'inline', h2: 'inline', h3: 'inline', h4: 'inline', strong: 'strong',
  ul: 'list', ol: 'list', li: 'item', table: 'table', tr: 'row', th: 'cell', td: 'cell',
};

export function isIntroAssetId(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36
    && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
}

export function isIntroVideoId(value: unknown): value is string {
  return typeof value === 'string' && value.length === 11 && !/[^a-z0-9_-]/i.test(value);
}

export function isIntroImageMime(value: unknown): value is IntroImageMime {
  return INTRO_IMAGE_MIMES.some((mime) => mime === value);
}

// Keep these serialization rules in sync with private.normalize_intro_https_url.
// The editor uses the browser URL parser first to encode international links.
export function normalizeIntroHttps(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048 || /[^!-~]|[\\<>"`{}|^]|%(?![0-9a-f]{2})/i.test(value)) return null;
  const parts = /^https:\/\/(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?([/?#].*)?$/i.exec(value);
  if (!parts) return null;
  const host = parts[1].toLowerCase();
  const port = Number(parts[2] ?? 443);
  if (port > 65535) return null;
  if (host.startsWith('[')) {
    try { new URL(`https://${host}`); } catch { return null; }
  } else if (host.length > 254 || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.?$/.test(host)) {
    return null;
  }
  if (/(^|\.)([0-9]+|0x[0-9a-f]*)\.?$/.test(host)
    && (!/^(0|[1-9][0-9]{0,2})(\.(0|[1-9][0-9]{0,2})){3}$/.test(host)
      || host.split('.').some((part) => Number(part) > 255))) return null;
  const suffix = parts[3] ?? '/';
  return `https://${host}${port === 443 ? '' : `:${port}`}${suffix.startsWith('/') ? '' : '/'}${suffix}`;
}

export function introLinkFromInput(value: string): string | null {
  if (!/^https:\/\/[^/?#]+/i.test(value) || /[\u0000-\u0020\u007f-\u009f\\]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return url.username || url.password ? null : normalizeIntroHttps(url.href);
  } catch {
    return null;
  }
}

export function youtubeIdFromInput(value: string): string | null {
  const href = introLinkFromInput(value);
  if (!href) return null;
  const url = new URL(href);
  if (url.port) return null;
  if (url.hostname === 'youtu.be') {
    const id = url.pathname.slice(1);
    return isIntroVideoId(id) ? id : null;
  }
  if (!['youtube.com', 'www.youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com'].includes(url.hostname)) return null;
  const id = url.pathname === '/watch' ? url.searchParams.get('v') : /^\/(?:embed|shorts)\/([^/]+)$/.exec(url.pathname)?.[1];
  return isIntroVideoId(id) ? id : null;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanNodes(input: unknown, context: Context, depth: number, budget: { left: number }, strict: boolean): IntroNode[] | null {
  if (!Array.isArray(input)) return null;
  const maximum = context === 'table' ? 50 : context === 'row' ? 12 : 200;
  if (input.length > maximum || (input.length > 0 && depth > 12)) return null;
  const output: IntroNode[] = [];
  for (const item of input) {
    if (--budget.left < 0) return null;
    const node = cleanNode(item, context, depth, budget, strict);
    if (node) output.push(node);
    else if (strict) return null;
  }
  if (output.length === 0 && ['list', 'table', 'row', 'item', 'cell', 'link'].includes(context)) return null;
  return output;
}

function cleanNode(input: unknown, context: Context, depth: number, budget: { left: number }, strict: boolean): IntroNode | null {
  if (!object(input) || typeof input.type !== 'string' || !contexts[context].some((kind) => kind === input.type)) return null;
  const type = input.type as Kind;
  const keys = Object.keys(input).length;
  switch (type) {
    case 'text':
      return keys === 2 && typeof input.text === 'string' && input.text.length > 0 && !input.text.includes('\0')
        ? { type, text: input.text } : null;
    case 'br': return keys === 1 ? { type } : null;
    case 'image':
      return keys === 3 && isIntroAssetId(input.assetId) && typeof input.alt === 'string' && !input.alt.includes('\0')
        ? { type, assetId: input.assetId.toLowerCase(), alt: input.alt } : null;
    case 'youtube': return keys === 2 && isIntroVideoId(input.videoId) ? { type, videoId: input.videoId } : null;
    case 'link': {
      if (keys !== 3) return null;
      const href = normalizeIntroHttps(input.href);
      const children = cleanNodes(input.children, 'link', depth + 1, budget, strict);
      return href && children ? { type, href, children } : null;
    }
    default: {
      if (keys !== 2) return null;
      const children = cleanNodes(input.children, childrenOf[type], depth + 1, budget, strict);
      return children ? { type, children } : null;
    }
  }
}

function parse(value: unknown, strict: boolean): IntroContent | null {
  if (!object(value) || value.version !== 1 || Object.keys(value).length !== 2) return null;
  const blocks = cleanNodes(value.blocks, 'blocks', 1, { left: 200 }, strict);
  return blocks ? { version: 1, blocks } : null;
}

export function validateIntroContent(raw: unknown): IntroContent | null {
  if (typeof raw !== 'string' || raw.length > INTRO_CONTENT_LIMIT || new TextEncoder().encode(raw).length > INTRO_CONTENT_LIMIT) return null;
  try {
    const content = parse(JSON.parse(raw), true);
    if (content === null) return null;
    const bytes = new TextEncoder().encode(JSON.stringify(content)).length;
    // jsonb renders one space after each comma and object colon.
    const overhead = (value: IntroContent | IntroNode): number => {
      const keys = Object.keys(value).length;
      const children = 'blocks' in value ? value.blocks : 'children' in value ? value.children : [];
      return keys * 2 - 1 + Math.max(0, children.length - 1) + children.reduce((sum, child) => sum + overhead(child), 0);
    };
    return bytes + overhead(content) <= INTRO_CONTENT_LIMIT ? content : null;
  } catch {
    return null;
  }
}

export function readIntroContent(value: unknown): IntroContent {
  return parse(value, false) ?? EMPTY_INTRO_CONTENT;
}

export function introOwnerMediaPath(tournamentId: string, assetId: string): string {
  return `/t/${tournamentId}/intro/media/${assetId}`;
}
