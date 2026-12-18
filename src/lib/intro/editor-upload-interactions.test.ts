// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import IntroEditor from '@/app/(app)/t/[id]/intro/IntroEditor';
import { introUploadRequest, resizeIntroFile, sendIntroImage } from '@/app/(app)/t/[id]/intro/editor-upload';
import { EMPTY_INTRO_CONTENT, type IntroContent } from './content';

vi.mock('@/app/(app)/t/[id]/intro/editor-upload', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/app/(app)/t/[id]/intro/editor-upload')>(),
  introUploadRequest: vi.fn(),
  resizeIntroFile: vi.fn(),
  sendIntroImage: vi.fn(),
}));

const assetIds = [
  '00000000-0000-4000-8000-00000000000a',
  '00000000-0000-4000-8000-00000000000b',
  '00000000-0000-4000-8000-00000000000c',
];
const trailingParagraph = { type: 'paragraph', children: [] };
const onChange = vi.fn<(content: IntroContent) => void>();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  assetIds.forEach((assetId, index) => {
    vi.mocked(introUploadRequest).mockResolvedValueOnce({ assetId, count: index + 1 });
  });
  vi.mocked(resizeIntroFile).mockImplementation(async (file) => ({ body: file, extension: 'png' }));
  vi.mocked(sendIntroImage).mockImplementation((_path, assetId) => ({
    result: Promise.resolve({ assetId, count: assetIds.indexOf(assetId) + 1 }),
    abort: vi.fn(),
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(IntroEditor, {
    tournamentId: 'test-tournament', content: EMPTY_INTRO_CONTENT, assetCount: 0,
    status: 'idle', switching: false, onChange, onSave: vi.fn(), onCount: vi.fn(),
  })));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function upload(source: 'change' | 'paste' | 'drop', names: string[]) {
  const files = names.map((name) => new File(['image'], `${name}.png`, { type: 'image/png' }));
  const event = new MouseEvent(source, { bubbles: true, cancelable: true });
  if (source === 'change') {
    const input = host.querySelector<HTMLInputElement>('input[type=file][multiple]')!;
    Object.defineProperty(input, 'files', { value: files });
    await act(async () => input.dispatchEvent(event));
    return;
  }

  const editor = host.querySelector<HTMLElement>('[aria-label="宣傳與活動內文"]')!;
  // ProseMirror needs a hit-test result before dispatching a file drop.
  const previousHitTest = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  if (source === 'drop') Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => editor });
  Object.defineProperty(event, source === 'paste' ? 'clipboardData' : 'dataTransfer', {
    value: { files, getData: () => '' },
  });
  try {
    await act(async () => editor.dispatchEvent(event));
  } finally {
    if (source === 'drop') {
      if (previousHitTest) Object.defineProperty(document, 'elementFromPoint', previousHitTest);
      else Reflect.deleteProperty(document, 'elementFromPoint');
    }
  }
}

it.each(['change', 'paste', 'drop'] as const)('keeps all three images in file order after %s', async (source) => {
  await upload(source, ['A', 'B', 'C']);

  expect(sendIntroImage).toHaveBeenCalledTimes(3);
  expect(onChange).toHaveBeenLastCalledWith({
    version: 1,
    blocks: [...assetIds.map((assetId) => ({ type: 'image', assetId, alt: '' })), trailingParagraph],
  });
});

it('inserts a single image into the empty document', async () => {
  await upload('change', ['A']);

  expect(sendIntroImage).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    version: 1, blocks: [{ type: 'image', assetId: assetIds[0], alt: '' }, trailingParagraph],
  });
});
