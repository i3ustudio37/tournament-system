export interface ViewerViewport { width: number; height: number; offsetTop: number; scale: number }
export interface ViewerBaseline { width: number; height: number }

/** Editing plus substantial viewport occlusion, at the same width and zoom. */
export function viewerKeyboardOpen(editing: boolean, baseline: ViewerBaseline, viewport: ViewerViewport | null): boolean {
  if (!editing || !viewport || viewport.offsetTop < 0 || Math.abs(viewport.scale - 1) > 0.05 || Math.abs(viewport.width - baseline.width) > 32) return false;
  const occluded = baseline.height - viewport.height;
  return occluded > 150 && occluded / baseline.height > 0.2;
}
