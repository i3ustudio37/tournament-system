import { organizerPrintReady } from './organizer-print';

let activeFrame: HTMLIFrameElement | null = null;

/** Use a same-origin document so its own beforeprint hooks can lay out the sheets. */
export function printInFrame(href: string, title: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    if (activeFrame) {
      reject(new Error('A print job is already open'));
      return;
    }

    const frame = document.createElement('iframe');
    activeFrame = frame;
    frame.src = href;
    frame.title = title;
    frame.className = 'no-print';
    frame.tabIndex = -1;
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;top:0;right:100vw;width:32cm;height:24cm;border:0;pointer-events:none';

    let originalTitle: string | undefined;
    let printTitle = title;
    let printWindow: Window | null = null;
    let originalFrameTitle: string | undefined;
    let preparing = false;
    let finished = false;
    let timeout = window.setTimeout(() => finish(new Error('Print document timed out')), 45_000);

    function finish(error?: unknown) {
      if (finished) return;
      finished = true;
      window.clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      window.removeEventListener('message', ready);
      window.removeEventListener('afterprint', afterPrint);
      printWindow?.removeEventListener('beforeprint', beforePrint);
      printWindow?.removeEventListener('afterprint', afterPrint);
      if (originalFrameTitle !== undefined && frame.contentDocument) frame.contentDocument.title = originalFrameTitle;
      if (originalTitle !== undefined && document.title === printTitle) document.title = originalTitle;
      frame.remove();
      activeFrame = null;
      if (error) reject(error);
      else resolve();
    }

    function abort() { finish(signal.reason); }
    function beforePrint() { window.clearTimeout(timeout); }
    // Leave the child attached until the browser finishes dispatching afterprint.
    function afterPrint() { window.setTimeout(() => finish(), 0); }

    async function prepare() {
      const frameDocument = frame.contentDocument;
      const child = frame.contentWindow;
      const content = frameDocument?.querySelector<HTMLElement>('[data-organizer-print-ready]');
      if (preparing || finished || frameDocument?.readyState !== 'complete' || !content || !child) return;
      preparing = true;
      try {
        await frameDocument.fonts.ready;
        await Promise.all(Array.from(frameDocument.images, image => image.decode().catch(() => undefined)));
        if (finished) return;
        window.clearTimeout(timeout);
        printWindow = child;
        originalTitle = document.title;
        originalFrameTitle = frameDocument.title;
        printTitle = content.dataset.organizerPrintTitle ?? title;
        // Browsers can pick the filename from either the preview's initiator or its printed frame.
        document.title = frameDocument.title = printTitle;
        child.addEventListener('beforeprint', beforePrint, { once: true });
        child.addEventListener('afterprint', afterPrint, { once: true });
        window.addEventListener('afterprint', afterPrint, { once: true });
        timeout = window.setTimeout(() => finish(new Error('Browser did not open print preview')), 15_000);
        child.print();
      } catch (error) {
        finish(error);
      }
    }

    function ready(event: MessageEvent) {
      if (event.source === frame.contentWindow && event.origin === window.location.origin
        && event.data === organizerPrintReady) void prepare();
    }

    frame.addEventListener('load', () => {
      const frameDocument = frame.contentDocument;
      if (frameDocument?.URL === 'about:blank') return;
      if (!frameDocument?.querySelector('[data-organizer-print]')) {
        finish(new Error('Print document unavailable'));
        return;
      }
      void prepare();
    });
    signal.addEventListener('abort', abort, { once: true });
    window.addEventListener('message', ready);
    document.body.append(frame);
  });
}
