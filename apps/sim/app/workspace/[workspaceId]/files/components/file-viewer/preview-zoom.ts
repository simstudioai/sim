/** Zoom range, step and wheel curve shared by the previews. A zoom of 1 is the preview's default size. */
export const PREVIEW_ZOOM_MIN = 0.25
export const PREVIEW_ZOOM_MAX = 4
const PREVIEW_ZOOM_STEP = 1.25
const PREVIEW_ZOOM_WHEEL_SENSITIVITY = 0.005

export function clampPreviewZoom(zoom: number): number {
  return Math.min(Math.max(zoom, PREVIEW_ZOOM_MIN), PREVIEW_ZOOM_MAX)
}

export function zoomPreviewIn(zoom: number): number {
  return clampPreviewZoom(zoom * PREVIEW_ZOOM_STEP)
}

export function zoomPreviewOut(zoom: number): number {
  return clampPreviewZoom(zoom / PREVIEW_ZOOM_STEP)
}

/** Exponential, so equal wheel travel scales equally at any zoom and in either direction. */
export function zoomPreviewByWheel(zoom: number, event: WheelEvent): number {
  return clampPreviewZoom(zoom * Math.exp(-event.deltaY * PREVIEW_ZOOM_WHEEL_SENSITIVITY))
}
