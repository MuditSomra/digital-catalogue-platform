/**
 * Pure, dependency-free gesture math and helper utilities shared between
 * the product detail carousel and PresentationModeModal.
 */

export type AxisIntent = "none" | "horizontal" | "vertical";

export interface ElasticOffsetResult {
  x: number;
  y: number;
}

/**
 * Thresholds used to keep tap, drag, flick, and vertical scroll distinct.
 */
export const TAP_MAX_MOVEMENT_PX = 8;
export const TAP_MAX_DURATION_MS = 350;
export const AXIS_LOCK_THRESHOLD_PX = 8;
export const SWIPE_MIN_DISTANCE_RATIO = 0.28;
export const SWIPE_MIN_VELOCITY_PX_MS = 0.35;
export const SWIPE_FLICK_MIN_DISTANCE_PX = 14;
export const PRESENTATION_MAX_VERTICAL_ELASTIC_PX = 32;
export const PRESENTATION_BOUNDARY_MAX_RESISTANCE_PX = 36;
export const BOUNDARY_MAX_RESISTANCE_PX = 76;

export type PresentationOrientationPreference = "auto" | "portrait" | "landscape";

/**
 * Resolves physical vs requested presentation orientation cleanly without
 * discarding user preference on minor resizes or device rotation.
 */
export function resolvePresentationOrientation(params: {
  viewportWidth: number;
  viewportHeight: number;
  preference: PresentationOrientationPreference;
}): {
  isPhysicalLandscape: boolean;
  isEffectiveLandscape: boolean;
  isRotated90: boolean;
} {
  const isPhysicalLandscape = params.viewportWidth > params.viewportHeight;
  const isEffectiveLandscape =
    params.preference === "auto"
      ? isPhysicalLandscape
      : params.preference === "landscape";
  const isRotated90 = isEffectiveLandscape !== isPhysicalLandscape;
  return {
    isPhysicalLandscape,
    isEffectiveLandscape,
    isRotated90,
  };
}

/**
 * Checks whether the user prefers reduced motion. Safe to call in SSR.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Maps raw physical viewport pointer deltas `(dx, dy)` into the coordinate system
 * of an element rotated 90 degrees clockwise (`transform: rotate(90deg)`).
 *
 * Inverse of clockwise 90deg rotation:
 * - Physical down (`+dy`) moves right in rotated UI (`localX = dy`)
 * - Physical right (`+dx`) moves up in rotated UI (`localY = -dx`)
 */
export function mapDeltaForRotation(
  dx: number,
  dy: number,
  isRotated90: boolean
): { x: number; y: number } {
  if (!isRotated90) {
    return { x: dx, y: dy };
  }
  return { x: dy, y: -dx };
}

/**
 * Maps a physical offset `(offsetX, offsetY)` relative to a container's center
 * into the rotated container's local offset axes when `rotate(90deg)` clockwise is active.
 */
export function mapPointForRotation(
  offsetX: number,
  offsetY: number,
  isRotated90: boolean
): { x: number; y: number } {
  return mapDeltaForRotation(offsetX, offsetY, isRotated90);
}

/**
 * Applies smooth asymptotic rubber-band resistance.
 * Returns `0` when `offset === 0`, approaches `±maxElastic` smoothly without
 * a hard cutoff, and stays monotonic for continuous finger tracking.
 */
export function applyRubberBand(
  offset: number,
  maxElastic: number,
  resistanceFactor = 0.55
): number {
  if (offset === 0 || maxElastic <= 0) return 0;
  const abs = Math.abs(offset);
  const sign = offset < 0 ? -1 : 1;
  const damped = (abs * maxElastic * resistanceFactor) / (maxElastic + resistanceFactor * abs);
  return sign * damped;
}

/**
 * Computes horizontal and vertical display offsets for a carousel drag.
 * - Horizontal offset applies rubber-band resistance only past the first/last edge.
 * - Vertical offset applies progressive elastic resistance around 0 (optional; pass `maxVerticalElastic = 0` to keep Y at 0).
 */
export function computeElasticOffsets(params: {
  dx: number;
  dy: number;
  currentIndex: number;
  totalItems: number;
  maxBoundaryResistance?: number;
  maxVerticalElastic?: number;
}): ElasticOffsetResult {
  const {
    dx,
    dy,
    currentIndex,
    totalItems,
    maxBoundaryResistance = BOUNDARY_MAX_RESISTANCE_PX,
    maxVerticalElastic = 0,
  } = params;

  const isAtStartEdge = currentIndex <= 0 && dx > 0;
  const isAtEndEdge = currentIndex >= totalItems - 1 && dx < 0;
  const singleItem = totalItems <= 1;

  const x =
    singleItem || isAtStartEdge || isAtEndEdge
      ? applyRubberBand(dx, maxBoundaryResistance, 0.5)
      : dx;

  const y = maxVerticalElastic > 0 ? applyRubberBand(dy, maxVerticalElastic, 0.5) : 0;

  return { x, y };
}

/**
 * Decides the next target slide index after drag/swipe release using both
 * displacement ratio and release velocity (`px/ms`, positive = finger moved right -> prev slide).
 */
export function decideSwipeTargetIndex(params: {
  currentIndex: number;
  totalItems: number;
  dragX: number;
  velocityX: number;
  slideWidth: number;
  minDistanceRatio?: number;
  velocityThreshold?: number;
}): number {
  const {
    currentIndex,
    totalItems,
    dragX,
    velocityX,
    slideWidth,
    minDistanceRatio = SWIPE_MIN_DISTANCE_RATIO,
    velocityThreshold = SWIPE_MIN_VELOCITY_PX_MS,
  } = params;

  if (totalItems <= 1) return 0;
  const clampedCurrent = Math.max(0, Math.min(totalItems - 1, currentIndex));
  const width = Math.max(1, slideWidth);

  const absDrag = Math.abs(dragX);
  const absVel = Math.abs(velocityX);
  const passedDistance = absDrag >= width * minDistanceRatio;
  const passedFlick = absVel >= velocityThreshold && absDrag >= SWIPE_FLICK_MIN_DISTANCE_PX;

  // Reject opposing flick + drag cancellation (user moved right slightly, then flicked left, or vice versa)
  if (!passedDistance && (!passedFlick || Math.sign(dragX) !== Math.sign(velocityX))) {
    return clampedCurrent;
  }

  const direction = passedFlick ? Math.sign(velocityX) : Math.sign(dragX);
  if (direction < 0 && clampedCurrent < totalItems - 1) {
    return clampedCurrent + 1;
  }
  if (direction > 0 && clampedCurrent > 0) {
    return clampedCurrent - 1;
  }
  return clampedCurrent;
}

/**
 * Determines whether a touch/pointer interaction was a genuine tap rather than
 * a swipe, drag, or scroll attempt.
 */
export function isTapMovement(totalMovementPx: number, durationMs: number): boolean {
  return totalMovementPx <= TAP_MAX_MOVEMENT_PX && durationMs <= TAP_MAX_DURATION_MS;
}

/**
 * Detects whether a single-finger drag starting from `(0, 0)` has committed to
 * horizontal carousel dragging or vertical page scrolling.
 */
export function detectAxisIntent(
  dx: number,
  dy: number,
  threshold = AXIS_LOCK_THRESHOLD_PX
): AxisIntent {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX < threshold && absY < threshold) {
    return "none";
  }
  return absX >= absY ? "horizontal" : "vertical";
}

/**
 * Clamps zoomed image pan `(x, y)` within the rendered image dimensions vs stage dimensions.
 */
export function clampPanOffset(params: {
  x: number;
  y: number;
  scale: number;
  baseWidth: number;
  baseHeight: number;
  stageWidth: number;
  stageHeight: number;
}): { x: number; y: number } {
  const { x, y, scale, baseWidth, baseHeight, stageWidth, stageHeight } = params;
  if (scale <= 1.01) {
    return { x: 0, y: 0 };
  }
  const scaledWidth = baseWidth * scale;
  const scaledHeight = baseHeight * scale;
  const maxPanX = Math.max(0, (scaledWidth - stageWidth) / 2);
  const maxPanY = Math.max(0, (scaledHeight - stageHeight) / 2);
  return {
    x: Math.max(-maxPanX, Math.min(maxPanX, x)),
    y: Math.max(-maxPanY, Math.min(maxPanY, y)),
  };
}

/**
 * Evaluates whether the carousel should accept horizontal slide transitions for
 * the current interaction mode. Slide transitions are disabled while zoomed (`scale > 1.01`).
 */
export function canCarouselSwipe(scale: number, isZoomGestureActive: boolean): boolean {
  return !isZoomGestureActive && scale <= 1.01;
}
