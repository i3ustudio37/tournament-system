import type { IntroImageMime } from './content';

function ascii(bytes: Uint8Array, offset: number, text: string): boolean {
  return [...text].every((char, index) => bytes[offset + index] === char.charCodeAt(0));
}

export function staticIntroImageMime(bytes: Uint8Array): IntroImageMime | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 20 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) {
    for (let offset = 8; offset + 12 <= bytes.length;) {
      if (ascii(bytes, offset + 4, 'acTL')) return null;
      // APNG requires acTL before IDAT.
      if (ascii(bytes, offset + 4, 'IDAT')) return 'image/png';
      offset += 12 + view.getUint32(offset);
    }
    return null;
  }
  if (bytes.length >= 20 && ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) {
    for (let offset = 12; offset + 8 <= bytes.length;) {
      if (ascii(bytes, offset, 'ANIM') || ascii(bytes, offset, 'ANMF')) return null;
      if (ascii(bytes, offset, 'VP8X') && (bytes[offset + 8] & 2) !== 0) return null;
      const size = view.getUint32(offset + 4, true);
      offset += 8 + size + (size % 2);
    }
    return 'image/webp';
  }
  return null;
}
