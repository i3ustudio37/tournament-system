// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://preview-abc.vercel.app/"}
import '@/lib/configured-deployment.fixture';
import { deployment } from '@/lib/deployment';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WatchPanel } from '@/app/_home/WatchPanel';
import { emptyFollows, type FollowState } from './follows';
import type { FollowLive } from './follow-reader';

const hoisted = vi.hoisted(() => ({
  state: null as FollowState | null,
  updates: 0,
  push: vi.fn(),
  fetch: vi.fn(),
  detect: vi.fn(),
  getUserMedia: vi.fn(),
  detectorOptions: [] as unknown[],
}));
vi.mock('@/app/_home/useFollowSnapshots', () => ({ useFollowSnapshots: () => ({ state: hoisted.state, live: {}, refreshAll: vi.fn() }) }));
vi.mock('@/app/p/[slug]/follow-store', () => ({ updateFollows: (update: (current: FollowState) => FollowState) => { hoisted.updates++; hoisted.state = update(hoisted.state!); } }));
vi.mock('@/lib/public/follow-reader', async (importOriginal) => ({ ...(await importOriginal<object>()), fetchFollowSnapshot: hoisted.fetch }));
vi.mock('@/app/_home/DirectoryList', () => ({ DirectoryList: () => null }));
vi.mock('@/app/_home/OfflineSnapshotRevalidation', () => ({ OfflineSnapshotRevalidation: () => null }));
vi.mock('@/components/RefreshControl', () => ({ RefreshControl: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: hoisted.push }) }));
const fallback = vi.hoisted(() => ({ moduleLoads: 0, imports: 0, detect: vi.fn(), detectorOptions: [] as unknown[] }));
vi.mock('qr/decode.js', () => {
  fallback.moduleLoads++;
  class FallbackBarcodeDetector {
    static getSupportedFormats = async () => ['qr_code'];
    constructor(options: unknown) { fallback.detectorOptions.push(options); }
    detect(source: unknown) { return fallback.detect(source); }
  }
  return { get BarcodeDetector() { fallback.imports++; return FallbackBarcodeDetector; } };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeBarcodeDetector {
  static getSupportedFormats = async () => ['qr_code', 'ean_13'];
  constructor(options: unknown) { hoisted.detectorOptions.push(options); }
  detect(source: unknown) { return hoisted.detect(source); }
}

interface FakeTrack { stop: ReturnType<typeof vi.fn> }
let tracks: FakeTrack[];
function fakeStream() {
  const list = [{ stop: vi.fn() }, { stop: vi.fn() }];
  tracks.push(...list);
  return { getTracks: () => list } as unknown as MediaStream;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const ok = (name: string): FollowLive => ({ status: 'ok', snapshot: { tournament: { name } } } as unknown as FollowLive);

let container: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
const advance = (ms = 250) => act(async () => { await vi.advanceTimersByTimeAsync(ms); for (let i = 0; i < 20; i++) await Promise.resolve(); });
const mount = () => act(async () => { root.render(createElement(WatchPanel)); });
const scanButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="掃描 QR Code"]');
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const buttonWithText = (text: string) => [...document.querySelectorAll('button')].find((node) => node.textContent === text);
const openScanner = async () => {
  await mount();
  expect(scanButton()).not.toBeNull();
  await act(async () => { scanButton()!.click(); });
  await flush();
};
const allTracksStopped = () => tracks.length > 0 && tracks.every((track) => track.stop.mock.calls.length > 0);

function setSupport({ detector = true, media = true, secure = true } = {}) {
  if (detector) Object.defineProperty(window, 'BarcodeDetector', { value: FakeBarcodeDetector, configurable: true, writable: true });
  else delete (window as { BarcodeDetector?: unknown }).BarcodeDetector;
  Object.defineProperty(navigator, 'mediaDevices', { value: media ? { getUserMedia: hoisted.getUserMedia } : undefined, configurable: true });
  Object.defineProperty(window, 'isSecureContext', { value: secure, configurable: true });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  hoisted.state = emptyFollows();
  hoisted.updates = 0;
  hoisted.push.mockReset();
  hoisted.fetch.mockReset();
  hoisted.detect.mockReset();
  hoisted.getUserMedia.mockReset();
  hoisted.detectorOptions = [];
  tracks = [];
  hoisted.detect.mockResolvedValue([]);
  hoisted.getUserMedia.mockImplementation(async () => fakeStream());
  hoisted.fetch.mockImplementation(async (code: string) => ok(`賽事 ${code}`));
  HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
  setSupport();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('scan button availability', () => {
  it('keeps a bottom Cancel action even when camera permission is unavailable', async () => {
    hoisted.getUserMedia.mockRejectedValue(new Error('denied'));
    await openScanner();
    expect(buttonWithText('取消')).toBeDefined();
    expect(dialog()?.closest('[data-sheet-host]')).not.toBeNull();
  });
  it('is absent without getUserMedia or a secure context', async () => {
    setSupport({ media: false });
    await mount();
    expect(scanButton()).toBeNull();
    expect(buttonWithText('查看')).toBeDefined();
    act(() => root.unmount());
    root = createRoot(container);
    setSupport({ secure: false });
    await mount();
    expect(scanButton()).toBeNull();
    expect(buttonWithText('查看')).toBeDefined();
  });

  it('is never in the server markup, so hydration cannot mismatch', () => {
    expect(renderToStaticMarkup(createElement(WatchPanel))).not.toContain('掃描 QR Code');
  });

  it('opens the camera only after the button is pressed, rear camera, no audio', async () => {
    await mount();
    expect(hoisted.getUserMedia).not.toHaveBeenCalled();
    await act(async () => { scanButton()!.click(); });
    await flush();
    expect(hoisted.getUserMedia).toHaveBeenCalledTimes(1);
    expect(hoisted.getUserMedia).toHaveBeenCalledWith({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
    expect(hoisted.detectorOptions).toEqual([{ formats: ['qr_code'] }]);
    expect(dialog()?.querySelector('video')).not.toBeNull();
    expect(buttonWithText('取消')).toBeDefined();
  });
});

describe('scanning a tournament QR', () => {
  it('joins and opens /p/<code> from a same-site URL, dropping query and hash, and stops the camera', async () => {
    await openScanner();
    const video = dialog()!.querySelector('video')!;
    expect(video.srcObject).not.toBeNull();
    hoisted.detect.mockResolvedValue([{ rawValue: `https://${window.location.host}/p/AbC123?x#y` }]);
    await advance();
    expect(hoisted.detect).toHaveBeenCalledWith(video);
    expect(hoisted.fetch).toHaveBeenCalledTimes(1);
    expect(hoisted.fetch).toHaveBeenCalledWith('abc123');
    expect(hoisted.updates).toBe(1);
    expect(hoisted.state!.tournaments.map((t) => t.code)).toEqual(['abc123']);
    expect(hoisted.push).toHaveBeenCalledTimes(1);
    expect(hoisted.push).toHaveBeenCalledWith('/p/abc123');
    expect(allTracksStopped()).toBe(true);
    expect(video.srcObject).toBeNull();
    expect(dialog()).toBeNull();
    const detections = hoisted.detect.mock.calls.length;
    await advance(2000);
    expect(hoisted.detect.mock.calls.length).toBe(detections);
    expect(hoisted.fetch).toHaveBeenCalledTimes(1);
  });

  it('joins from a plain code the same way', async () => {
    await openScanner();
    hoisted.detect.mockResolvedValue([{ rawValue: ' ABC123 ' }]);
    await advance();
    expect(hoisted.fetch).toHaveBeenCalledTimes(1);
    expect(hoisted.fetch).toHaveBeenCalledWith('abc123');
    expect(hoisted.updates).toBe(1);
    expect(hoisted.push).toHaveBeenCalledTimes(1);
    expect(hoisted.push).toHaveBeenCalledWith('/p/abc123');
    expect(allTracksStopped()).toBe(true);
    expect(scanButton()?.disabled).toBe(true);
  });

  it('accepts a production poster on a preview host', async () => {
    await openScanner();
    hoisted.detect.mockResolvedValue([{ rawValue: `${deployment.legacyOrigin}/p/summer-cup` }]);
    await advance();
    expect(hoisted.fetch).toHaveBeenCalledWith('summer-cup');
    expect(hoisted.push).toHaveBeenCalledWith('/p/summer-cup');
  });
});

describe('rejected scans', () => {
  it('another site does not fetch or navigate, says so, and keeps scanning', async () => {
    await openScanner();
    hoisted.detect.mockResolvedValue([{ rawValue: 'https://evil.example/p/abc123' }]);
    await advance();
    expect(dialog()?.textContent).toContain('這不是賽事的 QR Code。');
    const detections = hoisted.detect.mock.calls.length;
    await advance(1000);
    expect(hoisted.detect.mock.calls.length).toBeGreaterThan(detections);
    for (const raw of ['javascript:alert(1)', 'data:text/html,x', 'http://preview-abc.vercel.app/p/abc123', 'evil.example/p/abc123']) {
      hoisted.detect.mockResolvedValue([{ rawValue: raw }]);
      await advance();
    }
    expect(hoisted.fetch).not.toHaveBeenCalled();
    expect(hoisted.push).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
    expect(tracks.every((track) => track.stop.mock.calls.length === 0)).toBe(true);
  });

  it('pauses detection while joining and fetches the same rejected text only once', async () => {
    const pending = deferred<FollowLive>();
    hoisted.fetch.mockImplementation(() => pending.promise);
    await openScanner();
    hoisted.detect.mockResolvedValue([{ rawValue: 'missing-cup' }]);
    await advance();
    expect(hoisted.fetch).toHaveBeenCalledTimes(1);
    const detections = hoisted.detect.mock.calls.length;
    await advance(2000);
    expect(hoisted.detect.mock.calls.length).toBe(detections);
    expect(dialog()?.textContent).toContain('讀取中…');

    await act(async () => { pending.resolve({ status: 'not_found' }); });
    await flush();
    expect(dialog()?.textContent).toContain('找不到這場賽事。請確認代碼或網址是否正確。');
    await advance(2000);
    expect(hoisted.detect.mock.calls.length).toBeGreaterThan(detections);
    expect(hoisted.fetch).toHaveBeenCalledTimes(1);
    expect(hoisted.push).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
  });

  it('shows the camera message with 取消 when permission is denied', async () => {
    hoisted.getUserMedia.mockRejectedValue(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
    await openScanner();
    expect(dialog()?.textContent).toContain('無法使用相機。請改用輸入代碼。');
    expect(hoisted.detect).not.toHaveBeenCalled();
    await act(async () => { buttonWithText('取消')!.click(); });
    await advance(220);
    expect(dialog()).toBeNull();
  });

  it('shows the camera message without asking for the camera in an insecure context', async () => {
    await mount();
    setSupport({ secure: false });
    await act(async () => { scanButton()!.click(); });
    await flush();
    expect(dialog()?.textContent).toContain('無法使用相機。請改用輸入代碼。');
    expect(hoisted.getUserMedia).not.toHaveBeenCalled();
  });

  it('stops a stream that arrives after the dialog was closed', async () => {
    const late = deferred<MediaStream>();
    hoisted.getUserMedia.mockImplementation(() => late.promise);
    await openScanner();
    await act(async () => { buttonWithText('取消')!.click(); });
    await advance(220);
    expect(dialog()).toBeNull();
    await act(async () => { late.resolve(fakeStream()); });
    await flush();
    expect(allTracksStopped()).toBe(true);
    await advance(1000);
    expect(hoisted.detect).not.toHaveBeenCalled();
  });

  it('cancel stops every track and clears the video source', async () => {
    await openScanner();
    const video = dialog()!.querySelector('video')!;
    await act(async () => { buttonWithText('取消')!.click(); });
    await advance(220);
    expect(allTracksStopped()).toBe(true);
    expect(video.srcObject).toBeNull();
    const detections = hoisted.detect.mock.calls.length;
    await advance(1000);
    expect(hoisted.detect.mock.calls.length).toBe(detections);
  });

  it('stops when the page is hidden or hidden away', async () => {
    await openScanner();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(allTracksStopped()).toBe(true);
    expect(dialog()).toBeNull();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });

    tracks = [];
    await openScanner();
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    expect(allTracksStopped()).toBe(true);
    expect(dialog()).toBeNull();
  });
});

describe('scan sources', () => {
  it('never draw frames, make object URLs, inject HTML or assign window.location', () => {
    for (const path of ['../../app/_home/QrScanDialog.tsx', '../../app/_home/WatchPanel.tsx', './qr-scan.ts']) {
      const source = readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
      expect(source, path).not.toMatch(/canvas/i);
      expect(source, path).not.toContain('createObjectURL');
      expect(source, path).not.toContain('dangerouslySetInnerHTML');
      expect(source, path).not.toMatch(/window\.location\s*=(?!=)/);
      if (!path.endsWith('WatchPanel.tsx')) expect(source, path).not.toContain('parseTournamentCodeInput(');
    }
  });
});

describe('fallback decoder (Q8=B)', () => {
  beforeEach(() => {
    fallback.imports = 0;
    fallback.detect.mockReset();
    fallback.detect.mockResolvedValue([]);
    fallback.detectorOptions = [];
  });

  it('shows the button without a native BarcodeDetector', async () => {
    setSupport({ detector: false });
    await mount();
    expect(scanButton()).not.toBeNull();
    expect(fallback.moduleLoads).toBe(0);
    expect(fallback.imports).toBe(0);
  });

  it('loads qr/decode.js only after the click and scans with it', async () => {
    setSupport({ detector: false });
    await mount();
    expect(fallback.moduleLoads).toBe(0);
    expect(fallback.imports).toBe(0);
    await act(async () => { scanButton()!.click(); });
    await flush();
    expect(fallback.moduleLoads).toBe(1);
    expect(fallback.imports).toBe(1);
    expect(fallback.detectorOptions).toEqual([{ formats: ['qr_code'] }]);
    expect(hoisted.detectorOptions).toEqual([]);
    expect(hoisted.getUserMedia).toHaveBeenCalledWith({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
    const video = dialog()!.querySelector('video')!;
    fallback.detect.mockResolvedValue([{ rawValue: `https://${window.location.host}/p/abc123?x#y` }]);
    await advance();
    expect(fallback.detect).toHaveBeenCalledWith(video);
    expect(hoisted.detect).not.toHaveBeenCalled();
    expect(hoisted.fetch).toHaveBeenCalledTimes(1);
    expect(hoisted.fetch).toHaveBeenCalledWith('abc123');
    expect(hoisted.updates).toBe(1);
    expect(hoisted.push).toHaveBeenCalledTimes(1);
    expect(hoisted.push).toHaveBeenCalledWith('/p/abc123');
    expect(allTracksStopped()).toBe(true);
    expect(dialog()).toBeNull();
  });

  it('does not load qr/decode.js when the browser has a native BarcodeDetector', async () => {
    const loads = fallback.moduleLoads;
    await openScanner();
    hoisted.detect.mockResolvedValue([{ rawValue: 'abc123' }]);
    await advance();
    expect(hoisted.push).toHaveBeenCalledWith('/p/abc123');
    expect(hoisted.detectorOptions).toEqual([{ formats: ['qr_code'] }]);
    expect(fallback.imports).toBe(0);
    expect(fallback.moduleLoads).toBe(loads);
    expect(fallback.detectorOptions).toEqual([]);
    expect(fallback.detect).not.toHaveBeenCalled();
  });

  it('is only ever imported dynamically', () => {
    // 路徑放變數：字面量的 `new URL('…', import.meta.url)` 會被 Vite 當成資產網址改寫。
    const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
    const source = read('../../app/_home/QrScanDialog.tsx');
    expect(source).not.toMatch(/\bfrom\s*['"]qr\/decode\.js['"]/);
    expect(source).not.toMatch(/^\s*import\s*['"]qr\/decode\.js['"]/m);
    expect(source).not.toMatch(/require\(\s*['"]qr/);
    expect(source.match(/import\(\s*['"]qr\/decode\.js['"]\s*\)/g)).toEqual(["import('qr/decode.js')"]);
    const panel = read('../../app/_home/WatchPanel.tsx');
    expect(panel).not.toContain('qr/decode.js');
  });
});
