"use client";

import React, { useState, useEffect, useLayoutEffect, useCallback, use, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Tag,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Scale,
  Sparkles,
  ShoppingBag,
  Play,
  Film,
  Package,
  Layers,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  Box,
  FileText,
  Info,
  Images,
  Tv,
  MoreVertical,
  PackagePlus,
  CheckSquare,
} from "lucide-react";
import { ShowroomHeader } from "@/components/showroom/ShowroomHeader";
import { ProductCard } from "@/components/showroom/ProductCard";
import { PresentationModeModal } from "@/components/showroom/PresentationModeModal";
import { MarkAsSoldModal } from "@/components/showroom/MarkAsSoldModal";
import { ProductOverview } from "@/components/showroom/ProductOverview";
import { PinModal } from "@/components/ui/PinModal";
import { StockOperationModal } from "@/components/admin/inventory/StockOperationModal";
import { getOptimizedImageUrl, IMAGE_PROFILES } from "@/lib/cloudinary-url";
import {
  BOUNDARY_MAX_RESISTANCE_PX,
  TAP_MAX_MOVEMENT_PX,
  computeElasticOffsets,
  decideSwipeTargetIndex,
  detectAxisIntent,
  prefersReducedMotion,
  type AxisIntent,
} from "@/lib/gallery-gestures";
import { ensureShowroomPopstateListener, resetWindowScrollTop } from "@/lib/showroom-scroll";
import { InventoryMovementType, type CatalogueProductItem } from "@/types";

export default function ProductDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const resolvedParams = use(params);
  const router = useRouter();
  const productId = resolvedParams.id;

  const [product, setProduct] = useState<CatalogueProductItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Media State
  const [selectedImageIndex, setSelectedImageIndex] = useState(0);
  const [activeMediaTab, setActiveMediaTab] = useState<"image" | "video">("image");
  const [selectedVideoIndex, setSelectedVideoIndex] = useState(0);
  const galleryStageRef = useRef<HTMLDivElement | null>(null);
  const galleryTrackRef = useRef<HTMLDivElement | null>(null);
  const galleryThumbStripRef = useRef<HTMLDivElement | null>(null);
  const galleryThumbRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const selectedImageIndexRef = useRef(0);
  const galleryOffsetXRef = useRef(0);
  const galleryRafRef = useRef<number | null>(null);
  const gallerySpringRafRef = useRef<number | null>(null);
  const galleryPendingTargetRef = useRef<number | null>(null);
  const suppressGalleryClickRef = useRef(false);
  const isGalleryMouseDraggingRef = useRef(false);

  // Accordion Sections State (Product Specifications EXPANDED by default, remaining COLLAPSED)
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    specs: true,
    box: false,
    warranty: false,
    additional: false,
    gallery: false,
  });

  // Navigation, Menu & Action Modals State
  const [isPresentationOpen, setIsPresentationOpen] = useState(false);
  const [isMarkSoldOpen, setIsMarkSoldOpen] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isAddInventoryPinOpen, setIsAddInventoryPinOpen] = useState(false);
  const [isStockModalOpen, setIsStockModalOpen] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [showStickyBar, setShowStickyBar] = useState(false);

  const staticActionsRef = useRef<HTMLDivElement>(null);
  const overviewRef = useRef<HTMLDivElement>(null);
  const shouldResetScrollRef = useRef(true);

  useEffect(() => {
    ensureShowroomPopstateListener();
  }, []);

  // Ensure product detail views always start at scroll position 0 on entry or product switch
  useLayoutEffect(() => {
    shouldResetScrollRef.current = true;
    resetWindowScrollTop();
  }, [productId]);

  // Confirm scroll remains at 0 once initial product payload renders (without touching reloads/modals)
  useLayoutEffect(() => {
    if (!loading && shouldResetScrollRef.current) {
      shouldResetScrollRef.current = false;
      if (window.scrollY > 0 || document.documentElement.scrollTop > 0) {
        resetWindowScrollTop();
      }
    }
  }, [loading, productId]);

  const loadProduct = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await fetch(`/api/catalogue/products/${productId}`);
      const json = await res.json();
      if (json.success && json.data) {
        setProduct(json.data);
        setSelectedImageIndex(0);
        setActiveMediaTab("image");
      } else {
        setError(json.error?.message || "Product not found.");
      }
    } catch {
      setError("Failed to load product details.");
    } finally {
      setLoading(false);
    }
  }, [productId]);

  useEffect(() => {
    loadProduct();
  }, [loadProduct]);

  // Scroll listener for sticky bottom action bar
  useEffect(() => {
    const handleScroll = () => {
      if (staticActionsRef.current) {
        const rect = staticActionsRef.current.getBoundingClientRect();
        // Show sticky bar when original static buttons scroll past the top (under header)
        setShowStickyBar(rect.bottom <= 65);
      } else if (overviewRef.current) {
        const rect = overviewRef.current.getBoundingClientRect();
        setShowStickyBar(rect.top <= 120);
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener("resize", handleScroll, { passive: true });
    handleScroll();

    return () => {
      window.removeEventListener("scroll", handleScroll);
      window.removeEventListener("resize", handleScroll);
    };
  }, []);

  const toggleSection = (sectionKey: string) => {
    setOpenSections((prev) => ({
      ...prev,
      [sectionKey]: !prev[sectionKey],
    }));
  };

  const handleCopyPriceCode = () => {
    if (product?.privatePriceCode) {
      navigator.clipboard.writeText(product.privatePriceCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    }
  };

  const handleStockUpdate = (newQuantity: number, stockStatus: string) => {
    if (product) {
      setProduct({
        ...product,
        inventory: {
          ...product.inventory,
          quantity: newQuantity,
          stockStatus: stockStatus as any,
        },
      });
    }
  };

  // Image Navigation & Continuous Touch/Mouse Carousel Engine
  const images = product?.images || [];
  const videos = product?.videos || [];
  const totalImages = images.length;
  const GALLERY_SLIDE_GAP_PX = 16;

  useEffect(() => {
    selectedImageIndexRef.current = selectedImageIndex;
    galleryOffsetXRef.current = 0;
    galleryPendingTargetRef.current = null;
    if (galleryTrackRef.current) {
      galleryTrackRef.current.style.transform = "translate3d(0px, 0px, 0px)";
    }
    // Keep horizontal thumbnail strip synced without scrolling window vertically
    const strip = galleryThumbStripRef.current;
    const btn = galleryThumbRefs.current[selectedImageIndex];
    if (strip && btn && activeMediaTab === "image") {
      const targetLeft = btn.offsetLeft - strip.clientWidth / 2 + btn.offsetWidth / 2;
      strip.scrollTo({
        left: Math.max(0, targetLeft),
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    }
  }, [selectedImageIndex, activeMediaTab]);

  const applyGalleryTrackX = useCallback((x: number) => {
    galleryOffsetXRef.current = x;
    if (galleryTrackRef.current) {
      galleryTrackRef.current.style.transform = `translate3d(${x}px, 0px, 0px)`;
    }
  }, []);

  const cancelGalleryAnimations = useCallback(() => {
    if (gallerySpringRafRef.current !== null) {
      cancelAnimationFrame(gallerySpringRafRef.current);
      gallerySpringRafRef.current = null;
    }
    if (galleryRafRef.current !== null) {
      cancelAnimationFrame(galleryRafRef.current);
      galleryRafRef.current = null;
    }
  }, []);

  const scheduleGalleryTrackX = useCallback((x: number) => {
    galleryOffsetXRef.current = x;
    if (galleryRafRef.current !== null) {
      cancelAnimationFrame(galleryRafRef.current);
    }
    galleryRafRef.current = requestAnimationFrame(() => {
      galleryRafRef.current = null;
      if (galleryTrackRef.current) {
        galleryTrackRef.current.style.transform = `translate3d(${galleryOffsetXRef.current}px, 0px, 0px)`;
      }
    });
  }, []);

  const animateGalleryTrackTo = useCallback(
    (targetX: number, onComplete?: () => void, pendingIdx: number | null = null) => {
      cancelGalleryAnimations();
      galleryPendingTargetRef.current = pendingIdx;

      if (prefersReducedMotion()) {
        applyGalleryTrackX(targetX);
        galleryPendingTargetRef.current = null;
        onComplete?.();
        return;
      }

      const startX = galleryOffsetXRef.current;
      const dx = targetX - startX;
      if (Math.abs(dx) < 0.5) {
        applyGalleryTrackX(targetX);
        galleryPendingTargetRef.current = null;
        onComplete?.();
        return;
      }

      const startTime = performance.now();
      const duration = 220;
      const tick = (now: number) => {
        const t = Math.min(1, (now - startTime) / duration);
        const eased = 1 - Math.pow(1 - t, 4);
        applyGalleryTrackX(startX + dx * eased);
        if (t < 1) {
          gallerySpringRafRef.current = requestAnimationFrame(tick);
        } else {
          gallerySpringRafRef.current = null;
          galleryPendingTargetRef.current = null;
          onComplete?.();
        }
      };
      gallerySpringRafRef.current = requestAnimationFrame(tick);
    },
    [applyGalleryTrackX, cancelGalleryAnimations]
  );

  const settleGalleryDrag = useCallback(
    (rawDragX: number, velocityX: number) => {
      const slideWidth = galleryStageRef.current?.clientWidth || 320;
      const currIdx = selectedImageIndexRef.current;
      const targetIdx = decideSwipeTargetIndex({
        currentIndex: currIdx,
        totalItems: totalImages,
        dragX: rawDragX,
        velocityX,
        slideWidth,
      });

      if (targetIdx !== currIdx) {
        const targetTrackX = (currIdx - targetIdx) * (slideWidth + GALLERY_SLIDE_GAP_PX);
        animateGalleryTrackTo(
          targetTrackX,
          () => {
            selectedImageIndexRef.current = targetIdx;
            setSelectedImageIndex(targetIdx);
            setActiveMediaTab("image");
          },
          targetIdx
        );
      } else {
        animateGalleryTrackTo(0, undefined, null);
      }
    },
    [totalImages, animateGalleryTrackTo]
  );

  // Continuous non-passive touch handler for main image carousel (preserves native vertical page scroll)
  useEffect(() => {
    const stage = galleryStageRef.current;
    if (!stage || activeMediaTab !== "image" || totalImages === 0) return;

    let startX = 0;
    let startY = 0;
    let baseOffsetX = 0;
    let axisIntent: AxisIntent = "none";
    let maxMove = 0;
    let isTracking = false;
    let lastRawDragX = 0;
    let samples: Array<{ x: number; t: number }> = [];

    const computeVelocity = () => {
      if (samples.length < 2) return 0;
      const latest = samples[samples.length - 1];
      const cutoff = latest.t - 90;
      let base = samples[0];
      for (let i = samples.length - 1; i >= 0; i--) {
        if (samples[i].t <= cutoff) {
          base = samples[i];
          break;
        }
      }
      const dt = latest.t - base.t;
      return dt > 4 ? (latest.x - base.x) / dt : 0;
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        isTracking = false;
        return;
      }

      const stageW = stage.clientWidth || 320;
      const pending = galleryPendingTargetRef.current;
      cancelGalleryAnimations();
      if (pending !== null && pending !== selectedImageIndexRef.current) {
        const deltaIndex = pending - selectedImageIndexRef.current;
        const shiftedX = galleryOffsetXRef.current + deltaIndex * (stageW + GALLERY_SLIDE_GAP_PX);
        selectedImageIndexRef.current = pending;
        setSelectedImageIndex(pending);
        applyGalleryTrackX(shiftedX);
      }

      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      baseOffsetX = galleryOffsetXRef.current;
      axisIntent = "none";
      maxMove = 0;
      lastRawDragX = baseOffsetX;
      isTracking = true;
      suppressGalleryClickRef.current = false;
      samples = [{ x: baseOffsetX, t: performance.now() }];
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!isTracking || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;
      maxMove = Math.max(maxMove, Math.hypot(dx, dy));

      if (axisIntent === "none") {
        axisIntent = detectAxisIntent(dx, dy);
        if (axisIntent === "vertical") {
          // Immediately yield to natural vertical page scrolling
          isTracking = false;
          if (galleryOffsetXRef.current !== 0) {
            animateGalleryTrackTo(0, undefined, null);
          }
          return;
        }
      }

      if (axisIntent === "horizontal") {
        if (e.cancelable) e.preventDefault();
        const rawDragX = baseOffsetX + dx;
        lastRawDragX = rawDragX;
        const elastic = computeElasticOffsets({
          dx: rawDragX,
          dy: 0,
          currentIndex: selectedImageIndexRef.current,
          totalItems: totalImages,
          maxBoundaryResistance: BOUNDARY_MAX_RESISTANCE_PX,
          maxVerticalElastic: 0,
        });
        samples.push({ x: rawDragX, t: performance.now() });
        if (samples.length > 8) samples.shift();
        scheduleGalleryTrackX(elastic.x);
      }
    };

    const onTouchEnd = () => {
      if (!isTracking && axisIntent !== "horizontal") {
        if (maxMove > TAP_MAX_MOVEMENT_PX) {
          suppressGalleryClickRef.current = true;
          window.setTimeout(() => {
            suppressGalleryClickRef.current = false;
          }, 350);
        }
        return;
      }

      if (axisIntent === "horizontal" || maxMove > TAP_MAX_MOVEMENT_PX) {
        suppressGalleryClickRef.current = true;
        window.setTimeout(() => {
          suppressGalleryClickRef.current = false;
        }, 350);
        settleGalleryDrag(lastRawDragX, computeVelocity());
      } else if (galleryOffsetXRef.current !== 0) {
        animateGalleryTrackTo(0, undefined, null);
      }

      isTracking = false;
    };

    stage.addEventListener("touchstart", onTouchStart, { passive: true });
    stage.addEventListener("touchmove", onTouchMove, { passive: false });
    stage.addEventListener("touchend", onTouchEnd, { passive: true });
    stage.addEventListener("touchcancel", onTouchEnd, { passive: true });

    return () => {
      stage.removeEventListener("touchstart", onTouchStart);
      stage.removeEventListener("touchmove", onTouchMove);
      stage.removeEventListener("touchend", onTouchEnd);
      stage.removeEventListener("touchcancel", onTouchEnd);
      cancelGalleryAnimations();
    };
  }, [
    activeMediaTab,
    totalImages,
    applyGalleryTrackX,
    scheduleGalleryTrackX,
    animateGalleryTrackTo,
    cancelGalleryAnimations,
    settleGalleryDrag,
  ]);

  const handleGalleryMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || activeMediaTab !== "image" || totalImages === 0) return;

    const startX = e.clientX;
    const baseOffsetX = galleryOffsetXRef.current;
    let maxDrag = 0;
    let lastRawX = baseOffsetX;
    const samples: Array<{ x: number; t: number }> = [{ x: baseOffsetX, t: performance.now() }];

    cancelGalleryAnimations();
    isGalleryMouseDraggingRef.current = false;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const dx = moveEvent.clientX - startX;
      maxDrag = Math.max(maxDrag, Math.abs(dx));
      if (!isGalleryMouseDraggingRef.current && maxDrag <= TAP_MAX_MOVEMENT_PX) {
        return;
      }
      isGalleryMouseDraggingRef.current = true;
      const rawX = baseOffsetX + dx;
      lastRawX = rawX;
      const elastic = computeElasticOffsets({
        dx: rawX,
        dy: 0,
        currentIndex: selectedImageIndexRef.current,
        totalItems: totalImages,
        maxBoundaryResistance: BOUNDARY_MAX_RESISTANCE_PX,
        maxVerticalElastic: 0,
      });
      samples.push({ x: rawX, t: performance.now() });
      if (samples.length > 8) samples.shift();
      scheduleGalleryTrackX(elastic.x);
    };

    const handleMouseUp = () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);

      if (isGalleryMouseDraggingRef.current || maxDrag > TAP_MAX_MOVEMENT_PX) {
        suppressGalleryClickRef.current = true;
        window.setTimeout(() => {
          suppressGalleryClickRef.current = false;
        }, 100);

        let velocityX = 0;
        if (samples.length >= 2) {
          const latest = samples[samples.length - 1];
          const cutoff = latest.t - 90;
          let base = samples[0];
          for (let i = samples.length - 1; i >= 0; i--) {
            if (samples[i].t <= cutoff) {
              base = samples[i];
              break;
            }
          }
          const dt = latest.t - base.t;
          if (dt > 4) velocityX = (latest.x - base.x) / dt;
        }
        settleGalleryDrag(lastRawX, velocityX);
      }
      isGalleryMouseDraggingRef.current = false;
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  };

  const handleGalleryClick = () => {
    if (activeMediaTab !== "image" || suppressGalleryClickRef.current) return;
    setIsPresentationOpen(true);
  };

  const handleGalleryKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (activeMediaTab !== "image") return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setIsPresentationOpen(true);
    } else if (e.key === "ArrowLeft" && totalImages > 1) {
      e.preventDefault();
      setSelectedImageIndex((prev) => (prev > 0 ? prev - 1 : totalImages - 1));
    } else if (e.key === "ArrowRight" && totalImages > 1) {
      e.preventDefault();
      setSelectedImageIndex((prev) => (prev < totalImages - 1 ? prev + 1 : 0));
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <ShowroomHeader />
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center space-y-3">
            <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto" />
            <div className="text-xs text-slate-500 font-medium">Loading appliance details...</div>
          </div>
        </div>
      </div>
    );
  }

  if (error || !product) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <ShowroomHeader />
        <div className="flex-1 max-w-md mx-auto px-4 py-20 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-100 flex items-center justify-center text-rose-600 mx-auto">
            <XCircle className="w-6 h-6" />
          </div>
          <h2 className="text-lg font-bold text-slate-900">Product Unavailable</h2>
          <p className="text-xs text-slate-500">{error || "This product does not exist or has been removed."}</p>
          <Link
            href="/"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 transition"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Return to Catalogue</span>
          </Link>
        </div>
      </div>
    );
  }

  const activeImage = images[selectedImageIndex] || product.primaryImage;
  const activeVideo = videos[selectedVideoIndex];
  const isOutOfStock = product.inventory.stockStatus === "OUT_OF_STOCK";
  const isLowStock = product.inventory.stockStatus === "LOW_STOCK";
  const similarProducts = product.similarProducts || [];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <ShowroomHeader />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-5 pb-28 sm:pb-32 space-y-5">
        {/* Product Details Navigation Row */}
        <div className="flex items-center justify-between gap-3 bg-white px-3.5 sm:px-4 py-2.5 sm:py-3 rounded-2xl border border-slate-200 shadow-2xs">
          {/* Left: Back Arrow + Title */}
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => router.back()}
              className="p-1.5 sm:p-2 -ml-1 rounded-xl text-slate-700 hover:text-slate-900 hover:bg-slate-100 transition shrink-0 cursor-pointer"
              aria-label="Go back"
              title="Back"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight truncate">
                Product Details
              </h1>
              {product.category.breadcrumbs && product.category.breadcrumbs.length > 0 && (
                <nav className="hidden sm:flex items-center gap-1 text-[11px] text-slate-400 truncate">
                  <Link href="/" className="hover:text-slate-700 transition">
                    Showroom
                  </Link>
                  {product.category.breadcrumbs.map((bc) => (
                    <React.Fragment key={bc.id}>
                      <ChevronRight className="w-3 h-3 text-slate-300 shrink-0" />
                      <Link href={`/?category=${bc.id}`} className="hover:text-slate-700 transition">
                        {bc.name}
                      </Link>
                    </React.Fragment>
                  ))}
                </nav>
              )}
            </div>
          </div>

          {/* Right: Present Button & Three-Dot Menu */}
          <div className="flex items-center gap-2 shrink-0 relative">
            {/* Present Button */}
            <button
              type="button"
              onClick={() => setIsPresentationOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 transition shadow-2xs cursor-pointer"
              title="Open Showroom Presentation"
            >
              <Tv className="w-4 h-4 text-blue-600 shrink-0" />
              <span>Present</span>
            </button>

            {/* Three-Dot Menu Trigger */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setIsMenuOpen((prev) => !prev)}
                className="p-2 rounded-xl text-slate-700 hover:text-slate-900 hover:bg-slate-100 border border-slate-200 transition shadow-2xs cursor-pointer"
                aria-label="More options"
                title="More options"
              >
                <MoreVertical className="w-4 h-4" />
              </button>

              {/* Three-Dot Menu Dropdown */}
              {isMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setIsMenuOpen(false)}
                  />
                  <div className="absolute right-0 top-full mt-2 w-48 bg-white rounded-2xl shadow-xl border border-slate-200 py-1.5 z-50 animate-in fade-in zoom-in-95 duration-100">
                    {/* 1. Add Inventory */}
                    <button
                      type="button"
                      onClick={() => {
                        setIsMenuOpen(false);
                        setIsAddInventoryPinOpen(true);
                      }}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition text-left cursor-pointer"
                    >
                      <PackagePlus className="w-4 h-4 text-slate-500 shrink-0" />
                      <span>Add Inventory</span>
                    </button>

                    {/* 2. Compare */}
                    <Link
                      href={`/compare?ids=${product.id}`}
                      onClick={() => setIsMenuOpen(false)}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition text-left cursor-pointer"
                    >
                      <Scale className="w-4 h-4 text-slate-500 shrink-0" />
                      <span>Compare</span>
                    </Link>

                    <div className="my-1 border-t border-slate-100" />

                    {/* 3. Mark as Sold */}
                    <button
                      type="button"
                      onClick={() => {
                        setIsMenuOpen(false);
                        setIsMarkSoldOpen(true);
                      }}
                      disabled={isOutOfStock}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-40 transition text-left cursor-pointer"
                    >
                      <CheckSquare className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>Mark as Sold</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Hero Product Card (Consistent Fixed-Aspect Image & Primary Info) */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-8 shadow-2xs grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left: Fixed-Dimension Media Box with Touch Swipe & Thumbnails (7 cols) */}
          <div className="lg:col-span-7 space-y-4">
            {/* Main Image/Video Container with Fixed 4:3 Aspect Ratio */}
            <div
              ref={galleryStageRef}
              role={activeMediaTab === "image" && activeImage ? "button" : undefined}
              tabIndex={activeMediaTab === "image" && activeImage ? 0 : undefined}
              aria-label={
                activeMediaTab === "image" && activeImage
                  ? `Open ${product.name} image ${selectedImageIndex + 1} in presentation mode`
                  : undefined
              }
              className={`relative w-full aspect-[4/3] bg-slate-50/90 rounded-2xl border border-slate-200/80 overflow-hidden select-none shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                activeMediaTab === "image" && activeImage ? "cursor-zoom-in" : ""
              }`}
              style={{
                aspectRatio: "4 / 3",
                width: "100%",
                touchAction: activeMediaTab === "image" ? "pan-y" : "auto",
              }}
              onMouseDown={handleGalleryMouseDown}
              onClick={handleGalleryClick}
              onKeyDown={handleGalleryKeyDown}
            >
              {activeMediaTab === "image" ? (
                activeImage ? (
                  <div
                    ref={galleryTrackRef}
                    className="relative w-full h-full will-change-transform"
                    style={{ transform: "translate3d(0px, 0px, 0px)" }}
                  >
                    {[-1, 0, 1].map((offset) => {
                      const idx = selectedImageIndex + offset;
                      if (idx < 0 || idx >= totalImages) return null;
                      const slideImg = images[idx];
                      return (
                        <div
                          key={slideImg.id || idx}
                          className="absolute inset-0 flex items-center justify-center p-4 sm:p-6"
                          style={{
                            transform:
                              offset === 0
                                ? "none"
                                : `translate3d(calc(${offset * 100}% + ${offset * GALLERY_SLIDE_GAP_PX}px), 0, 0)`,
                          }}
                        >
                          <img
                            src={getOptimizedImageUrl(slideImg.url, IMAGE_PROFILES.detail)}
                            alt={slideImg.altText || product.name}
                            draggable={false}
                            decoding="async"
                            className="w-full h-full object-contain drop-shadow-sm select-none pointer-events-none"
                          />
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-300 gap-2 p-4 sm:p-6">
                    <Package className="w-16 h-16 stroke-[1.2] text-slate-300" />
                    <span className="text-xs font-medium text-slate-400">No Image Available</span>
                  </div>
                )
              ) : activeVideo ? (
                <div className="absolute inset-0 p-2 sm:p-4 flex items-center justify-center">
                  {activeVideo.youtubeVideoId ? (
                    <iframe
                      src={`https://www.youtube-nocookie.com/embed/${activeVideo.youtubeVideoId}?autoplay=1&controls=1&rel=0`}
                      title={activeVideo.title || "Product Video"}
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                      className="w-full h-full rounded-xl border-0 shadow-sm"
                    />
                  ) : (
                    <video src={activeVideo.url} controls autoPlay className="w-full h-full rounded-xl object-contain shadow-sm" />
                  )}
                </div>
              ) : null}

              {/* Image Counter Badge */}
              {activeMediaTab === "image" && totalImages > 1 && (
                <div className="absolute bottom-3 left-3 px-2.5 py-1 rounded-full bg-slate-900/70 text-white text-[11px] font-medium backdrop-blur-xs pointer-events-none">
                  {selectedImageIndex + 1} / {totalImages}
                </div>
              )}
            </div>

            {/* Media Thumbnails Strip (Consistent Sizing) */}
            {(images.length > 1 || videos.length > 0) && (
              <div
                ref={galleryThumbStripRef}
                className="flex items-center gap-2.5 overflow-x-auto py-1"
              >
                {/* Images */}
                {images.map((img, idx) => (
                  <button
                    key={img.id}
                    ref={(el) => {
                      galleryThumbRefs.current[idx] = el;
                    }}
                    type="button"
                    onClick={() => {
                      setSelectedImageIndex(idx);
                      setActiveMediaTab("image");
                    }}
                    className={`w-16 h-16 sm:w-18 sm:h-18 aspect-square rounded-xl bg-slate-50 p-1.5 border shrink-0 transition overflow-hidden cursor-pointer ${activeMediaTab === "image" && selectedImageIndex === idx
                      ? "border-blue-600 ring-2 ring-blue-100"
                      : "border-slate-200 hover:border-slate-300 opacity-75 hover:opacity-100"
                      }`}
                  >
                    <img
                      src={getOptimizedImageUrl(img.url, IMAGE_PROFILES.thumbnail)}
                      alt={img.altText || `${product.name} thumbnail ${idx + 1}`}
                      loading="lazy"
                      draggable={false}
                      className="w-full h-full object-contain"
                    />
                  </button>
                ))}

                {/* Videos */}
                {videos.map((vid, idx) => (
                  <button
                    key={vid.id}
                    type="button"
                    onClick={() => {
                      setSelectedVideoIndex(idx);
                      setActiveMediaTab("video");
                    }}
                    className={`w-16 h-16 sm:w-18 sm:h-18 aspect-square rounded-xl bg-slate-900 p-1 border shrink-0 transition overflow-hidden relative flex items-center justify-center cursor-pointer ${activeMediaTab === "video" && selectedVideoIndex === idx
                      ? "border-rose-600 ring-2 ring-rose-100"
                      : "border-slate-700 opacity-75 hover:opacity-100"
                      }`}
                  >
                    {vid.thumbnailUrl ? (
                      <img src={vid.thumbnailUrl} alt="video" className="w-full h-full object-cover rounded" />
                    ) : (
                      <Film className="w-5 h-5 text-slate-400" />
                    )}
                    <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                      <Play className="w-4 h-4 text-white fill-white" />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Right: Core Product Overview & Live Actions (5 cols) */}
          <div className="lg:col-span-5 space-y-5 flex flex-col justify-between">
            <div className="space-y-4">
              {/* Brand & Stock Status Header */}
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center px-3 py-1 rounded-lg text-xs font-bold bg-slate-100 text-slate-800 border border-slate-200">
                  {product.brand.name}
                </span>

                {isOutOfStock ? (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200">
                    <XCircle className="w-3.5 h-3.5" /> Out of Stock
                  </span>
                ) : isLowStock ? (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-700 border border-amber-200">
                    <AlertTriangle className="w-3.5 h-3.5" /> Low Stock ({product.inventory.quantity} units)
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    <CheckCircle2 className="w-3.5 h-3.5" /> In Stock ({product.inventory.quantity} units)
                  </span>
                )}
              </div>

              {/* Title & Identifiers */}
              <div className="space-y-1.5">
                <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight leading-snug">
                  {product.name}
                </h1>
                <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-500 font-mono">
                  {product.modelNumber && (
                    <span className="bg-slate-100 px-2 py-0.5 rounded text-slate-700">
                      Model: {product.modelNumber}
                    </span>
                  )}
                  <span className="bg-slate-50 px-2 py-0.5 rounded border border-slate-200/60">
                    SKU: {product.sku}
                  </span>
                </div>
              </div>

              {/* Pricing & Price-Code Card (Balanced 2-Column Layout) */}
              <div className="p-3.5 sm:p-5 rounded-2xl bg-slate-50 border border-slate-200/90 shadow-2xs">
                <div className="grid grid-cols-2 divide-x divide-slate-200/90 items-stretch gap-3 sm:gap-4">
                  {/* Left Column: Price Section */}
                  <div className="pr-1 sm:pr-2 flex flex-col justify-between min-w-0">
                    <div>
                      <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block mb-1">
                        Price
                      </span>
                      <div className="text-xl sm:text-2xl lg:text-3xl font-black text-slate-900 tracking-tight leading-tight">
                        ₹{(product.sellingPrice ?? product.mrp).toLocaleString("en-IN")}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-2">
                      {product.sellingPrice && product.sellingPrice < product.mrp && (
                        <span className="text-xs font-medium text-slate-400 line-through">
                          MRP ₹{product.mrp.toLocaleString("en-IN")}
                        </span>
                      )}
                      {product.discountPercent !== null && product.discountPercent > 0 && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200/80">
                          {product.discountPercent}% OFF
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Right Column: Code Section with Tap-to-Copy */}
                  <div className="pl-3 sm:pl-4 flex flex-col justify-between min-w-0">
                    <div>
                      <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block mb-1">
                        Code
                      </span>
                      {product.privatePriceCode ? (
                        <button
                          type="button"
                          onClick={handleCopyPriceCode}
                          className="w-full flex items-center justify-between gap-1.5 p-2 sm:p-2.5 rounded-xl bg-white border border-slate-200 hover:border-blue-400 hover:bg-blue-50/40 active:bg-blue-50 transition shadow-2xs cursor-pointer group text-left min-h-[42px]"
                          title="Tap to copy price code"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-mono text-xs sm:text-sm font-bold text-slate-900 tracking-wide truncate">
                              {product.privatePriceCode}
                            </div>
                            <div className="text-[10px] text-slate-400 group-hover:text-blue-600 transition truncate">
                              {copiedCode ? "Copied!" : "Tap to copy"}
                            </div>
                          </div>
                          <div className="shrink-0 p-1 rounded-lg bg-slate-50 group-hover:bg-blue-100/60 transition">
                            {copiedCode ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-600 transition" />
                            )}
                          </div>
                        </button>
                      ) : (
                        <div className="text-xs text-slate-400 font-mono py-2">
                          No code available
                        </div>
                      )}
                    </div>

                    {product.warranty && (
                      <div className="pt-2 flex items-center gap-1.5 text-[11px] font-medium text-slate-600 truncate">
                        <ShieldCheck className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        <span className="truncate">{product.warranty}</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Primary Action Buttons (Immediately below Price Card) */}
              <div ref={staticActionsRef} className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setIsPresentationOpen(true)}
                  className="flex-1 min-h-[46px] px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-blue-50 hover:bg-blue-100 active:bg-blue-200 text-blue-700 border border-blue-200/80 transition-colors shadow-2xs flex items-center justify-center gap-2 cursor-pointer"
                  title="Open Showroom Presentation"
                >
                  <Tv className="w-4 h-4 text-blue-600 shrink-0" />
                  <span>Presentation</span>
                </button>

                <button
                  type="button"
                  onClick={() => setIsMarkSoldOpen(true)}
                  disabled={isOutOfStock}
                  className="flex-1 min-h-[46px] px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 disabled:opacity-40 text-white transition-colors shadow-2xs flex items-center justify-center gap-2 cursor-pointer"
                  title="Record an in-person customer sale with PIN authorization"
                >
                  <CheckSquare className="w-4 h-4 shrink-0 text-white" />
                  <span>Mark as Sold</span>
                </button>
              </div>

              {/* Product Overview Section */}
              <div ref={overviewRef} id="product-overview-section" className="space-y-4 pt-2">
                {product.description && (
                  <ProductOverview description={product.description} />
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Product Information Expandable Dropdown Accordions */}
        <div className="space-y-3 pt-2">
          {/* 1. Product Specifications (EXPANDED by default) */}
          {product.attributeValues.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs transition">
              <button
                type="button"
                onClick={() => toggleSection("specs")}
                className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition cursor-pointer"
              >
                <div className="flex items-center gap-2.5">
                  <Layers className="w-4 h-4 text-blue-600" />
                  <span className="text-sm font-bold text-slate-900">Product Specifications</span>
                  <span className="text-xs font-medium text-slate-400">
                    ({product.attributeValues.length})
                  </span>
                </div>
                {openSections.specs ? (
                  <ChevronUp className="w-4 h-4 text-slate-400" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                )}
              </button>

              {openSections.specs && (
                <div className="px-6 pb-6 pt-2 border-t border-slate-100">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                    {product.attributeValues.map((spec) => (
                      <div
                        key={spec.id}
                        className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 space-y-1"
                      >
                        <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                          {spec.attributeName}
                        </div>
                        <div className="text-sm font-bold text-slate-900">
                          {spec.value} {spec.unit ? <span className="text-xs text-slate-500 font-normal">({spec.unit})</span> : ""}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 2. What's in the Box (COLLAPSED by default) */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs transition">
            <button
              type="button"
              onClick={() => toggleSection("box")}
              className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <Box className="w-4 h-4 text-blue-600" />
                <span className="text-sm font-bold text-slate-900">What&apos;s in the Box</span>
              </div>
              {openSections.box ? (
                <ChevronUp className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {openSections.box && (
              <div className="px-6 pb-6 pt-2 border-t border-slate-100 text-xs sm:text-sm text-slate-700 space-y-3">
                <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <li className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/60">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Main Appliance Unit ({product.name})</span>
                  </li>
                  <li className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/60">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>User &amp; Operation Manual</span>
                  </li>
                  <li className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/60">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Manufacturer Warranty Registration Card</span>
                  </li>
                  <li className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/60">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Standard Installation Hardware &amp; Accessories</span>
                  </li>
                </ul>
              </div>
            )}
          </div>

          {/* 3. Warranty Details (COLLAPSED by default) */}
          {product.warranty && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs transition">
              <button
                type="button"
                onClick={() => toggleSection("warranty")}
                className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition cursor-pointer"
              >
                <div className="flex items-center gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-blue-600" />
                  <span className="text-sm font-bold text-slate-900">Warranty Details</span>
                  <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                    {product.warranty}
                  </span>
                </div>
                {openSections.warranty ? (
                  <ChevronUp className="w-4 h-4 text-slate-400" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                )}
              </button>

              {openSections.warranty && (
                <div className="px-6 pb-6 pt-2 border-t border-slate-100 text-xs sm:text-sm text-slate-700 space-y-2 leading-relaxed">
                  <p>
                    This product comes with official <strong>{product.warranty}</strong> manufacturer warranty from <strong>{product.brand.name}</strong>.
                  </p>
                  <p className="text-slate-500">
                    Warranty covers manufacturing defects and functional issues. Please retain the purchase invoice and warranty documentation provided inside the package for authorized brand service support.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* 4. Additional Details (COLLAPSED by default) */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs transition">
            <button
              type="button"
              onClick={() => toggleSection("additional")}
              className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <Info className="w-4 h-4 text-blue-600" />
                <span className="text-sm font-bold text-slate-900">Additional Details</span>
              </div>
              {openSections.additional ? (
                <ChevronUp className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {openSections.additional && (
              <div className="px-6 pb-6 pt-2 border-t border-slate-100">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs sm:text-sm">
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/60">
                    <span className="text-[11px] text-slate-400 font-medium block">Brand</span>
                    <span className="font-bold text-slate-900">{product.brand.name}</span>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/60">
                    <span className="text-[11px] text-slate-400 font-medium block">Category</span>
                    <span className="font-bold text-slate-900">{product.category.name}</span>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/60 font-mono">
                    <span className="text-[11px] text-slate-400 font-medium block font-sans">Stock Keeping Unit (SKU)</span>
                    <span className="font-bold text-slate-900">{product.sku}</span>
                  </div>
                  {product.modelNumber && (
                    <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/60 font-mono">
                      <span className="text-[11px] text-slate-400 font-medium block font-sans">Model Number</span>
                      <span className="font-bold text-slate-900">{product.modelNumber}</span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 5. Product Image Gallery (COLLAPSED by default - only shown if multiple media items exist) */}
          {(images.length > 1 || videos.length > 0) && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs transition">
              <button
                type="button"
                onClick={() => toggleSection("gallery")}
                className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition cursor-pointer"
              >
                <div className="flex items-center gap-2.5">
                  <Images className="w-4 h-4 text-blue-600" />
                  <span className="text-sm font-bold text-slate-900">Product Image &amp; Media Gallery</span>
                  <span className="text-xs font-medium text-slate-400">
                    ({images.length + videos.length} items)
                  </span>
                </div>
                {openSections.gallery ? (
                  <ChevronUp className="w-4 h-4 text-slate-400" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                )}
              </button>

              {openSections.gallery && (
                <div className="px-6 pb-6 pt-2 border-t border-slate-100">
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5">
                    {images.map((img, idx) => (
                      <div
                        key={img.id}
                        onClick={() => {
                          setSelectedImageIndex(idx);
                          setActiveMediaTab("image");
                          window.scrollTo({ top: 0, behavior: "smooth" });
                        }}
                        className="aspect-square bg-slate-50 rounded-xl border border-slate-200 p-2 overflow-hidden flex items-center justify-center hover:border-blue-500 cursor-pointer transition group"
                        title="Click to view as main image"
                      >
                        <img
                          src={getOptimizedImageUrl(img.url, IMAGE_PROFILES.detail)}
                          alt={img.altText || `Gallery image ${idx + 1}`}
                          className="w-full h-full object-contain group-hover:scale-105 transition-transform"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Similar Products Section */}
        {similarProducts.length > 0 && (
          <div className="pt-8 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-slate-900 tracking-tight">
                  Similar Appliances
                </h2>
                <p className="text-xs text-slate-500">
                  Handpicked matching models from {product.category.name}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {similarProducts.map((similar) => (
                <ProductCard
                  key={similar.id}
                  product={similar}
                  canCompare={true}
                />
              ))}
            </div>
          </div>
        )}
      </main>

      {/* Scroll-Triggered Sticky Action Bar */}
      <div
        className={`fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200/90 shadow-lg px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] transition-all duration-300 ease-in-out ${showStickyBar
          ? "translate-y-0 opacity-100 pointer-events-auto"
          : "translate-y-full opacity-0 pointer-events-none"
          }`}
      >
        <div className="max-w-md mx-auto flex items-center gap-3">
          <button
            type="button"
            onClick={() => setIsPresentationOpen(true)}
            className="flex-1 min-h-[46px] px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-blue-50 hover:bg-blue-100 active:bg-blue-200 text-blue-700 border border-blue-200/80 transition-colors shadow-2xs flex items-center justify-center gap-2 cursor-pointer"
            title="Open Showroom Presentation"
          >
            <Tv className="w-4 h-4 text-blue-600 shrink-0" />
            <span>Presentation</span>
          </button>

          <button
            type="button"
            onClick={() => setIsMarkSoldOpen(true)}
            disabled={isOutOfStock}
            className="flex-1 min-h-[46px] px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 disabled:opacity-40 text-white transition-colors shadow-2xs flex items-center justify-center gap-2 cursor-pointer"
            title="Record an in-person customer sale with PIN authorization"
          >
            <CheckSquare className="w-4 h-4 shrink-0 text-white" />
            <span>Mark as Sold</span>
          </button>
        </div>
      </div>

      {/* Presentation Mode Modal */}
      <PresentationModeModal
        isOpen={isPresentationOpen}
        onClose={() => setIsPresentationOpen(false)}
        product={product}
        initialMediaIndex={
          activeMediaTab === "video"
            ? images.length + selectedVideoIndex
            : selectedImageIndex
        }
        onMediaIndexChange={(idx) => {
          if (idx < images.length) {
            setSelectedImageIndex(idx);
            setActiveMediaTab("image");
          } else if (videos.length > 0) {
            const vidIdx = Math.min(videos.length - 1, idx - images.length);
            if (vidIdx >= 0) {
              setSelectedVideoIndex(vidIdx);
              setActiveMediaTab("video");
            }
          }
        }}
      />

      {/* Mark as Sold Modal */}
      <MarkAsSoldModal
        isOpen={isMarkSoldOpen}
        onClose={() => setIsMarkSoldOpen(false)}
        product={product}
        onSuccess={handleStockUpdate}
      />

      {/* Owner PIN Verification for Add Inventory */}
      <PinModal
        isOpen={isAddInventoryPinOpen}
        onClose={() => setIsAddInventoryPinOpen(false)}
        onSuccess={() => {
          setIsAddInventoryPinOpen(false);
          setIsStockModalOpen(true);
        }}
        title="Add Inventory Authorization"
        description="Enter owner PIN to access inventory management for this product."
        action="add_inventory"
      />

      {/* Stock Operation Modal for Add Inventory */}
      <StockOperationModal
        isOpen={isStockModalOpen}
        onClose={() => setIsStockModalOpen(false)}
        product={product as any}
        currentStock={product?.inventory.quantity ?? 0}
        initialType={InventoryMovementType.PURCHASE}
        onSuccess={() => {
          setIsStockModalOpen(false);
          loadProduct();
        }}
      />
    </div>
  );
}
