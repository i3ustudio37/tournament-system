import 'server-only';

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import sharp from 'sharp';
import { formatEventDayTitle } from '@participant/model/event-day-title';
import { INTRO_IMAGE_SIDE, type IntroImageMime } from './content';
import { staticIntroImageMime } from './image-format';
import { IntroImageError, withIntroImageSlot } from './image-upload';
import glyphs from './fonts/glyphs.json';

export const INTRO_OG_WIDTH = 1200;
export const INTRO_OG_HEIGHT = 628;
const background = 'rgb(26, 26, 25)';
const formats = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' } as const;
const fontPath = join(process.cwd(), 'src/lib/intro/fonts/noto-sans-tc-bold.woff');
const localGlyphs = new Set(glyphs);
let font: Promise<ArrayBuffer> | undefined;

export function composeHeroImage(bytes: Buffer, mime: IntroImageMime) {
  return withIntroImageSlot(async () => {
    if (staticIntroImageMime(bytes) !== mime) throw new IntroImageError('format');
    const pipeline = sharp(bytes, { limitInputPixels: 4096 ** 2, failOn: 'warning', animated: false });
    const image = await pipeline.metadata();
    if (image.format !== formats[mime] || (image.pages ?? 1) !== 1 || !image.width || !image.height
        || image.width > INTRO_IMAGE_SIDE || image.height > INTRO_IMAGE_SIDE) throw new IntroImageError('format');
    return pipeline.flatten({ background }).resize({ width: INTRO_OG_WIDTH, height: INTRO_OG_HEIGHT, fit: 'contain', background })
      .png().timeout({ seconds: 5 }).toBuffer();
  });
}

function locallyRenderable(text: string): string {
  // ImageResponse otherwise looks up missing glyphs and emoji over the network.
  return [...text.replace(/\s+/gu, ' ').trim()]
    .map(char => localGlyphs.has(char) && !/\p{Extended_Pictographic}/u.test(char) ? char : '?').join('');
}

export function composeDefaultHero(name: string, dates: string[]) {
  return withIntroImageSlot(async () => {
    font ??= readFile(fontPath).then(bytes => Uint8Array.from(bytes).buffer);
    const title = locallyRenderable(name);
    const count = [...title].length;
    const dateLabel = locallyRenderable(formatEventDayTitle(dates));
    const image = new ImageResponse(
      <div style={{ display: 'flex', width: '100%', height: '100%', background, color: 'white',
        flexDirection: 'column', justifyContent: 'flex-end', borderTopWidth: 18, borderTopStyle: 'solid', borderTopColor: 'rgb(220, 16, 69)',
        paddingTop: 48, paddingLeft: 72, paddingRight: 72, paddingBottom: 68,
        gap: 20, fontFamily: 'Noto TC', lineHeight: 1.2, fontWeight: 700 }}>
        <span style={{ fontSize: count > 90 ? 43 : count > 45 ? 52 : 68, wordBreak: 'break-word' }}>{title}</span>
        {dateLabel && <span style={{ fontSize: 34, color: 'rgb(192, 192, 190)', wordBreak: 'break-word' }}>{dateLabel}</span>}
      </div>,
      { width: INTRO_OG_WIDTH, height: INTRO_OG_HEIGHT, fonts: [{ name: 'Noto TC', data: await font, weight: 700 }] },
    );
    return Buffer.from(await image.arrayBuffer());
  });
}
