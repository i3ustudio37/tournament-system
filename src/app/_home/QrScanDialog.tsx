'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/ds';
import { ProductDialog } from '@/components/ProductDialog';
import { codeFromScannedText } from '@/lib/public/qr-scan';
import styles from './home.module.css';

const NOT_TOURNAMENT_TEXT = '這不是賽事的 QR Code。';
const UNAVAILABLE_TEXT = '無法使用相機。請改用輸入代碼。';
const SCAN_INTERVAL_MS = 250;
/** 被拒文字的記憶上限；只為了不連打 API，不必無限長。 */
const MAX_REJECTED = 32;

interface DetectedBarcode { rawValue: string }
interface BarcodeDetectorLike { detect(source: HTMLVideoElement): Promise<DetectedBarcode[]> }
interface BarcodeDetectorConstructor {
  new (options: { formats: 'qr_code'[] }): BarcodeDetectorLike;
  getSupportedFormats?: () => Promise<readonly string[]>;
}

function nativeBarcodeDetector(): BarcodeDetectorConstructor | null {
  if (typeof window === 'undefined' || !('BarcodeDetector' in window)) return null;
  return (window as unknown as { BarcodeDetector: BarcodeDetectorConstructor }).BarcodeDetector;
}

/**
 * 有內建 `BarcodeDetector` 就用內建；沒有才延遲載入專案已鎖版的 `qr` 解碼器（Q8＝B，§12.9）。
 * 只在使用者按下掃描、對話框開始時呼叫，首頁載入時不下載解碼器。
 */
async function loadBarcodeDetector(): Promise<BarcodeDetectorConstructor> {
  const native = nativeBarcodeDetector();
  if (native) return native;
  const { BarcodeDetector } = await import('qr/decode.js');
  return BarcodeDetector;
}

/** 按鈕只在有相機 API 且是 secure context 時顯示；解碼器沒有內建時改用備援。 */
export function canScanQr(): boolean {
  return typeof window !== 'undefined'
    && window.isSecureContext === true
    && typeof navigator !== 'undefined'
    && typeof navigator.mediaDevices?.getUserMedia === 'function';
}

type Status = 'starting' | 'scanning' | 'unavailable';

/**
 * 全螢幕相機掃描。畫面只在記憶體內交給 `BarcodeDetector`（內建或備援，都直接讀 `<video>`）：本檔不另外繪圖、不存檔、不上傳。
 * `onCode` 回傳 `null`＝已加入並導頁；回傳字串＝錯誤訊息，繼續掃但同一段文字不再送出。
 * 呼叫端只在要掃描時才掛載（每次開啟都是新狀態）；相機只由使用者按下掃描按鈕開啟。
 */
export function QrScanDialog({ open, onClose, onCode }: {
  open: boolean;
  onClose: () => void;
  onCode: (code: string) => Promise<string | null>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState<Status>('starting');
  const [message, setMessage] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const onCodeRef = useRef(onCode);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCodeRef.current = onCode; onCloseRef.current = onClose; });

  useEffect(() => {
    if (!open) return;
    const video = videoRef.current;
    let cancelled = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const rejected = new Set<string>();

    const stop = () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
      if (video) video.srcObject = null;
    };
    const reject = (text: string, why: string) => {
      if (rejected.size >= MAX_REJECTED) rejected.clear();
      rejected.add(text);
      setMessage(why);
    };
    const leave = () => { stop(); onCloseRef.current(); };
    const onVisibility = () => { if (document.visibilityState === 'hidden') leave(); };

    const scanLoop = (detector: BarcodeDetectorLike) => {
      const schedule = () => { if (!cancelled) timer = setTimeout(tick, SCAN_INTERVAL_MS); };
      const tick = async () => {
        timer = undefined;
        if (cancelled || !video) return;
        let texts: string[] = [];
        try {
          texts = (await detector.detect(video)).map((barcode) => barcode.rawValue).filter((text) => typeof text === 'string');
        } catch {
          texts = [];
        }
        if (cancelled) return;
        const text = texts.find((candidate) => !rejected.has(candidate));
        if (text === undefined) return schedule();
        const code = codeFromScannedText(text, window.location);
        if (code === null) {
          reject(text, NOT_TOURNAMENT_TEXT);
          return schedule();
        }
        // 加入請求進行中不再偵測（S-2）。
        setMessage(null);
        setJoining(true);
        const failure = await onCodeRef.current(code);
        if (cancelled) return;
        if (failure === null) return leave();
        setJoining(false);
        reject(text, failure);
        schedule();
      };
      schedule();
    };

    const start = async () => {
      const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
      if (window.isSecureContext === false || typeof media?.getUserMedia !== 'function' || !video) {
        setStatus('unavailable');
        return;
      }
      let detector: BarcodeDetectorLike;
      try {
        const Detector = await loadBarcodeDetector();
        if (cancelled) return;
        const formats = await Detector.getSupportedFormats?.();
        if (cancelled) return;
        if (formats && !formats.includes('qr_code')) throw new Error('qr_code unsupported');
        detector = new Detector({ formats: ['qr_code'] });
      } catch {
        if (!cancelled) setStatus('unavailable');
        return;
      }
      let granted: MediaStream;
      try {
        granted = await media.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
      } catch {
        if (!cancelled) setStatus('unavailable');
        return;
      }
      // 關閉或卸載後才回來的 stream 立刻關掉（S-3）。
      if (cancelled) {
        granted.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = granted;
      video.srcObject = granted;
      video.play().catch(() => {});
      setStatus('scanning');
      scanLoop(detector);
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', leave);
    void start();
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', leave);
      stop();
    };
  }, [open]);

  const unavailable = status === 'unavailable';
  return <div ref={host} className={styles.scanHost}>
    <ProductDialog
      open={open}
      placement="sheet"
      pending={joining}
      onClose={onClose}
      title="掃描 QR Code"
      maxWidth="100%"
      footer={<Button type="button" variant="secondary" style={{ width: '100%' }} disabled={joining} onClick={() => host.current?.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')?.click()}>取消</Button>}
    >
      {unavailable && <p className={styles.scanMessage} role="alert">{UNAVAILABLE_TEXT}</p>}
      <div className={styles.scanStage} hidden={unavailable}>
        <video ref={videoRef} className={styles.scanVideo} muted playsInline autoPlay aria-label="相機畫面" />
        {(joining || message !== null) && <p className={styles.scanStatus} role="status">{joining ? '讀取中…' : message}</p>}
      </div>
    </ProductDialog>
  </div>;
}
