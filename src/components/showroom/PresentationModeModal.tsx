"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  X,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  Package,
  Sun,
  Moon,
  RotateCcw,
} from "lucide-react";
import { getOptimizedImageUrl, IMAGE_PROFILES } from "@/lib/cloudinary-url";
import type { CatalogueProductItem } from "@/types";

interface PresentationModeModalProps {
  isOpen: boolean;
  onClose: () => void;
  product: CatalogueProductItem;
  allProducts?: CatalogueProductItem[];
  defaultTheme?: "light" | "dark";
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

export function PresentationModeModal({
  isOpen,
  onClose,
  product,
  defaultTheme = "light",
}: PresentationModeModalProps) {
  const [currentMediaIndex, setCurrentMediaIndex] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isDarkTheme, setIsDarkTheme] = useState(defaultTheme === "dark");
  const [isZoomed, setIsZoomed] = useState(false);

  // Refs for gesture state and zero-re-render GPU transforms
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const zoomStateRef = useRef<{ scale: number; x: number; y: number }>({
    scale: 1,
    x: 0,
    y: 0,
  });
  const isZoomedRef = useRef(false);
  const rafIdRef = useRef<number | null>(null);

  // Gesture tracking refs
  const isPinchingRef = useRef(false);
  const wasMultiTouchRef = useRef(false);
  const isPanningRef = useRef(false);
  const isMouseDraggingRef = useRef(false);
  const pinchStartDistRef = useRef(0);
  const pinchStartScaleRef = useRef(1);
  const pinchStartMidRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const pinchStartTranslateRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const panStartPointRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const panStartTranslateRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  // Preserve underlying Product Detail page scroll across fullscreen & modal open/exit
  const savedScrollYRef = useRef<number>(0);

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

  const syncZoomIndicator = useCallback((zoomed: boolean) => {
    if (isZoomedRef.current !== zoomed) {
      isZoomedRef.current = zoomed;
      setIsZoomed(zoomed);
    }
  }, []);

  const applyTransformImmediate = useCallback(
    (scale: number, x: number, y: number, animate: boolean = false) => {
      const img = imgRef.current;
      if (!img) return;
      img.style.transition = animate ? "transform 180ms ease-out" : "none";
      img.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
    },
    []
  );

  const scheduleTransform = useCallback(
    (scale: number, x: number, y: number) => {
      zoomStateRef.current = { scale, x, y };
      syncZoomIndicator(scale > ZOOM_ACTIVE_THRESHOLD);

      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
      }
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        const curr = zoomStateRef.current;
        applyTransformImmediate(curr.scale, curr.x, curr.y, false);
      });
    },
    [applyTransformImmediate, syncZoomIndicator]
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

    const maxX = Math.max(0, (baseW * scale - stageW) / 2);
    const maxY = Math.max(0, (baseH * scale - stageH) / 2);

    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    };
  }, []);

  const resetZoom = useCallback(
    (animate: boolean = false) => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      isPinchingRef.current = false;
      isPanningRef.current = false;
      isMouseDraggingRef.current = false;
      wasMultiTouchRef.current = false;
      swipeStartRef.current = null;
      zoomStateRef.current = { scale: 1, x: 0, y: 0 };
      syncZoomIndicator(false);
      applyTransformImmediate(1, 0, 0, animate);
    },
    [applyTransformImmediate, syncZoomIndicator]
  );

  // Reset media index, theme, and zoom when product or open state changes
  useEffect(() => {
    if (isOpen) {
      setCurrentMediaIndex(0);
      setIsDarkTheme(defaultTheme === "dark");
    }
    resetZoom(false);
  }, [isOpen, product.id, defaultTheme, resetZoom]);

  // Reset zoom whenever switching between images/videos
  useEffect(() => {
    resetZoom(false);
  }, [currentMediaIndex, resetZoom]);

  // Lock background scroll, capture & restore scroll position, and manage browser fullscreen
  useEffect(() => {
    if (!isOpen) return;

    savedScrollYRef.current = window.scrollY;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const el = document.documentElement;
    if (el.requestFullscreen) {
      el.requestFullscreen()
        .then(() => setIsFullscreen(true))
        .catch(() => {});
    }

    const handleFullscreenChange = () => {
      const active = Boolean(document.fullscreenElement);
      setIsFullscreen(active);
      const curr = zoomStateRef.current;
      const clamped = clampTranslation(curr.x, curr.y, curr.scale);
      scheduleTransform(curr.scale, clamped.x, clamped.y);
      if (!active && Math.abs(window.scrollY - savedScrollYRef.current) > 1) {
        window.scrollTo(0, savedScrollYRef.current);
      }
    };

    const handleViewportResize = () => {
      const curr = zoomStateRef.current;
      if (curr.scale <= ZOOM_ACTIVE_THRESHOLD) {
        resetZoom(false);
        return;
      }
      const clamped = clampTranslation(curr.x, curr.y, curr.scale);
      scheduleTransform(curr.scale, clamped.x, clamped.y);
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    window.addEventListener("resize", handleViewportResize);
    window.addEventListener("orientationchange", handleViewportResize);

    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      window.removeEventListener("resize", handleViewportResize);
      window.removeEventListener("orientationchange", handleViewportResize);

      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }

      document.body.style.overflow = previousOverflow;

      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }

      const targetScrollY = savedScrollYRef.current;
      if (Math.abs(window.scrollY - targetScrollY) > 1) {
        window.scrollTo(0, targetScrollY);
      }
    };
  }, [isOpen, clampTranslation, scheduleTransform, resetZoom]);

  const handleExit = useCallback(() => {
    resetZoom(false);
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    onClose();
  }, [onClose, resetZoom]);

  const handlePrev = useCallback(() => {
    if (totalItems <= 1) return;
    resetZoom(false);
    setCurrentMediaIndex((prev) => (prev > 0 ? prev - 1 : totalItems - 1));
  }, [totalItems, resetZoom]);

  const handleNext = useCallback(() => {
    if (totalItems <= 1) return;
    resetZoom(false);
    setCurrentMediaIndex((prev) => (prev < totalItems - 1 ? prev + 1 : 0));
  }, [totalItems, resetZoom]);

  // Keyboard navigation (Arrow keys + Escape)
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        handlePrev();
      } else if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === " ") {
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

  // Non-passive touch gesture handlers strictly on the image stage (never attached to video items)
  useEffect(() => {
    if (!isOpen || !isImageMedia) return;
    const stage = stageRef.current;
    if (!stage) return;

    const getTouchDistance = (t1: Touch, t2: Touch) => {
      return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
    };

    const getMidpointFromCenter = (t1: Touch, t2: Touch) => {
      const rect = stage.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      return {
        x: (t1.clientX + t2.clientX) / 2 - centerX,
        y: (t1.clientY + t2.clientY) / 2 - centerY,
      };
    };

    const initPinchFromTouches = (t1: Touch, t2: Touch) => {
      wasMultiTouchRef.current = true;
      isPinchingRef.current = true;
      isPanningRef.current = false;
      swipeStartRef.current = null;
      pinchStartDistRef.current = Math.max(1, getTouchDistance(t1, t2));
      pinchStartScaleRef.current = zoomStateRef.current.scale;
      pinchStartMidRef.current = getMidpointFromCenter(t1, t2);
      pinchStartTranslateRef.current = {
        x: zoomStateRef.current.x,
        y: zoomStateRef.current.y,
      };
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
          panStartPointRef.current = { x: t.clientX, y: t.clientY };
          panStartTranslateRef.current = {
            x: zoomStateRef.current.x,
            y: zoomStateRef.current.y,
          };
          swipeStartRef.current = null;
        } else {
          wasMultiTouchRef.current = false;
          isPinchingRef.current = false;
          isPanningRef.current = false;
          swipeStartRef.current = { x: t.clientX, y: t.clientY };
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
        const rawScale =
          pinchStartScaleRef.current * (dist / pinchStartDistRef.current);
        const nextScale = Math.max(
          MIN_ZOOM_SCALE,
          Math.min(MAX_ZOOM_SCALE, rawScale)
        );

        if (nextScale <= ZOOM_ACTIVE_THRESHOLD) {
          scheduleTransform(nextScale, 0, 0);
          return;
        }

        const midNow = getMidpointFromCenter(e.touches[0], e.touches[1]);
        const scaleRatio = nextScale / pinchStartScaleRef.current;
        const rawX =
          midNow.x -
          (pinchStartMidRef.current.x - pinchStartTranslateRef.current.x) *
            scaleRatio;
        const rawY =
          midNow.y -
          (pinchStartMidRef.current.y - pinchStartTranslateRef.current.y) *
            scaleRatio;

        const clamped = clampTranslation(rawX, rawY, nextScale);
        scheduleTransform(nextScale, clamped.x, clamped.y);
        return;
      }

      if (
        e.touches.length === 1 &&
        isPanningRef.current &&
        !wasMultiTouchRef.current &&
        zoomStateRef.current.scale > ZOOM_ACTIVE_THRESHOLD
      ) {
        if (e.cancelable) e.preventDefault();
        const t = e.touches[0];
        const dx = t.clientX - panStartPointRef.current.x;
        const dy = t.clientY - panStartPointRef.current.y;
        const clamped = clampTranslation(
          panStartTranslateRef.current.x + dx,
          panStartTranslateRef.current.y + dy,
          zoomStateRef.current.scale
        );
        scheduleTransform(zoomStateRef.current.scale, clamped.x, clamped.y);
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
            panStartPointRef.current = {
              x: remaining.clientX,
              y: remaining.clientY,
            };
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
          if (currentScale !== 1 || zoomStateRef.current.x !== 0 || zoomStateRef.current.y !== 0) {
            zoomStateRef.current = { scale: 1, x: 0, y: 0 };
            syncZoomIndicator(false);
            applyTransformImmediate(1, 0, 0, true);
          } else {
            syncZoomIndicator(false);
          }
        }

        // Single-finger horizontal swipe navigation ONLY when at 1x and not from a multi-touch/pan gesture
        if (
          !wasMultiTouchRef.current &&
          !isPanningRef.current &&
          currentScale <= ZOOM_ACTIVE_THRESHOLD &&
          swipeStartRef.current &&
          e.changedTouches.length > 0
        ) {
          const touchEnd = e.changedTouches[0];
          const diffX = swipeStartRef.current.x - touchEnd.clientX;
          const diffY = Math.abs(swipeStartRef.current.y - touchEnd.clientY);

          if (Math.abs(diffX) > 40 && Math.abs(diffX) > diffY) {
            if (diffX > 0) {
              handleNext();
            } else {
              handlePrev();
            }
          }
        }

        isPinchingRef.current = false;
        isPanningRef.current = false;
        wasMultiTouchRef.current = false;
        swipeStartRef.current = null;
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
    currentMediaIndex,
    clampTranslation,
    scheduleTransform,
    applyTransformImmediate,
    syncZoomIndicator,
    handleNext,
    handlePrev,
  ]);

  // Desktop mouse drag panning when zoomed in + cleanup
  useEffect(() => {
    if (!isOpen || !isImageMedia) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (!isMouseDraggingRef.current) return;
      const dx = e.clientX - panStartPointRef.current.x;
      const dy = e.clientY - panStartPointRef.current.y;
      const clamped = clampTranslation(
        panStartTranslateRef.current.x + dx,
        panStartTranslateRef.current.y + dy,
        zoomStateRef.current.scale
      );
      scheduleTransform(zoomStateRef.current.scale, clamped.x, clamped.y);
    };

    const handleMouseUp = () => {
      isMouseDraggingRef.current = false;
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      isMouseDraggingRef.current = false;
    };
  }, [isOpen, isImageMedia, clampTranslation, scheduleTransform]);

  const handleImageMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || zoomStateRef.current.scale <= ZOOM_ACTIVE_THRESHOLD) return;
    e.preventDefault();
    isMouseDraggingRef.current = true;
    panStartPointRef.current = { x: e.clientX, y: e.clientY };
    panStartTranslateRef.current = {
      x: zoomStateRef.current.x,
      y: zoomStateRef.current.y,
    };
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
    const clickOffsetX = e.clientX - (rect.left + rect.width / 2);
    const clickOffsetY = e.clientY - (rect.top + rect.height / 2);
    const clamped = clampTranslation(
      -clickOffsetX * (targetScale - 1),
      -clickOffsetY * (targetScale - 1),
      targetScale
    );
    zoomStateRef.current = { scale: targetScale, x: clamped.x, y: clamped.y };
    syncZoomIndicator(true);
    applyTransformImmediate(targetScale, clamped.x, clamped.y, true);
  };

  const toggleBrowserFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement
        .requestFullscreen()
        .then(() => setIsFullscreen(true))
        .catch(() => {});
    } else {
      document
        .exitFullscreen()
        .then(() => setIsFullscreen(false))
        .catch(() => {});
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className={`fixed inset-0 z-50 flex flex-col justify-between select-none animate-in fade-in duration-150 transition-colors ${
        isDarkTheme ? "bg-black text-white" : "bg-white text-slate-900"
      }`}
    >
      {/* Top Floating Navigation Bar */}
      <header
        className={`absolute top-0 left-0 right-0 z-20 px-3 sm:px-6 py-2.5 sm:py-4 flex items-center justify-between gap-2 transition-colors ${
          isDarkTheme
            ? "bg-gradient-to-b from-black/85 via-black/40 to-transparent"
            : "bg-gradient-to-b from-white/95 via-white/60 to-transparent"
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="max-w-[160px] xs:max-w-[240px] sm:max-w-md truncate">
            <span
              className={`text-[11px] font-bold uppercase tracking-wider block ${
                isDarkTheme ? "text-blue-400" : "text-blue-600"
              }`}
            >
              {product.brand.name}
            </span>
            <span
              className={`text-sm sm:text-base font-semibold truncate block ${
                isDarkTheme ? "text-white/95" : "text-slate-900"
              }`}
            >
              {product.name}
            </span>
          </div>
        </div>

        {/* Reset Zoom, Counter, Theme Toggle, Fullscreen & Immediate Exit */}
        <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
          {isImageMedia && isZoomed && (
            <button
              type="button"
              onClick={() => resetZoom(true)}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold border backdrop-blur-md transition cursor-pointer ${
                isDarkTheme
                  ? "bg-blue-500/20 hover:bg-blue-500/30 text-blue-300 border-blue-400/30"
                  : "bg-blue-50 hover:bg-blue-100 text-blue-700 border-blue-200 shadow-2xs"
              }`}
              title="Reset image zoom to 1x"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          )}

          {totalItems > 0 && (
            <div
              className={`px-2.5 sm:px-3 py-1 rounded-full text-xs font-mono font-medium border backdrop-blur-md transition-colors ${
                isDarkTheme
                  ? "bg-white/10 text-white/90 border-white/15"
                  : "bg-slate-100/90 text-slate-700 border-slate-200/90 shadow-2xs"
              }`}
            >
              {currentMediaIndex + 1} / {totalItems}
            </div>
          )}

          {/* Theme Toggle (White / Dark Background) */}
          <button
            type="button"
            onClick={() => setIsDarkTheme(!isDarkTheme)}
            className={`p-2 rounded-full backdrop-blur-md transition cursor-pointer border ${
              isDarkTheme
                ? "bg-white/10 hover:bg-white/20 text-white/80 hover:text-white border-white/15"
                : "bg-slate-100/90 hover:bg-slate-200/90 text-slate-700 hover:text-slate-900 border-slate-200/90 shadow-2xs"
            }`}
            title={isDarkTheme ? "Switch to White Background" : "Switch to Dark Background"}
          >
            {isDarkTheme ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          {/* Fullscreen Toggle */}
          <button
            type="button"
            onClick={toggleBrowserFullscreen}
            className={`p-2 rounded-full backdrop-blur-md transition hidden sm:flex items-center justify-center cursor-pointer border ${
              isDarkTheme
                ? "bg-white/10 hover:bg-white/20 text-white/80 hover:text-white border-white/15"
                : "bg-slate-100/90 hover:bg-slate-200/90 text-slate-700 hover:text-slate-900 border-slate-200/90 shadow-2xs"
            }`}
            title={isFullscreen ? "Exit Fullscreen" : "Enter Fullscreen"}
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          {/* Exit Presentation */}
          <button
            type="button"
            onClick={handleExit}
            className={`flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-full text-xs font-semibold backdrop-blur-md transition shadow-md cursor-pointer border ${
              isDarkTheme
                ? "bg-white/20 hover:bg-white/30 text-white border-white/20"
                : "bg-slate-900 hover:bg-slate-800 text-white border-slate-900"
            }`}
            title="Exit Presentation"
          >
            <X className="w-4 h-4" />
            <span>Exit</span>
          </button>
        </div>
      </header>

      {/* Main Center Full-Screen Media Display */}
      <main className="relative flex-1 w-full h-full flex items-center justify-center p-2 sm:p-8 overflow-hidden">
        {totalItems === 0 ? (
          <div className={`text-center space-y-2 ${isDarkTheme ? "text-slate-500" : "text-slate-400"}`}>
            <Package className="w-16 h-16 mx-auto stroke-[1.2]" />
            <p className="text-sm font-medium">No media available for this product</p>
          </div>
        ) : currentMedia.type === "image" ? (
          <div
            ref={stageRef}
            onMouseDown={handleImageMouseDown}
            onDoubleClick={handleImageDoubleClick}
            className={`w-full h-full flex items-center justify-center overflow-hidden touch-none ${
              isZoomed ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"
            }`}
            style={{ touchAction: "none" }}
          >
            <img
              ref={imgRef}
              key={currentMedia.id}
              src={getOptimizedImageUrl(currentMedia.url, IMAGE_PROFILES.presentation)}
              alt={currentMedia.altText || product.name}
              draggable={false}
              className={`max-h-[82dvh] sm:max-h-[88dvh] max-w-[94vw] object-contain will-change-transform select-none ${
                isDarkTheme ? "drop-shadow-2xl" : "drop-shadow-md sm:drop-shadow-xl"
              }`}
              style={{
                transformOrigin: "center center",
              }}
            />
          </div>
        ) : (
          <div className="w-full h-full max-w-5xl max-h-[82dvh] sm:max-h-[85dvh] flex items-center justify-center pt-10 pb-8 sm:py-0">
            {currentMedia.youtubeVideoId ? (
              <iframe
                key={currentMedia.id}
                src={`https://www.youtube-nocookie.com/embed/${currentMedia.youtubeVideoId}?autoplay=1&controls=1&rel=0`}
                title={currentMedia.title || "Product Video Demo"}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                className={`w-full h-full min-h-[220px] sm:min-h-[480px] max-h-[78dvh] sm:max-h-[80vh] rounded-2xl shadow-2xl border ${
                  isDarkTheme ? "border-white/10" : "border-slate-200 bg-black"
                }`}
              />
            ) : (
              <video
                key={currentMedia.id}
                src={currentMedia.url}
                controls
                autoPlay
                className="max-h-[78dvh] sm:max-h-[85vh] max-w-[92vw] rounded-2xl shadow-2xl"
              />
            )}
          </div>
        )}

        {/* Floating Prev Button */}
        {hasMultiple && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handlePrev();
            }}
            className={`absolute left-2 sm:left-6 top-1/2 -translate-y-1/2 z-20 p-2.5 sm:p-4 rounded-full backdrop-blur-md transition shadow-lg group cursor-pointer border ${
              isDarkTheme
                ? "bg-black/50 hover:bg-black/80 text-white/80 hover:text-white border-white/10"
                : "bg-white/90 hover:bg-white text-slate-700 hover:text-slate-950 border-slate-200/90 hover:shadow-xl active:scale-95"
            }`}
            title="Previous (Left Arrow)"
          >
            <ChevronLeft className="w-5 h-5 sm:w-8 sm:h-8 group-hover:-translate-x-0.5 transition-transform" />
          </button>
        )}

        {/* Floating Next Button */}
        {hasMultiple && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleNext();
            }}
            className={`absolute right-2 sm:right-6 top-1/2 -translate-y-1/2 z-20 p-2.5 sm:p-4 rounded-full backdrop-blur-md transition shadow-lg group cursor-pointer border ${
              isDarkTheme
                ? "bg-black/50 hover:bg-black/80 text-white/80 hover:text-white border-white/10"
                : "bg-white/90 hover:bg-white text-slate-700 hover:text-slate-950 border-slate-200/90 hover:shadow-xl active:scale-95"
            }`}
            title="Next (Right Arrow)"
          >
            <ChevronRight className="w-5 h-5 sm:w-8 sm:h-8 group-hover:translate-x-0.5 transition-transform" />
          </button>
        )}
      </main>

      {/* Bottom Thumbnail / Indicator Dots */}
      {hasMultiple && (
        <footer
          className={`absolute bottom-0 left-0 right-0 z-20 py-2.5 sm:py-4 px-6 flex items-center justify-center gap-2 transition-colors ${
            isDarkTheme
              ? "bg-gradient-to-t from-black/85 via-black/40 to-transparent"
              : "bg-gradient-to-t from-white/95 via-white/60 to-transparent"
          }`}
        >
          <div className="flex items-center gap-1.5 max-w-full overflow-x-auto py-1 px-2">
            {mediaItems.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  resetZoom(false);
                  setCurrentMediaIndex(idx);
                }}
                className={`h-2 rounded-full transition-all cursor-pointer ${
                  idx === currentMediaIndex
                    ? isDarkTheme
                      ? "w-8 bg-blue-500"
                      : "w-8 bg-blue-600"
                    : isDarkTheme
                    ? "w-2 bg-white/30 hover:bg-white/60"
                    : "w-2 bg-slate-300 hover:bg-slate-400"
                }`}
                title={`Go to item ${idx + 1}`}
              />
            ))}
          </div>
        </footer>
      )}
    </div>
  );
}
