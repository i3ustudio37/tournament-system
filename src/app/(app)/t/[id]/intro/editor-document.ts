import type { JSONContent } from '@tiptap/react';
import createDOMPurify from 'dompurify';
import { introLinkFromInput, type IntroContent, type IntroNode } from '@/lib/intro/content';

const tiptap: Record<string, string> = {
  br: 'hardBreak', ul: 'bulletList', ol: 'orderedList', li: 'listItem', table: 'table',
  tr: 'tableRow', th: 'tableHeader', td: 'tableCell', paragraph: 'paragraph',
};
const documentTags = Object.fromEntries(Object.entries(tiptap).map(([type, node]) => [node, type])) as Record<string, IntroNode['type']>;

export function toEditorDocument(document: IntroContent): JSONContent {
  return { type: 'doc', content: document.blocks.length === 0 ? [{ type: 'paragraph' }] : document.blocks.flatMap((block) => encodeNode(block)) };
}

function encodeNode(node: IntroNode, marks: JSONContent['marks'] = []): JSONContent[] {
  switch (node.type) {
    case 'text': return [{ type: 'text', text: node.text, marks }];
    case 'br': return [{ type: 'hardBreak' }];
    case 'link': return node.children.flatMap((child) => encodeNode(child, [...marks, { type: 'link', attrs: { href: node.href } }]));
    case 'strong': return node.children.flatMap((child) => encodeNode(child, [...marks, { type: 'bold' }]));
    case 'image': return [{ type: 'introImage', attrs: { assetId: node.assetId, alt: node.alt } }];
    case 'youtube': return [{ type: 'introVideo', attrs: { videoId: node.videoId } }];
    case 'h2': case 'h3': case 'h4': return [{ type: 'heading', attrs: { level: Number(node.type[1]) }, content: node.children.flatMap((child) => encodeNode(child)) }];
    default: return [{ type: tiptap[node.type], content: node.children.flatMap((child) => encodeNode(child)) }];
  }
}

function decodeNode(node: JSONContent): IntroNode[] {
  if (node.type === 'introImage') return [{ type: 'image', assetId: node.attrs?.assetId, alt: node.attrs?.alt ?? '' }];
  if (node.type === 'introVideo') return [{ type: 'youtube', videoId: node.attrs?.videoId }];
  if (node.type === 'hardBreak') return [{ type: 'br' }];
  if (node.type === 'text' && node.text) {
    let entry: IntroNode = { type: 'text', text: node.text };
    if (node.marks?.some((mark) => mark.type === 'bold')) entry = { type: 'strong', children: [entry] };
    const href = node.marks?.find((mark) => mark.type === 'link')?.attrs?.href;
    if (typeof href === 'string') entry = { type: 'link', href, children: [entry] };
    return [entry];
  }
  const type = node.type === 'heading' ? `h${node.attrs?.level}` : documentTags[node.type ?? ''];
  if (!type || !['h2', 'h3', 'h4', 'paragraph', 'ul', 'ol', 'li', 'table', 'tr', 'td', 'th'].includes(type)) return [];
  const children: IntroNode[] = [];
  for (const child of (node.content ?? []).flatMap(decodeNode)) {
    const previous = children.at(-1);
    if (child.type === 'link' && previous?.type === 'link' && child.href === previous.href) previous.children.push(...child.children);
    else children.push(child);
  }
  return [{ type: type as 'paragraph', children }];
}

export function fromEditorDocument(document: JSONContent): IntroContent {
  const blocks = (document.content ?? []).flatMap(decodeNode);
  const hasContent = blocks.some((block) => block.type !== 'paragraph' || block.children.length > 0);
  return { version: 1, blocks: hasContent ? blocks : [] };
}

const clipboardTags = ['h2', 'h3', 'h4', 'p', 'br', 'strong', 'b', 'ul', 'ol', 'li', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td'];

export function sanitizeIntroPaste(html: string): string {
  // Parsing into template.content keeps embedded sources inert until the
  // complete allowlist has run. Only the sanitized serialization is imported.
  const template = document.createElement('template');
  template.innerHTML = html;
  const root = template.content.ownerDocument.createElement('div');
  template.content.append(root);
  while (template.content.firstChild !== root) root.append(template.content.firstChild!);
  const purify = createDOMPurify(window);
  purify.sanitize(root, {
    IN_PLACE: true, ALLOWED_TAGS: ['div', ...clipboardTags], ALLOWED_ATTR: ['href'], ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false, FORBID_TAGS: ['img', 'picture', 'source', 'style', 'script', 'iframe', 'svg', 'math', 'form'],
    FORBID_CONTENTS: ['style', 'script', 'iframe', 'svg', 'math', 'form'],
  });
  for (const element of root.querySelectorAll('[href]')) {
    const href = element.tagName === 'A' ? introLinkFromInput(element.getAttribute('href') ?? '') : null;
    if (href) element.setAttribute('href', href);
    else element.removeAttribute('href');
  }
  return root.querySelector(clipboardTags.join(',')) ? root.innerHTML : '';
}
