import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const svgDir = new URL('../../src/ds/icons/svg/', import.meta.url);
const slantTransform = 'translate(12 12) skewX(-10) translate(-12 -12)';
const shapeTags = new Set(['path', 'circle', 'rect', 'line', 'polyline']);
const { DOMParser } = new JSDOM().window;
const parser = new DOMParser();

function readGlyph(file) {
  const source = readFileSync(new URL(file, svgDir), 'utf8');
  const root = parser.parseFromString(source, 'image/svg+xml').documentElement;
  if (root.tagName !== 'svg') throw new Error(`${file}: expected an SVG root`);

  const slant = root.children.length === 1 && root.firstElementChild.tagName === 'g';
  const container = slant ? root.firstElementChild : root;
  if (slant && (container.attributes.length !== 1 || container.getAttribute('transform') !== slantTransform)) {
    throw new Error(`${file}: unexpected group attributes`);
  }

  const elements = Array.from(container.children, (element) => {
    if (!shapeTags.has(element.tagName) || element.children.length) {
      throw new Error(`${file}: unsupported element <${element.tagName}>`);
    }
    return {
      tag: element.tagName,
      attrs: Object.fromEntries(Array.from(element.attributes, ({ name, value }) => [name, value])),
    };
  });
  if (!elements.length) throw new Error(`${file}: no geometry`);
  return { slant, elements };
}

const names = readdirSync(svgDir).filter((file) => file.endsWith('.svg')).map((file) => file.slice(0, -4)).sort();
const nameUnion = names.map((name) => `  | '${name}'`).join('\n');
const entries = names.map((name) => [name, readGlyph(`${name}.svg`)]);
const definitions = entries.map(([name, { slant, elements }]) => {
  const shapes = elements.map(({ tag, attrs }) => `      { tag: '${tag}', attrs: ${JSON.stringify(attrs)} },`).join('\n');
  return `  '${name}': {\n    slant: ${slant},\n    elements: [\n${shapes}\n    ],\n  },`;
}).join('\n');

const output = `// 由 scripts/icons/build-glyphs.mjs 產生，勿手改

export type GlyphName =
${nameUnion};

type Glyph = {
  slant: boolean;
  elements: Array<{
    tag: 'path' | 'circle' | 'rect' | 'line' | 'polyline';
    attrs: Record<string, string | number>;
  }>;
};

export const GLYPH_SLANT_TRANSFORM = '${slantTransform}';

export const glyphs: Record<GlyphName, Glyph> = {
${definitions}
};
`;

if (process.argv[2] === '--stdout') {
  process.stdout.write(output);
} else {
  for (const path of ['../../src/ds/icons/glyphs.ts', '../../apps/participant/src/ui/icons/glyphs.ts']) {
    writeFileSync(new URL(path, import.meta.url), output);
  }
}
