"use client";

import React, { useState, useEffect, useLayoutEffect, useCallback, useRef } from "react";
import {
  X,
  Package,
  Sun,
  Moon,
  RotateCcw,
  RotateCwSquare,
  Play,
} from "lucide-react";
import { getOptimizedImageUrl, IMAGE_PROFILES } from "@/lib/cloudinary-url";
import {
  PRESENTATION_BOUNDARY_MAX_RESISTANCE_PX,
  PRESENTATION_MAX_VERTICAL_ELASTIC_PX,
  TAP_MAX_MOVEMENT_PX,
  canCarouselSwipe,
  clampPanOffset,
  computeElasticOffsets,
  decideSwipeTargetIndex,
  mapDeltaForRotation,
  mapPointForRotation,
  prefersReducedMotion,
  resolvePresentationOrientation,
  type PresentationOrientationPreference,
} from "@/lib/gallery-gestures";
import type { CatalogueProductItem } from "@/types";

interface PresentationModeModalProps {
  isOpen: boolean;
  onClose: () => void;
  product: CatalogueProductItem;
  allProducts?: CatalogueProductItem[];
  defaultTheme?: "light" | "dark";
  initialMediaIndex?: number;
  onMediaIndexChange?: (index: number) => void;
}

type MediaItem =
  | {
      type: "image";
      id: string;
      url: string;
      altText?: string | null;
    }
  | {
      type: "video";
      id: string;
      url: string;
      youtubeVideoId?: string | null;
      title?: string | null;
      thumbnailUrl?: string | null;
    };

const MIN_ZOOM_SCALE = 1;
const MAX_ZOOM_SCALE = 4;
const ZOOM_ACTIVE_THRESHOLD = 1.02;
const SLIDE_GAP_PX = 24;
const SPRING_SETTLE_MS = 240;

export function PresentationModeModal({
  isOpen,
  onClose,
  product,
  defaultTheme = "light",
  initialMediaIndex = 0,
  onMediaIndexChange,
}: PresentationModeModalProps) {
  const [currentMediaIndex, setCurrentMediaIndex] = useState(0);
  const [isDarkTheme, setIsDarkTheme] = useState(defaultTheme === "dark");
  const [isZoomed, setIsZoomed] = useState(false);
  const [isMediaMenuOpen, setIsMediaMenuOpen] = useState(false);
  const [orientationPreference, setOrientationPreference] =
    useState<PresentationOrientationPreference>("auto");
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  // DOM & transform refs (zero React re-renders per touch/animation frame)
  const stageRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const thumbStripRef = useRef<HTMLDivElement | null>(null);
  const thumbButtonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);

  // Inner zoom/pan state
  const zoomStateRef = useRef<{ scale: number; x: number; y: number }>({
    scale: 1,
    x: 0,
    y: 0,
  });
  const isZoomedRef = useRef(false);
  const zoomRafIdRef = useRef<number | null>(null);

  // Outer carousel track state (elastic X + Y)
  const trackOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const trackRafIdRef = useRef<number | null>(null);
  const springRafIdRef = useRef<number | null>(null);
  const pendingSlideTargetRef = useRef<number | null>(null);

  // Touch & mouse gesture tracking
  const isPinchingRef = useRef(false);
  const wasMultiTouchRef = useRef(false);
  const isPanningRef = useRef(false);
  const isCarouselDraggingRef = useRef(false);
  const isMouseDraggingRef = useRef(false);
  const mouseModeRef = useRef<"none" | "pan" | "carousel">("none");

  const pinchStartDistRef = useRef(0);
  const pinchStartScaleRef = useRef(1);
  const pinchStartMidRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const pinchStartTranslateRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const panStartPointRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const panStartTranslateRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const carouselStartRawRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const carouselBaseOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const velocitySamplesRef = useRef<Array<{ x: number; t: number }>>([]);
  const lastDragLocalXRef = useRef(0);

  // Orientation & scroll preservation refs
  const savedScrollYRef = useRef<number>(0);
  const isRotated90Ref = useRef(false);
  const wasOpenRef = useRef(false);
  const prevProductIdRef = useRef<string | null>(null);
  const currentMediaIndexRef = useRef(0);

  const { isEffectiveLandscape, isRotated90 } = resolvePresentationOrientation({
    viewportWidth: viewportSize.width,
    viewportHeight: viewportSize.height,
    preference: orientationPreference,
  });

  useLayoutEffect(() => {
    isRotated90Ref.current = isRotated90;
  }, [isRotated90]);

  useEffect(() => {
    currentMediaIndexRef.current = currentMediaIndex;
  }, [currentMediaIndex]);

  // Build sequential media list (images first, followed by videos)
  const mediaItems: MediaItem[] = [];
  if (product.images && product.images.length > 0) {
    product.images.forEach((img) => {
      mediaItems.push({
        type: "image",
        id: img.id,
        url: img.url,
        altText: img.altText,
      });
    });
  } else if (product.primaryImage) {
    mediaItems.push({
      type: "image",
      id: product.primaryImage.id,
      url: product.primaryImage.url,
      altText: product.primaryImage.altText,
    });
  }

  if (product.videos && product.videos.length > 0) {
    product.videos.forEach((vid) => {
      mediaItems.push({
        type: "video",
        id: vid.id,
        url: vid.url,
        youtubeVideoId: vid.youtubeVideoId,
        title: vid.title,
        thumbnailUrl: vid.thumbnailUrl,
      });
    });
  }

  const totalItems = mediaItems.length;
  const hasMultiple = totalItems > 1;
  const currentMedia = mediaItems[currentMediaIndex];
  const isImageMedia = currentMedia?.type === "image";

  const commitMediaIndex = useCallback(
    (nextIndex: number) => {
      const clamped = Math.max(0, Math.min(Math.max(0, totalItems - 1), nextIndex));
      currentMediaIndexRef.current = clamped;
      setCurrentMediaIndex(clamped);
      onMediaIndexChange?.(clamped);
    },
    [totalItems, onMediaIndexChange]
  );

  const syncZoomIndicator = useCallback((zoomed: boolean) => {
    if (isZoomedRef.current !== zoomed) {
      isZoomedRef.current = zoomed;
      setIsZoomed(zoomed);
    }
  }, []);

  // --- Track Transform & Interruptible Spring Animation ---
  const applyTrackTransformImmediate = useCallback((x: number, y: number) => {
    trackOffsetRef.current = { x, y };
    const track = trackRef.current;
    if (!track) return;
    track.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }, []);

  const scheduleTrackTransform = useCallback(
    (x: number, y: number) => {
      trackOffsetRef.current = { x, y };
      if (trackRafIdRef.current !== null) {
        cancelAnimationFrame(trackRafIdRef.current);
      }
      trackRafIdRef.current = requestAnimationFrame(() => {
        trackRafIdRef.current = null;
        const curr = trackOffsetRef.current;
        if (trackRef.current) {
          trackRef.current.style.transform = `translate3d(${curr.x}px, ${curr.y}px, 0)`;
        }
      });
    },
    []
  );

  const cancelTrackSpring = useCallback(() => {
    if (springRafIdRef.current !== null) {
      cancelAnimationFrame(springRafIdRef.current);
      springRafIdRef.current = null;
    }
    if (trackRafIdRef.current !== null) {
      cancelAnimationFrame(trackRafIdRef.current);
      trackRafIdRef.current = null;
    }
  }, []);

  const animateTrackTo = useCallback(
    (
      targetX: number,
      targetY: number,
      onComplete?: () => void,
      pendingTargetIndex: number | null = null
    ) => {
      cancelTrackSpring();
      pendingSlideTargetRef.current = pendingTargetIndex;

      if (prefersReducedMotion()) {
        applyTrackTransformImmediate(targetX, targetY);
        pendingSlideTargetRef.current = null;
        onComplete?.();
        return;
      }

      const startX = trackOffsetRef.current.x;
      const startY = trackOffsetRef.current.y;
      const dx = targetX - startX;
      const dy = targetY - startY;

      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
        applyTrackTransformImmediate(targetX, targetY);
        pendingSlideTargetRef.current = null;
        onComplete?.();
        return;
      }

      const startTime = performance.now();
      const duration = SPRING_SETTLE_MS;

      const tick = (now: number) => {
        const elapsed = now - startTime;
        const t = Math.min(1, elapsed / duration);
        // Smooth quintic ease-out / spring-like deceleration
        const eased = 1 - Math.pow(1 - t, 4);
        const curX = startX + dx * eased;
        const curY = startY + dy * eased;
        applyTrackTransformImmediate(curX, curY);

        if (t < 1) {
          springRafIdRef.current = requestAnimationFrame(tick);
        } else {
          springRafIdRef.current = null;
          pendingSlideTargetRef.current = null;
          onComplete?.();
        }
      };

      springRafIdRef.current = requestAnimationFrame(tick);
    },
    [cancelTrackSpring, applyTrackTransformImmediate]
  );

  // --- Inner Image Zoom/Pan Helpers ---
  const applyZoomTransformImmediate = useCallback(
    (scale: number, x: number, y: number, animate: boolean = false) => {
      const img = imgRef.current;
      if (!img) return;
      const shouldAnimate = animate && !prefersReducedMotion();
      img.style.transition = shouldAnimate ? "transform 180ms ease-out" : "none";
      img.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
    },
    []
  );

  const scheduleZoomTransform = useCallback(
    (scale: number, x: number, y: number) => {
      zoomStateRef.current = { scale, x, y };
      syncZoomIndicator(scale > ZOOM_ACTIVE_THRESHOLD);

      if (zoomRafIdRef.current !== null) {
        cancelAnimationFrame(zoomRafIdRef.current);
      }
      zoomRafIdRef.current = requestAnimationFrame(() => {
        zoomRafIdRef.current = null;
        const curr = zoomStateRef.current;
        applyZoomTransformImmediate(curr.scale, curr.x, curr.y, false);
      });
    },
    [applyZoomTransformImmediate, syncZoomIndicator]
  );

  const clampTranslation = useCallback((x: number, y: number, scale: number) => {
    if (scale <= ZOOM_ACTIVE_THRESHOLD) {
      return { x: 0, y: 0 };
    }
    const stage = stageRef.current;
    const img = imgRef.current;
    if (!stage || !img) {
      return { x, y };
    }

    const stageW = stage.clientWidth;
    const stageH = stage.clientHeight;
    const baseW = img.offsetWidth;
    const baseH = img.offsetHeight;

    if (!stageW || !stageH || !baseW || !baseH) {
      return { x, y };
    }

    return clampPanOffset({
      x,
      y,
      scale,
      baseWidth: baseW,
      baseHeight: baseH,
      stageWidth: stageW,
      stageHeight: stageH,
    });
  }, []);

  const resetZoom = useCallback(
    (animate: boolean = false) => {
      if (zoomRafIdRef.current !== null) {
        cancelAnimationFrame(zoomRafIdRef.current);
        zoomRafIdRef.current = null;
      }
      isPinchingRef.current = false;
      isPanningRef.current = false;
      wasMultiTouchRef.current = false;
      zoomStateRef.current = { scale: 1, x: 0, y: 0 };
      syncZoomIndicator(false);
      applyZoomTransformImmediate(1, 0, 0, animate);
    },
    [applyZoomTransformImmediate, syncZoomIndicator]
  );

  const resetTrackAndGestures = useCallback(() => {
    cancelTrackSpring();
    pendingSlideTargetRef.current = null;
    isCarouselDraggingRef.current = false;
    isMouseDraggingRef.current = false;
    mouseModeRef.current = "none";
    applyTrackTransformImmediate(0, 0);
  }, [cancelTrackSpring, applyTrackTransformImmediate]);

  // Synchronize initial index, theme, rotation preference, and focus ONLY on open/close/product change
  useEffect(() => {
    const justOpened = isOpen && !wasOpenRef.current;
    const switchedProductWhileOpen =
      isOpen && prevProductIdRef.current !== null && prevProductIdRef.current !== product.id;

    wasOpenRef.current = isOpen;
    prevProductIdRef.current = product.id;

    if (!isOpen) {
      setOrientationPreference("auto");
      setIsMediaMenuOpen(false);
      isRotated90Ref.current = false;
      resetZoom(false);
      resetTrackAndGestures();
      return;
    }

    if (!justOpened && !switchedProductWhileOpen) {
      return;
    }

    previousActiveElementRef.current = document.activeElement as HTMLElement | null;
    const safeInitial = Math.max(0, Math.min(Math.max(0, totalItems - 1), initialMediaIndex));
    currentMediaIndexRef.current = safeInitial;
    setCurrentMediaIndex(safeInitial);
    setIsDarkTheme(defaultTheme === "dark");
    setOrientationPreference("auto");
    setIsMediaMenuOpen(false);
    setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    resetZoom(false);
    resetTrackAndGestures();
  }, [isOpen, product.id, defaultTheme, initialMediaIndex, totalItems, resetZoom, resetTrackAndGestures]);

  // Reset zoom and track offsets cleanly whenever slide changes
  useEffect(() => {
    resetZoom(false);
    cancelTrackSpring();
    pendingSlideTargetRef.current = null;
    applyTrackTransformImmediate(0, 0);
  }, [currentMediaIndex, resetZoom, cancelTrackSpring, applyTrackTransformImmediate]);

  // Auto-scroll active thumbnail into view when portrait thumbnail strip is visible
  useEffect(() => {
    if (!isOpen || !hasMultiple || isEffectiveLandscape) return;
    const btn = thumbButtonRefs.current[currentMediaIndex];
    if (btn && typeof btn.scrollIntoView === "function") {
      btn.scrollIntoView({
        behavior: prefersReducedMotion() ? "auto" : "smooth",
        inline: "center",
        block: "nearest",
      });
    }
  }, [isOpen, hasMultiple, isEffectiveLandscape, currentMediaIndex]);

  // Lock background scroll, capture/restore scroll & focus, manage fullscreen & viewport rotation
  useEffect(() => {
    if (!isOpen) return;

    savedScrollYRef.current = window.scrollY;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleFullscreenChange = () => {
      const curr = zoomStateRef.current;
      const clamped = clampTranslation(curr.x, curr.y, curr.scale);
      scheduleZoomTransform(curr.scale, clamped.x, clamped.y);
      if (!document.fullscreenElement && Math.abs(window.scrollY - savedScrollYRef.current) > 1) {
        window.scrollTo(0, savedScrollYRef.current);
      }
    };

    const handleViewportResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      setViewportSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));

      // Avoid interrupting an active gesture or prematurely cancelling track offsets
      if (isCarouselDraggingRef.current || isPinchingRef.current || isPanningRef.current) {
        return;
      }

      cancelTrackSpring();
      applyTrackTransformImmediate(0, 0);

      const curr = zoomStateRef.current;
      if (curr.scale <= ZOOM_ACTIVE_THRESHOLD) {
        resetZoom(false);
        return;
      }
      const clamped = clampTranslation(curr.x, curr.y, curr.scale);
      scheduleZoomTransform(curr.scale, clamped.x, clamped.y);
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    window.addEventListener("resize", handleViewportResize);
    window.addEventListener("orientationchange", handleViewportResize);

    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      window.removeEventListener("resize", handleViewportResize);
      window.removeEventListener("orientationchange", handleViewportResize);

      if (zoomRafIdRef.current !== null) {
        cancelAnimationFrame(zoomRafIdRef.current);
        zoomRafIdRef.current = null;
      }
      cancelTrackSpring();

      document.body.style.overflow = previousOverflow;

      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }

      const targetScrollY = savedScrollYRef.current;
      if (Math.abs(window.scrollY - targetScrollY) > 1) {
        window.scrollTo(0, targetScrollY);
      }

      if (
        previousActiveElementRef.current &&
        previousActiveElementRef.current.isConnected &&
        typeof previousActiveElementRef.current.focus === "function"
      ) {
        previousActiveElementRef.current.focus({ preventScroll: true });
      }
    };
  }, [
    isOpen,
    clampTranslation,
    scheduleZoomTransform,
    resetZoom,
    cancelTrackSpring,
    applyTrackTransformImmediate,
  ]);

  const handleExit = useCallback(() => {
    resetZoom(false);
    resetTrackAndGestures();
    setOrientationPreference("auto");
    setIsMediaMenuOpen(false);
    isRotated90Ref.current = false;
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    onClose();
  }, [onClose, resetZoom, resetTrackAndGestures]);

  const navigateToIndex = useCallback(
    (targetIdx: number) => {
      if (totalItems <= 1) return;
      const clamped = Math.max(0, Math.min(totalItems - 1, targetIdx));
      if (clamped === currentMediaIndexRef.current) return;
      resetZoom(false);
      commitMediaIndex(clamped);
    },
    [totalItems, resetZoom, commitMediaIndex]
  );

  const handlePrev = useCallback(() => {
    if (totalItems <= 1) return;
    const prevIdx =
      currentMediaIndexRef.current > 0 ? currentMediaIndexRef.current - 1 : totalItems - 1;
    navigateToIndex(prevIdx);
  }, [totalItems, navigateToIndex]);

  const handleNext = useCallback(() => {
    if (totalItems <= 1) return;
    const nextIdx =
      currentMediaIndexRef.current < totalItems - 1 ? currentMediaIndexRef.current + 1 : 0;
    navigateToIndex(nextIdx);
  }, [totalItems, navigateToIndex]);

  // Keyboard navigation (Arrow keys + Escape)
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        handlePrev();
      } else if (
        e.key === "ArrowRight" ||
        e.key === "ArrowDown" ||
        (e.key === " " && !(e.target instanceof HTMLVideoElement))
      ) {
        e.preventDefault();
        handleNext();
      } else if (e.key === "Escape") {
        e.preventDefault();
        handleExit();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, handlePrev, handleNext, handleExit]);

  // Helper to commit or smoothly settle a finished elastic carousel drag
  const settleCarouselDrag = useCallback(
    (dragX: number) => {
      const stageW = stageRef.current?.clientWidth || window.innerWidth || 360;
      const samples = velocitySamplesRef.current;
      let velocityX = 0;
      if (samples.length >= 2) {
        const latest = samples[samples.length - 1];
        // Pick earliest sample within last 90ms for responsive release velocity
        const cutoff = latest.t - 90;
        let baseline = samples[0];
        for (let i = samples.length - 1; i >= 0; i--) {
          if (samples[i].t <= cutoff) {
            baseline = samples[i];
            break;
          }
        }
        const dt = latest.t - baseline.t;
        if (dt > 4) {
          velocityX = (latest.x - baseline.x) / dt;
        }
      }

      const currIdx = currentMediaIndexRef.current;
      const targetIdx = decideSwipeTargetIndex({
        currentIndex: currIdx,
        totalItems,
        dragX,
        velocityX,
        slideWidth: stageW,
      });

      if (targetIdx !== currIdx) {
        const directionOffset = currIdx - targetIdx; // +1 if prev, -1 if next
        const targetTrackX = directionOffset * (stageW + SLIDE_GAP_PX);
        animateTrackTo(
          targetTrackX,
          0,
          () => {
            commitMediaIndex(targetIdx);
          },
          targetIdx
        );
      } else {
        animateTrackTo(0, 0, undefined, null);
      }
    },
    [totalItems, animateTrackTo, commitMediaIndex]
  );

  // Non-passive touch gesture engine on image stage (strictly skips video slides)
  useEffect(() => {
    if (!isOpen || !isImageMedia) return;
    const stage = stageRef.current;
    if (!stage) return;

    const getTouchDistance = (t1: Touch, t2: Touch) =>
      Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    const getLocalMidpointFromCenter = (t1: Touch, t2: Touch) => {
      const rect = stage.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const rawOffsetX = (t1.clientX + t2.clientX) / 2 - centerX;
      const rawOffsetY = (t1.clientY + t2.clientY) / 2 - centerY;
      return mapPointForRotation(rawOffsetX, rawOffsetY, isRotated90Ref.current);
    };

    const initPinchFromTouches = (t1: Touch, t2: Touch) => {
      wasMultiTouchRef.current = true;
      isPinchingRef.current = true;
      isPanningRef.current = false;
      isCarouselDraggingRef.current = false;
      // Settle outer track cleanly back to (0, 0) if transitioning from 1-finger carousel drag to pinch
      if (trackOffsetRef.current.x !== 0 || trackOffsetRef.current.y !== 0) {
        animateTrackTo(0, 0, undefined, null);
      }
      pinchStartDistRef.current = Math.max(1, getTouchDistance(t1, t2));
      pinchStartScaleRef.current = zoomStateRef.current.scale;
      pinchStartMidRef.current = getLocalMidpointFromCenter(t1, t2);
      pinchStartTranslateRef.current = {
        x: zoomStateRef.current.x,
        y: zoomStateRef.current.y,
      };
    };

    const interruptTrackSpringIfNeeded = () => {
      const stageW = stage.clientWidth || 360;
      const pending = pendingSlideTargetRef.current;
      cancelTrackSpring();

      if (pending !== null && pending !== currentMediaIndexRef.current) {
        // Shift baseline without visual jump and commit the pending slide immediately
        const deltaIndex = pending - currentMediaIndexRef.current;
        const shiftedX = trackOffsetRef.current.x + deltaIndex * (stageW + SLIDE_GAP_PX);
        commitMediaIndex(pending);
        trackOffsetRef.current = { x: shiftedX, y: trackOffsetRef.current.y };
        applyTrackTransformImmediate(shiftedX, trackOffsetRef.current.y);
      }

      carouselBaseOffsetRef.current = { ...trackOffsetRef.current };
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        if (e.cancelable) e.preventDefault();
        initPinchFromTouches(e.touches[0], e.touches[1]);
        return;
      }

      if (e.touches.length === 1) {
        const t = e.touches[0];
        if (zoomStateRef.current.scale > ZOOM_ACTIVE_THRESHOLD) {
          isPanningRef.current = true;
          isCarouselDraggingRef.current = false;
          panStartPointRef.current = { x: t.clientX, y: t.clientY };
          panStartTranslateRef.current = {
            x: zoomStateRef.current.x,
            y: zoomStateRef.current.y,
          };
        } else {
          wasMultiTouchRef.current = false;
          isPinchingRef.current = false;
          isPanningRef.current = false;
          isCarouselDraggingRef.current = true;
          interruptTrackSpringIfNeeded();
          carouselStartRawRef.current = { x: t.clientX, y: t.clientY };
          lastDragLocalXRef.current = carouselBaseOffsetRef.current.x;
          velocitySamplesRef.current = [
            { x: carouselBaseOffsetRef.current.x, t: performance.now() },
          ];
        }
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        if (e.cancelable) e.preventDefault();

        if (!isPinchingRef.current) {
          initPinchFromTouches(e.touches[0], e.touches[1]);
          return;
        }

        const dist = Math.max(1, getTouchDistance(e.touches[0], e.touches[1]));
        const rawScale = pinchStartScaleRef.current * (dist / pinchStartDistRef.current);
        const nextScale = Math.max(MIN_ZOOM_SCALE, Math.min(MAX_ZOOM_SCALE, rawScale));

        if (nextScale <= ZOOM_ACTIVE_THRESHOLD) {
          scheduleZoomTransform(nextScale, 0, 0);
          return;
        }

        const midNow = getLocalMidpointFromCenter(e.touches[0], e.touches[1]);
        const scaleRatio = nextScale / pinchStartScaleRef.current;
        const rawX =
          midNow.x - (pinchStartMidRef.current.x - pinchStartTranslateRef.current.x) * scaleRatio;
        const rawY =
          midNow.y - (pinchStartMidRef.current.y - pinchStartTranslateRef.current.y) * scaleRatio;

        const clamped = clampTranslation(rawX, rawY, nextScale);
        scheduleZoomTransform(nextScale, clamped.x, clamped.y);
        return;
      }

      if (e.touches.length === 1) {
        const t = e.touches[0];

        if (
          isPanningRef.current &&
          !wasMultiTouchRef.current &&
          zoomStateRef.current.scale > ZOOM_ACTIVE_THRESHOLD
        ) {
          if (e.cancelable) e.preventDefault();
          const localDelta = mapDeltaForRotation(
            t.clientX - panStartPointRef.current.x,
            t.clientY - panStartPointRef.current.y,
            isRotated90Ref.current
          );
          const clamped = clampTranslation(
            panStartTranslateRef.current.x + localDelta.x,
            panStartTranslateRef.current.y + localDelta.y,
            zoomStateRef.current.scale
          );
          scheduleZoomTransform(zoomStateRef.current.scale, clamped.x, clamped.y);
          return;
        }

        if (
          isCarouselDraggingRef.current &&
          !wasMultiTouchRef.current &&
          canCarouselSwipe(zoomStateRef.current.scale, isPinchingRef.current)
        ) {
          if (e.cancelable) e.preventDefault();
          const localDelta = mapDeltaForRotation(
            t.clientX - carouselStartRawRef.current.x,
            t.clientY - carouselStartRawRef.current.y,
            isRotated90Ref.current
          );
          const rawDragX = carouselBaseOffsetRef.current.x + localDelta.x;
          const rawDragY = carouselBaseOffsetRef.current.y + localDelta.y;
          const elastic = computeElasticOffsets({
            dx: rawDragX,
            dy: rawDragY,
            currentIndex: currentMediaIndexRef.current,
            totalItems,
            maxBoundaryResistance: PRESENTATION_BOUNDARY_MAX_RESISTANCE_PX,
            maxVerticalElastic: PRESENTATION_MAX_VERTICAL_ELASTIC_PX,
          });
          lastDragLocalXRef.current = rawDragX;
          const now = performance.now();
          const samples = velocitySamplesRef.current;
          samples.push({ x: rawDragX, t: now });
          if (samples.length > 8) samples.shift();
          scheduleTrackTransform(elastic.x, elastic.y);
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      // Transition cleanly from two-finger pinch to one-finger pan without triggering swipe
      if (e.touches.length === 1) {
        if (isPinchingRef.current) {
          isPinchingRef.current = false;
          if (zoomStateRef.current.scale > ZOOM_ACTIVE_THRESHOLD) {
            const remaining = e.touches[0];
            isPanningRef.current = true;
            panStartPointRef.current = { x: remaining.clientX, y: remaining.clientY };
            panStartTranslateRef.current = {
              x: zoomStateRef.current.x,
              y: zoomStateRef.current.y,
            };
          }
        }
        return;
      }

      if (e.touches.length === 0) {
        const currentScale = zoomStateRef.current.scale;

        if (currentScale <= 1.04) {
          if (
            currentScale !== 1 ||
            zoomStateRef.current.x !== 0 ||
            zoomStateRef.current.y !== 0
          ) {
            zoomStateRef.current = { scale: 1, x: 0, y: 0 };
            syncZoomIndicator(false);
            applyZoomTransformImmediate(1, 0, 0, true);
          } else {
            syncZoomIndicator(false);
          }
        }

        if (
          isCarouselDraggingRef.current &&
          !wasMultiTouchRef.current &&
          !isPanningRef.current &&
          canCarouselSwipe(currentScale, isPinchingRef.current)
        ) {
          settleCarouselDrag(lastDragLocalXRef.current);
        }

        isPinchingRef.current = false;
        isPanningRef.current = false;
        isCarouselDraggingRef.current = false;
        wasMultiTouchRef.current = false;
      }
    };

    stage.addEventListener("touchstart", onTouchStart, { passive: false });
    stage.addEventListener("touchmove", onTouchMove, { passive: false });
    stage.addEventListener("touchend", onTouchEnd, { passive: true });
    stage.addEventListener("touchcancel", onTouchEnd, { passive: true });

    return () => {
      stage.removeEventListener("touchstart", onTouchStart);
      stage.removeEventListener("touchmove", onTouchMove);
      stage.removeEventListener("touchend", onTouchEnd);
      stage.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [
    isOpen,
    isImageMedia,
    totalItems,
    clampTranslation,
    scheduleZoomTransform,
    applyZoomTransformImmediate,
    scheduleTrackTransform,
    applyTrackTransformImmediate,
    animateTrackTo,
    cancelTrackSpring,
    commitMediaIndex,
    settleCarouselDrag,
    syncZoomIndicator,
  ]);

  // Desktop mouse drag (both zoomed panning and 1x carousel drag)
  useEffect(() => {
    if (!isOpen || !isImageMedia) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (!isMouseDraggingRef.current) return;
      const localDelta = mapDeltaForRotation(
        e.clientX - panStartPointRef.current.x,
        e.clientY - panStartPointRef.current.y,
        isRotated90Ref.current
      );

      if (mouseModeRef.current === "pan") {
        const clamped = clampTranslation(
          panStartTranslateRef.current.x + localDelta.x,
          panStartTranslateRef.current.y + localDelta.y,
          zoomStateRef.current.scale
        );
        scheduleZoomTransform(zoomStateRef.current.scale, clamped.x, clamped.y);
      } else if (mouseModeRef.current === "carousel") {
        const rawX = carouselBaseOffsetRef.current.x + localDelta.x;
        const rawY = carouselBaseOffsetRef.current.y + localDelta.y;
        const elastic = computeElasticOffsets({
          dx: rawX,
          dy: rawY,
          currentIndex: currentMediaIndexRef.current,
          totalItems,
          maxBoundaryResistance: PRESENTATION_BOUNDARY_MAX_RESISTANCE_PX,
          maxVerticalElastic: PRESENTATION_MAX_VERTICAL_ELASTIC_PX,
        });
        lastDragLocalXRef.current = rawX;
        const samples = velocitySamplesRef.current;
        samples.push({ x: rawX, t: performance.now() });
        if (samples.length > 8) samples.shift();
        scheduleTrackTransform(elastic.x, elastic.y);
      }
    };

    const handleMouseUp = () => {
      if (!isMouseDraggingRef.current) return;
      const mode = mouseModeRef.current;
      isMouseDraggingRef.current = false;
      mouseModeRef.current = "none";

      if (mode === "carousel") {
        if (Math.abs(lastDragLocalXRef.current) < TAP_MAX_MOVEMENT_PX) {
          animateTrackTo(0, 0, undefined, null);
        } else {
          settleCarouselDrag(lastDragLocalXRef.current);
        }
      }
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      isMouseDraggingRef.current = false;
      mouseModeRef.current = "none";
    };
  }, [
    isOpen,
    isImageMedia,
    totalItems,
    clampTranslation,
    scheduleZoomTransform,
    scheduleTrackTransform,
    animateTrackTo,
    settleCarouselDrag,
  ]);

  const handleStageMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || !isImageMedia) return;
    e.preventDefault();
    isMouseDraggingRef.current = true;
    panStartPointRef.current = { x: e.clientX, y: e.clientY };

    if (zoomStateRef.current.scale > ZOOM_ACTIVE_THRESHOLD) {
      mouseModeRef.current = "pan";
      panStartTranslateRef.current = {
        x: zoomStateRef.current.x,
        y: zoomStateRef.current.y,
      };
    } else {
      mouseModeRef.current = "carousel";
      cancelTrackSpring();
      carouselBaseOffsetRef.current = { ...trackOffsetRef.current };
      lastDragLocalXRef.current = carouselBaseOffsetRef.current.x;
      velocitySamplesRef.current = [
        { x: carouselBaseOffsetRef.current.x, t: performance.now() },
      ];
    }
  };

  const handleImageDoubleClick = (e: React.MouseEvent) => {
    if (!isImageMedia) return;
    if (zoomStateRef.current.scale > ZOOM_ACTIVE_THRESHOLD) {
      resetZoom(true);
      return;
    }
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const targetScale = 2;
    const rawOffsetX = e.clientX - (rect.left + rect.width / 2);
    const rawOffsetY = e.clientY - (rect.top + rect.height / 2);
    const localPoint = mapPointForRotation(rawOffsetX, rawOffsetY, isRotated90Ref.current);

    const clamped = clampTranslation(
      -localPoint.x * (targetScale - 1),
      -localPoint.y * (targetScale - 1),
      targetScale
    );
    zoomStateRef.current = { scale: targetScale, x: clamped.x, y: clamped.y };
    syncZoomIndicator(true);
    applyZoomTransformImmediate(targetScale, clamped.x, clamped.y, true);
  };

  const handleToggleManualRotation = () => {
    resetZoom(false);
    resetTrackAndGestures();
    setIsMediaMenuOpen(false);
    setOrientationPreference(isEffectiveLandscape ? "portrait" : "landscape");
  };

  if (!isOpen) return null;

  // Build windowed neighborhood [-1, 0, +1] so adjacent slides peek seamlessly without eager full-gallery decode
  const windowedOffsets = [-1, 0, 1];
  const rotatedContainerStyle: React.CSSProperties =
    isRotated90 && viewportSize.width > 0 && viewportSize.height > 0
      ? {
          top: "50%",
          left: "50%",
          right: "auto",
          bottom: "auto",
          width: `${viewportSize.height}px`,
          height: `${viewportSize.width}px`,
          transform: "translate3d(-50%, -50%, 0) rotate(90deg)",
          transformOrigin: "center center",
          paddingTop: "env(safe-area-inset-right, 0px)",
          paddingRight: "env(safe-area-inset-bottom, 0px)",
          paddingBottom: "env(safe-area-inset-left, 0px)",
          paddingLeft: "env(safe-area-inset-top, 0px)",
        }
      : {
          paddingTop: "env(safe-area-inset-top, 0px)",
          paddingRight: "env(safe-area-inset-right, 0px)",
          paddingBottom: "env(safe-area-inset-bottom, 0px)",
          paddingLeft: "env(safe-area-inset-left, 0px)",
        };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${product.name} presentation viewer`}
      style={rotatedContainerStyle}
      className={`fixed inset-0 z-50 flex flex-col justify-between select-none overflow-hidden transition-colors duration-150 ${
        isDarkTheme ? "bg-black text-white" : "bg-white text-slate-900"
      }`}
    >
      {/* Minimal Compact Three-Section Toolbar */}
      <header
        className={`relative z-30 shrink-0 grid grid-cols-[1fr_auto_1fr] items-center px-2 sm:px-4 py-1 ${
          isDarkTheme ? "text-white" : "text-slate-900"
        }`}
      >
        {/* Left: Exit */}
        <div className="justify-self-start flex items-center">
          <button
            type="button"
            onClick={handleExit}
            aria-label="Exit Presentation"
            title="Exit Presentation"
            className={`min-w-[44px] min-h-[44px] px-2 inline-flex items-center gap-1.5 rounded-lg text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              isDarkTheme
                ? "text-white/90 hover:text-white hover:bg-white/10 active:bg-white/15"
                : "text-slate-700 hover:text-slate-950 hover:bg-slate-900/5 active:bg-slate-900/10"
            }`}
          >
            <X className="w-5 h-5 stroke-[1.75] shrink-0" />
            <span>Exit</span>
          </button>
        </div>

        {/* Center: Viewport-centered media counter & lightweight on-demand selector */}
        <div className="justify-self-center relative flex items-center justify-center">
          {totalItems > 1 && (
            <>
              <button
                type="button"
                onClick={() => setIsMediaMenuOpen((prev) => !prev)}
                aria-expanded={isMediaMenuOpen}
                aria-haspopup="menu"
                aria-label={`Media ${currentMediaIndex + 1} of ${totalItems}. Open media selector`}
                title="Jump to image or video"
                className={`min-w-[44px] min-h-[44px] px-2.5 flex items-center justify-center rounded-lg text-xs sm:text-sm font-medium tabular-nums transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                  isDarkTheme
                    ? "text-white/75 hover:text-white hover:bg-white/10 active:bg-white/15"
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-900/5 active:bg-slate-900/10"
                }`}
              >
                {currentMediaIndex + 1} / {totalItems}
              </button>

              {isMediaMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-20"
                    onClick={() => setIsMediaMenuOpen(false)}
                    aria-hidden="true"
                  />
                  <div
                    role="menu"
                    aria-label="Select media item"
                    className={`absolute top-full left-1/2 -translate-x-1/2 mt-1 z-30 min-w-[168px] max-h-[55vh] overflow-y-auto rounded-xl border py-1 ${
                      isDarkTheme
                        ? "bg-neutral-950 border-white/15 text-white"
                        : "bg-white border-slate-200 text-slate-900"
                    }`}
                  >
                    {mediaItems.map((item, idx) => {
                      const active = idx === currentMediaIndex;
                      const videoOrdinal =
                        item.type === "video"
                          ? mediaItems.slice(0, idx + 1).filter((m) => m.type === "video").length
                          : 0;
                      const label =
                        item.type === "video"
                          ? item.title || `Video ${videoOrdinal}`
                          : `Image ${idx + 1}`;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            navigateToIndex(idx);
                            setIsMediaMenuOpen(false);
                          }}
                          className={`w-full min-h-[40px] px-3 py-1.5 flex items-center justify-between gap-2 text-left text-xs transition-colors cursor-pointer ${
                            active
                              ? isDarkTheme
                                ? "bg-white/15 text-white font-semibold"
                                : "bg-slate-100 text-slate-950 font-semibold"
                              : isDarkTheme
                              ? "text-white/80 hover:bg-white/10"
                              : "text-slate-700 hover:bg-slate-50"
                          }`}
                        >
                          <span className="truncate">{label}</span>
                          {item.type === "video" && (
                            <Play className="w-3.5 h-3.5 shrink-0 opacity-75" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          )}
        </div>

        {/* Right: Device Rotation & Light/Dark Theme */}
        <div className="justify-self-end flex items-center gap-0.5 sm:gap-1">
          <button
            type="button"
            onClick={handleToggleManualRotation}
            aria-pressed={orientationPreference !== "auto"}
            aria-label={
              isEffectiveLandscape
                ? "Switch presentation view to portrait"
                : "Switch presentation view to landscape"
            }
            title={
              isEffectiveLandscape
                ? "Switch presentation view to portrait"
                : "Rotate presentation view to landscape"
            }
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              orientationPreference !== "auto"
                ? isDarkTheme
                  ? "text-blue-400 hover:bg-white/10 active:bg-white/15"
                  : "text-blue-600 hover:bg-slate-900/5 active:bg-slate-900/10"
                : isDarkTheme
                ? "text-white/85 hover:text-white hover:bg-white/10 active:bg-white/15"
                : "text-slate-700 hover:text-slate-950 hover:bg-slate-900/5 active:bg-slate-900/10"
            }`}
          >
            <RotateCwSquare className="w-5 h-5 stroke-[1.75]" />
          </button>

          <button
            type="button"
            onClick={() => setIsDarkTheme((prev) => !prev)}
            aria-label={isDarkTheme ? "Switch to White Background" : "Switch to Dark Background"}
            title={isDarkTheme ? "Switch to White Background" : "Switch to Dark Background"}
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              isDarkTheme
                ? "text-white/85 hover:text-white hover:bg-white/10 active:bg-white/15"
                : "text-slate-700 hover:text-slate-950 hover:bg-slate-900/5 active:bg-slate-900/10"
            }`}
          >
            {isDarkTheme ? (
              <Sun className="w-5 h-5 stroke-[1.75]" />
            ) : (
              <Moon className="w-5 h-5 stroke-[1.75]" />
            )}
          </button>
        </div>
      </header>

      {/* Main Full-Bleed Viewing Area */}
      <main
        aria-roledescription="carousel"
        aria-label={`${product.name} media viewer`}
        className={`relative flex-1 min-h-0 w-full flex items-center justify-center overflow-hidden ${
          isEffectiveLandscape ? "px-2 py-1 sm:px-4" : "px-2 sm:px-6"
        }`}
      >
        {totalItems === 0 ? (
          <div className={`text-center space-y-2 ${isDarkTheme ? "text-slate-500" : "text-slate-400"}`}>
            <Package className="w-16 h-16 mx-auto stroke-[1.2]" />
            <p className="text-sm font-medium">No media available for this product</p>
          </div>
        ) : isImageMedia ? (
          <div
            ref={stageRef}
            onMouseDown={handleStageMouseDown}
            onDoubleClick={handleImageDoubleClick}
            className={`relative w-full h-full overflow-hidden touch-none ${
              isZoomed ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"
            }`}
            style={{ touchAction: "none" }}
          >
            {/* Outer Elastic Carousel Layer (windowed neighbors [-1, 0, +1]) */}
            <div
              ref={trackRef}
              className="relative w-full h-full will-change-transform"
              style={{ transform: "translate3d(0px, 0px, 0px)" }}
            >
              {windowedOffsets.map((offset) => {
                const idx = currentMediaIndex + offset;
                if (idx < 0 || idx >= totalItems) return null;
                const item = mediaItems[idx];
                const isCenter = offset === 0;

                return (
                  <div
                    key={`${item.id}-${offset}`}
                    className="absolute inset-0 flex items-center justify-center"
                    style={{
                      transform:
                        offset === 0
                          ? "none"
                          : `translate3d(calc(${offset * 100}% + ${offset * SLIDE_GAP_PX}px), 0, 0)`,
                    }}
                  >
                    {item.type === "image" ? (
                      <img
                        ref={isCenter ? imgRef : undefined}
                        src={getOptimizedImageUrl(item.url, IMAGE_PROFILES.presentation)}
                        alt={item.altText || product.name}
                        draggable={false}
                        decoding="async"
                        className="max-h-full max-w-full object-contain will-change-transform select-none"
                        style={
                          isCenter
                            ? { transformOrigin: "center center" }
                            : undefined
                        }
                      />
                    ) : (
                      /* Light static preview card when adjacent item is a video (never auto-mounts/plays offscreen video) */
                      <div
                        className={`flex flex-col items-center justify-center gap-3 rounded-2xl p-6 max-w-sm w-full mx-4 border ${
                          isDarkTheme
                            ? "bg-white/5 border-white/15 text-white"
                            : "bg-slate-50 border-slate-200 text-slate-800"
                        }`}
                      >
                        <div className="relative w-32 h-24 rounded-xl overflow-hidden bg-slate-900 flex items-center justify-center">
                          {item.thumbnailUrl ? (
                            <img
                              src={getOptimizedImageUrl(item.thumbnailUrl, IMAGE_PROFILES.thumbnail)}
                              alt={item.title || "Video preview"}
                              className="w-full h-full object-cover opacity-80"
                            />
                          ) : item.youtubeVideoId ? (
                            <img
                              src={`https://img.youtube.com/vi/${item.youtubeVideoId}/hqdefault.jpg`}
                              alt={item.title || "Video preview"}
                              className="w-full h-full object-cover opacity-80"
                            />
                          ) : null}
                          <div className="absolute inset-0 flex items-center justify-center bg-black/35">
                            <Play className="w-8 h-8 text-white fill-white" />
                          </div>
                        </div>
                        <span className="text-xs font-medium text-center line-clamp-2">
                          {item.title || "Product Video"}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          /* Active Video Slide: No swipe/zoom wrappers to preserve playback controls completely */
          <div
            className={`w-full h-full max-w-5xl flex items-center justify-center ${
              isEffectiveLandscape ? "py-0.5" : "py-2"
            }`}
          >
            {currentMedia.youtubeVideoId ? (
              <iframe
                key={currentMedia.id}
                src={`https://www.youtube-nocookie.com/embed/${currentMedia.youtubeVideoId}?autoplay=1&controls=1&rel=0`}
                title={currentMedia.title || "Product Video Demo"}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                className={`w-full h-full max-h-full aspect-video rounded-xl border ${
                  isDarkTheme ? "border-white/10 bg-black" : "border-slate-200 bg-black"
                }`}
              />
            ) : (
              <video
                key={currentMedia.id}
                src={currentMedia.url}
                controls
                autoPlay
                className="max-h-full max-w-full rounded-xl"
              />
            )}
          </div>
        )}

        {/* Conditional Reset Zoom control (keeps top toolbar strictly minimal) */}
        {isImageMedia && isZoomed && (
          <button
            type="button"
            onClick={() => resetZoom(true)}
            aria-label="Reset image zoom to 1x"
            title="Reset image zoom to 1x"
            className={`absolute bottom-3 left-1/2 -translate-x-1/2 z-20 min-h-[44px] px-3.5 inline-flex items-center gap-1.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              isDarkTheme
                ? "bg-neutral-900 text-white border-white/25 hover:bg-neutral-800"
                : "bg-white text-slate-900 border-slate-300 hover:bg-slate-50"
            }`}
          >
            <RotateCcw className="w-4 h-4 stroke-[1.75]" />
            <span>Reset</span>
          </button>
        )}
      </main>

      {/* Bottom Horizontally Scrollable Amazon-Inspired Thumbnail Strip (Portrait only; unmounted in Landscape) */}
      {hasMultiple && !isEffectiveLandscape && (
        <footer
          onTouchStart={(e) => e.stopPropagation()}
          onTouchMove={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          className={`relative z-20 shrink-0 px-3 sm:px-6 pt-2 pb-2.5 sm:pb-3 flex justify-center transition-colors ${
            isDarkTheme
              ? "bg-gradient-to-t from-black/85 via-black/45 to-transparent"
              : "bg-gradient-to-t from-white/95 via-white/75 to-transparent"
          }`}
        >
          <div
            ref={thumbStripRef}
            className="flex items-center gap-2 max-w-full overflow-x-auto py-1 px-1 scroll-smooth"
            style={{ touchAction: "pan-x", WebkitOverflowScrolling: "touch" }}
          >
            {mediaItems.map((item, idx) => {
              const isSelected = idx === currentMediaIndex;
              const thumbSrc =
                item.type === "image"
                  ? getOptimizedImageUrl(item.url, IMAGE_PROFILES.thumbnail)
                  : item.thumbnailUrl
                  ? getOptimizedImageUrl(item.thumbnailUrl, IMAGE_PROFILES.thumbnail)
                  : item.youtubeVideoId
                  ? `https://img.youtube.com/vi/${item.youtubeVideoId}/default.jpg`
                  : null;

              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    thumbButtonRefs.current[idx] = el;
                  }}
                  type="button"
                  onClick={() => navigateToIndex(idx)}
                  aria-label={
                    item.type === "video"
                      ? `Play video ${idx + 1}`
                      : `View image ${idx + 1}`
                  }
                  aria-current={isSelected ? "true" : undefined}
                  className={`relative w-12 h-12 sm:w-14 sm:h-14 rounded-lg overflow-hidden shrink-0 cursor-pointer transition-all border-2 ${
                    isSelected
                      ? isDarkTheme
                        ? "border-blue-400 ring-2 ring-blue-400/35 opacity-100 scale-[1.03]"
                        : "border-blue-600 ring-2 ring-blue-500/25 opacity-100 scale-[1.03]"
                      : isDarkTheme
                      ? "border-white/15 opacity-60 hover:opacity-95 bg-white/5"
                      : "border-slate-200 opacity-70 hover:opacity-100 bg-slate-50"
                  }`}
                  title={
                    item.type === "video"
                      ? item.title || `Video ${idx + 1}`
                      : `Image ${idx + 1}`
                  }
                >
                  {thumbSrc ? (
                    <img
                      src={thumbSrc}
                      alt={
                        item.type === "image"
                          ? item.altText || `${product.name} view ${idx + 1}`
                          : item.title || "Video thumbnail"
                      }
                      loading="lazy"
                      draggable={false}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div
                      className={`w-full h-full flex items-center justify-center ${
                        isDarkTheme ? "bg-white/10 text-white/70" : "bg-slate-100 text-slate-500"
                      }`}
                    >
                      <Play className="w-4 h-4" />
                    </div>
                  )}

                  {item.type === "video" && thumbSrc && (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/35">
                      <span className="w-5 h-5 rounded-full bg-white/90 text-slate-900 flex items-center justify-center shadow-xs">
                        <Play className="w-3 h-3 fill-slate-900 ml-0.5" />
                      </span>
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </footer>
      )}
    </div>
  );
}
