import { useCallback, useEffect, useRef } from 'react';

/**
 * 面板關掉後焦點回到開它的元素。回傳的 `remember` 在開面板時呼叫：給元素就記它，不給就記目前有焦點的元素
 * （瀏覽器沒有給焦點時什麼都不記）。要等面板卸載後才移焦點：面板開著時（modal dialog）背景是 inert，焦點移不過去。
 * 元素已經不在頁面上（例如全螢幕裡的格子隨全螢幕一起卸載）就算了。
 */
export function useRestoreFocus(open: boolean): (element?: HTMLElement | null) => void {
  const origin = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open) {
      wasOpen.current = true;

      return;
    }
    if (!wasOpen.current) return;

    wasOpen.current = false;

    const element = origin.current;

    origin.current = null;
    if (element?.isConnected) element.focus({ preventScroll: true });
  }, [open]);

  return useCallback((element?: HTMLElement | null) => {
    if (element !== undefined) {
      origin.current = element;

      return;
    }

    const active = document.activeElement;

    origin.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }, []);
}
