// Tier 2 (宣纸慢卷 · Silk Paper Scroll) timing tokens: unhurried 820ms unfurl & 780/840ms roll-up.
export const MATERIALIZE_MIN_DURATION_MS = 740;
export const MATERIALIZE_MEDIUM_DURATION_MS = 780;
export const MATERIALIZE_MAX_DURATION_MS = 820;
export const MATERIALIZE_SAFETY_PADDING_MS = 260;
export const DISMISS_DURATION_MS = 840;
export const DISMISS_SAFETY_TIMEOUT_MS = 1040;
export const LOADING_OVERLAY_WIDTH = 116;
export const LOADING_OVERLAY_HEIGHT = 38;
// Quiet buffer before showing the loading pill (fast Gemma <210ms skips pill cleanly).
export const LOADING_VISIBILITY_DELAY_MS = 210;

export type WindowGeometry = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type RevealOrigin = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type MaterializeTiming = {
  durationMs: number;
  contentDelayMs: number;
  controlsDelayMs: number;
};

type WindowGeometrySource = Pick<
  Window,
  "screenX" | "screenY" | "innerWidth" | "innerHeight"
>;

export function readWindowGeometry(
  source: WindowGeometrySource,
): WindowGeometry {
  return {
    x: finiteNumber(source.screenX),
    y: finiteNumber(source.screenY),
    width: positiveNumber(source.innerWidth),
    height: positiveNumber(source.innerHeight),
  };
}

export function calculateRevealOrigin(
  loading: WindowGeometry | null,
  target: WindowGeometry,
): RevealOrigin {
  const requestedWidth = loading?.width ?? LOADING_OVERLAY_WIDTH;
  const requestedHeight = loading?.height ?? LOADING_OVERLAY_HEIGHT;
  const width = Math.min(positiveNumber(requestedWidth), target.width);
  const height = Math.min(positiveNumber(requestedHeight), target.height);
  const requestedLeft = loading ? loading.x - target.x : 0;
  const requestedTop = loading ? loading.y - target.y : 0;

  return {
    left: clamp(requestedLeft, 0, Math.max(0, target.width - width)),
    top: clamp(requestedTop, 0, Math.max(0, target.height - height)),
    width,
    height,
  };
}

export function calculateMaterializeTiming(
  origin: RevealOrigin,
  target: Pick<WindowGeometry, "width" | "height">,
): MaterializeTiming {
  const expansion =
    Math.max(0, target.width - origin.width) +
    Math.max(0, target.height - origin.height);
  const durationMs =
    expansion <= 150
      ? MATERIALIZE_MIN_DURATION_MS
      : expansion <= 380
        ? MATERIALIZE_MEDIUM_DURATION_MS
        : MATERIALIZE_MAX_DURATION_MS;

  return {
    durationMs,
    contentDelayMs: Math.round(durationMs * 0.27),
    controlsDelayMs: Math.round(durationMs * 0.39),
  };
}

function finiteNumber(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function positiveNumber(value: number): number {
  return Number.isFinite(value) ? Math.max(1, value) : 1;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

// Loading pill stays invisible during the quiet 200ms buffer in overlay.css so
// ultra-fast local models unfurl directly without flashing an unseen loading pill.
export function shouldAnimateLoadingResult(elapsedMs: number): boolean {
  return elapsedMs >= LOADING_VISIBILITY_DELAY_MS;
}
