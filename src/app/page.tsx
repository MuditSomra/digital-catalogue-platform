"use client";

import React, { useState, useEffect, useLayoutEffect, useCallback, useRef, Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  SlidersHorizontal,
  Search,
  Scale,
  Package,
  Layers,
  ArrowUpDown,
  Filter,
  RefreshCw,
  Sparkles,
  ChevronLeft,
  ChevronRight,
  X,
} from "lucide-react";
import { ShowroomHeader } from "@/components/showroom/ShowroomHeader";
import { ProductCard } from "@/components/showroom/ProductCard";
import { DynamicFilterSidebar } from "@/components/showroom/DynamicFilterSidebar";
import { MobileTwoPanelFilterModal } from "@/components/showroom/MobileTwoPanelFilterModal";
import { MobileCategoryScrollFilter } from "@/components/showroom/MobileCategoryScrollFilter";
import { ComparisonFloatingBar } from "@/components/showroom/ComparisonFloatingBar";
import type {
  CatalogueProductItem,
  CategoryTreeNode,
  BrandOption,
  DynamicAttributeFilterDef,
  PaginationInfo,
} from "@/types";
import type { AttributeFilterParam } from "@/lib/catalogue-service";
import {
  ensureShowroomPopstateListener,
  readPendingCatalogueRestore,
  clearCataloguePopRestore,
  saveCatalogueScrollSnapshot,
} from "@/lib/showroom-scroll";

function CustomerCatalogueContent() {
  const searchParams = useSearchParams();
  const router = useRouter();

  // Data States
  const [products, setProducts] = useState<CatalogueProductItem[]>([]);
  const [pagination, setPagination] = useState<PaginationInfo | null>(null);
  const [availableFilters, setAvailableFilters] = useState<DynamicAttributeFilterDef[]>([]);
  const [sellingPriceBounds, setSellingPriceBounds] = useState<{ min: number; max: number }>({ min: 0, max: 100000 });
  const [priceCodeBounds, setPriceCodeBounds] = useState<{ min: number; max: number }>({ min: 0, max: 10000 });
  const [categories, setCategories] = useState<CategoryTreeNode[]>([]);
  const [brands, setBrands] = useState<BrandOption[]>([]);

  // Loading States
  const [loading, setLoading] = useState(true);
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);

  // Filter States (initialized from URL searchParams so back-navigation preserves active filters)
  const [search, setSearch] = useState(() => searchParams.get("search") || "");
  const [debouncedSearch, setDebouncedSearch] = useState(() => searchParams.get("search") || "");
  const [selectedCategoryId, setSelectedCategoryId] = useState(searchParams.get("category") || "");
  const [hasUserClearedCategory, setHasUserClearedCategory] = useState(false);
  const [selectedBrandIds, setSelectedBrandIds] = useState<string[]>(() => {
    const brandsParam = searchParams.get("brandIds");
    return brandsParam ? brandsParam.split(",").filter(Boolean) : [];
  });

  const initialHasPriceCode = Boolean(searchParams.get("minPriceCode") || searchParams.get("maxPriceCode"));
  const [minSellingPrice, setMinSellingPrice] = useState<number | undefined>(() => {
    if (initialHasPriceCode) return undefined;
    const p = searchParams.get("minSellingPrice") || searchParams.get("minPrice");
    return p && !isNaN(Number(p)) ? Number(p) : undefined;
  });
  const [maxSellingPrice, setMaxSellingPrice] = useState<number | undefined>(() => {
    if (initialHasPriceCode) return undefined;
    const p = searchParams.get("maxSellingPrice") || searchParams.get("maxPrice");
    return p && !isNaN(Number(p)) ? Number(p) : undefined;
  });
  const [minPriceCode, setMinPriceCode] = useState<number | undefined>(() => {
    const p = searchParams.get("minPriceCode");
    return p && !isNaN(Number(p)) ? Number(p) : undefined;
  });
  const [maxPriceCode, setMaxPriceCode] = useState<number | undefined>(() => {
    const p = searchParams.get("maxPriceCode");
    return p && !isNaN(Number(p)) ? Number(p) : undefined;
  });

  const [inStockOnly, setInStockOnly] = useState<boolean>(() => {
    const param = searchParams.get("inStockOnly");
    if (param === "false") return false;
    if (param === "true") return true;
    return true; // Default: checked / in-stock only for showroom visitors
  });
  const [attributeFilters, setAttributeFilters] = useState<AttributeFilterParam[]>(() => {
    const attrParam = searchParams.get("attributeFilters");
    if (!attrParam) return [];
    try {
      const parsed = JSON.parse(attrParam);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [sortBy, setSortBy] = useState<string>(() => searchParams.get("sortBy") || "featured");
  const [currentPage, setCurrentPage] = useState(() => {
    const pg = parseInt(searchParams.get("page") || "1", 10);
    return !isNaN(pg) && pg >= 1 ? pg : 1;
  });

  // Scroll restoration & tracking refs
  const pendingScrollYRef = useRef<number | null>(null);
  const scrollSnapshotRef = useRef<{
    url: string;
    scrollY: number;
    hasUserClearedCategory: boolean;
    dirty: boolean;
  }>({
    url: "/",
    scrollY: 0,
    hasUserClearedCategory: false,
    dirty: false,
  });

  // Active request tracking to cancel/ignore stale search responses
  const activeRequestRef = React.useRef<number>(0);
  const abortControllerRef = React.useRef<AbortController | null>(null);

  // Comparison State (max 3 products)
  const [comparedProducts, setComparedProducts] = useState<CatalogueProductItem[]>([]);

  // 1. Debounce Search Input (350ms delay) to prevent hammering the server on every keystroke
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
    }, 350);
    return () => clearTimeout(timer);
  }, [search]);

  // Clean up in-flight requests on unmount & install popstate/scroll tracking
  useEffect(() => {
    ensureShowroomPopstateListener();

    const currentUrl = window.location.pathname + window.location.search;
    const pendingRestore = readPendingCatalogueRestore(currentUrl);
    if (pendingRestore) {
      pendingScrollYRef.current = pendingRestore.scrollY;
      if (pendingRestore.hasUserClearedCategory) {
        setHasUserClearedCategory(true);
      }
    }

    const handleScrollTrack = () => {
      if (window.location.pathname !== "/") return;
      scrollSnapshotRef.current = {
        url: window.location.pathname + window.location.search,
        scrollY: window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0,
        hasUserClearedCategory: scrollSnapshotRef.current.hasUserClearedCategory,
        dirty: true,
      };
    };

    const handlePageHide = () => {
      if (scrollSnapshotRef.current.dirty) {
        saveCatalogueScrollSnapshot({
          url: scrollSnapshotRef.current.url,
          scrollY: scrollSnapshotRef.current.scrollY,
          hasUserClearedCategory: scrollSnapshotRef.current.hasUserClearedCategory,
        });
      }
    };

    window.addEventListener("scroll", handleScrollTrack, { passive: true });
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      window.removeEventListener("scroll", handleScrollTrack);
      window.removeEventListener("pagehide", handlePageHide);
      if (scrollSnapshotRef.current.dirty) {
        saveCatalogueScrollSnapshot({
          url: scrollSnapshotRef.current.url,
          scrollY: scrollSnapshotRef.current.scrollY,
          hasUserClearedCategory: scrollSnapshotRef.current.hasUserClearedCategory,
        });
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  // Restore saved catalogue scroll position synchronously before paint once products finish loading
  useLayoutEffect(() => {
    if (!loading && pendingScrollYRef.current !== null) {
      const targetY = pendingScrollYRef.current;
      pendingScrollYRef.current = null;
      clearCataloguePopRestore();
      window.scrollTo(0, targetY);
      scrollSnapshotRef.current = {
        url: window.location.pathname + window.location.search,
        scrollY: targetY,
        hasUserClearedCategory,
        dirty: true,
      };
    }
  }, [loading, hasUserClearedCategory]);

  // 2. Fetch Lightweight Catalogue Categories & Brands on mount
  useEffect(() => {
    async function loadAuxData() {
      try {
        const [catsRes, brandsRes] = await Promise.all([
          fetch("/api/catalogue/categories"),
          fetch("/api/catalogue/brands"),
        ]);
        if (catsRes.ok) {
          const catsJson = await catsRes.json();
          const loadedCategories: CategoryTreeNode[] = catsJson.data || [];
          setCategories(loadedCategories);

          // If no category was explicitly in searchParams, automatically select the first available main category
          const initialCategoryParam = searchParams.get("category");
          const currentUrl = window.location.pathname + window.location.search;
          const pendingCleared = Boolean(readPendingCatalogueRestore(currentUrl)?.hasUserClearedCategory);
          if (!initialCategoryParam && !selectedCategoryId && !hasUserClearedCategory && !pendingCleared && loadedCategories.length > 0) {
            const firstMain = loadedCategories.find((c) => !c.parentId && c.isActive !== false) || loadedCategories[0];
            if (firstMain) {
              setSelectedCategoryId(firstMain.id);
            }
          }
        }
        if (brandsRes.ok) {
          const brandsJson = await brandsRes.json();
          setBrands(brandsJson.data || []);
        }
      } catch (err) {
        console.error("Failed to load auxiliary catalogue data:", err);
      }
    }
    loadAuxData();
  }, [searchParams, selectedCategoryId, hasUserClearedCategory]);

  // 3. Fetch Catalogue Products whenever debounced search or filters change
  const fetchProducts = useCallback(async () => {
    // Range validation guard: If minimum exceeds maximum, avoid request completely
    if (
      minSellingPrice !== undefined &&
      maxSellingPrice !== undefined &&
      minSellingPrice > maxSellingPrice
    ) {
      return;
    }
    if (
      minPriceCode !== undefined &&
      maxPriceCode !== undefined &&
      minPriceCode > maxPriceCode
    ) {
      return;
    }

    // Abort previous in-flight request if still running
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const requestId = ++activeRequestRef.current;
    try {
      setLoading(true);
      const params = new URLSearchParams();
      params.set("page", String(currentPage));
      params.set("limit", "12");
      params.set("sortBy", sortBy);

      if (debouncedSearch.trim()) params.set("search", debouncedSearch.trim());
      if (selectedCategoryId) params.set("categoryId", selectedCategoryId);
      if (selectedBrandIds.length > 0) params.set("brandIds", selectedBrandIds.join(","));
      if (minSellingPrice !== undefined) params.set("minSellingPrice", String(minSellingPrice));
      if (maxSellingPrice !== undefined) params.set("maxSellingPrice", String(maxSellingPrice));
      if (minPriceCode !== undefined) params.set("minPriceCode", String(minPriceCode));
      if (maxPriceCode !== undefined) params.set("maxPriceCode", String(maxPriceCode));
      if (inStockOnly) params.set("inStockOnly", "true");
      if (attributeFilters.length > 0) {
        params.set("attributeFilters", JSON.stringify(attributeFilters));
      }

      const res = await fetch(`/api/catalogue/products?${params.toString()}`, {
        signal: controller.signal,
      });
      const json = await res.json();

      // Discard stale responses if a newer request has been triggered
      if (requestId !== activeRequestRef.current) {
        return;
      }

      if (json.success && json.data) {
        setProducts(json.data.products);
        setPagination(json.data.pagination);
        setAvailableFilters(json.data.availableFilters || []);
        if (json.data.sellingPriceRange) {
          setSellingPriceBounds(json.data.sellingPriceRange);
        }
        if (json.data.priceCodeRange) {
          setPriceCodeBounds(json.data.priceCodeRange);
        }
      }
    } catch (err: any) {
      if (err?.name === "AbortError") {
        // Request was aborted by newer search/filter action; ignore safely
        return;
      }
      if (requestId === activeRequestRef.current) {
        console.error("Failed to fetch catalogue products:", err);
      }
    } finally {
      if (requestId === activeRequestRef.current) {
        setLoading(false);
      }
    }
  }, [
    currentPage,
    sortBy,
    debouncedSearch,
    selectedCategoryId,
    selectedBrandIds,
    minSellingPrice,
    maxSellingPrice,
    minPriceCode,
    maxPriceCode,
    inStockOnly,
    attributeFilters,
  ]);

  useEffect(() => {
    fetchProducts();
  }, [fetchProducts]);

  // Handle browser Back / Forward navigation (popstate)
  useEffect(() => {
    const handlePopState = () => {
      const url = new URL(window.location.href);
      const params = url.searchParams;

      const cat = params.get("category") || "";
      const brandsParam = params.get("brandIds");
      const bIds = brandsParam ? brandsParam.split(",").filter(Boolean) : [];
      const inStock = params.get("inStockOnly") !== "false";
      const s = params.get("search") || "";

      const minCodeParam = params.get("minPriceCode");
      const maxCodeParam = params.get("maxPriceCode");
      const minC = minCodeParam && !isNaN(Number(minCodeParam)) ? Number(minCodeParam) : undefined;
      const maxC = maxCodeParam && !isNaN(Number(maxCodeParam)) ? Number(maxCodeParam) : undefined;
      const hasCode = minC !== undefined || maxC !== undefined;

      const minSParam = params.get("minSellingPrice") || params.get("minPrice");
      const maxSParam = params.get("maxSellingPrice") || params.get("maxPrice");
      const minS = !hasCode && minSParam && !isNaN(Number(minSParam)) ? Number(minSParam) : undefined;
      const maxS = !hasCode && maxSParam && !isNaN(Number(maxSParam)) ? Number(maxSParam) : undefined;

      const pg = params.get("page") ? parseInt(params.get("page")!, 10) : 1;
      const sortParam = params.get("sortBy") || "featured";
      let attrs: AttributeFilterParam[] = [];
      const attrParam = params.get("attributeFilters");
      if (attrParam) {
        try {
          const parsed = JSON.parse(attrParam);
          if (Array.isArray(parsed)) attrs = parsed;
        } catch {
          attrs = [];
        }
      }

      setSelectedCategoryId(cat);
      setSelectedBrandIds(bIds);
      setInStockOnly(inStock);
      setSearch(s);
      setDebouncedSearch(s);
      setMinSellingPrice(minS);
      setMaxSellingPrice(maxS);
      setMinPriceCode(minC);
      setMaxPriceCode(maxC);
      setAttributeFilters(attrs);
      setSortBy(sortParam);
      setCurrentPage(!isNaN(pg) && pg >= 1 ? pg : 1);
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  // Synchronize filter state with browser URL search parameters
  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);

    if (selectedCategoryId) {
      url.searchParams.set("category", selectedCategoryId);
    } else {
      url.searchParams.delete("category");
      url.searchParams.delete("categoryId");
    }

    if (selectedBrandIds.length > 0) {
      url.searchParams.set("brandIds", selectedBrandIds.join(","));
    } else {
      url.searchParams.delete("brandIds");
    }

    if (!inStockOnly) {
      url.searchParams.set("inStockOnly", "false");
    } else {
      url.searchParams.delete("inStockOnly");
    }

    if (debouncedSearch.trim()) {
      url.searchParams.set("search", debouncedSearch.trim());
    } else {
      url.searchParams.delete("search");
    }

    // Mutually exclusive price filter URL params
    if (minSellingPrice !== undefined) {
      url.searchParams.set("minSellingPrice", String(minSellingPrice));
    } else {
      url.searchParams.delete("minSellingPrice");
      url.searchParams.delete("minPrice");
    }
    if (maxSellingPrice !== undefined) {
      url.searchParams.set("maxSellingPrice", String(maxSellingPrice));
    } else {
      url.searchParams.delete("maxSellingPrice");
      url.searchParams.delete("maxPrice");
    }

    if (minPriceCode !== undefined) {
      url.searchParams.set("minPriceCode", String(minPriceCode));
    } else {
      url.searchParams.delete("minPriceCode");
    }
    if (maxPriceCode !== undefined) {
      url.searchParams.set("maxPriceCode", String(maxPriceCode));
    } else {
      url.searchParams.delete("maxPriceCode");
    }

    if (attributeFilters.length > 0) {
      url.searchParams.set("attributeFilters", JSON.stringify(attributeFilters));
    } else {
      url.searchParams.delete("attributeFilters");
    }

    if (sortBy && sortBy !== "featured") {
      url.searchParams.set("sortBy", sortBy);
    } else {
      url.searchParams.delete("sortBy");
    }

    if (currentPage > 1) {
      url.searchParams.set("page", String(currentPage));
    } else {
      url.searchParams.delete("page");
    }

    const newSearch = url.searchParams.toString();
    const newUrl = url.pathname + (newSearch ? `?${newSearch}` : "");
    if (window.location.pathname + window.location.search !== newUrl) {
      window.history.replaceState(null, "", newUrl);
    }

    scrollSnapshotRef.current.url = newUrl;
    scrollSnapshotRef.current.hasUserClearedCategory = hasUserClearedCategory;
  }, [
    selectedCategoryId,
    selectedBrandIds,
    inStockOnly,
    debouncedSearch,
    minSellingPrice,
    maxSellingPrice,
    minPriceCode,
    maxPriceCode,
    attributeFilters,
    sortBy,
    currentPage,
    hasUserClearedCategory,
  ]);

  // Handle Category Change (resets dynamic attribute filters)
  const handleCategoryChange = (catId: string) => {
    setSelectedCategoryId(catId);
    setHasUserClearedCategory(!catId);
    setAttributeFilters([]);
    setCurrentPage(1);
  };

  // Handle Brand Toggle
  const handleBrandToggle = (brandId: string) => {
    setSelectedBrandIds((prev) =>
      prev.includes(brandId) ? prev.filter((id) => id !== brandId) : [...prev, brandId]
    );
    setCurrentPage(1);
  };

  // Handle Mutually Exclusive Price Filters
  const handleSellingPriceChange = (min?: number, max?: number) => {
    setMinSellingPrice(min);
    setMaxSellingPrice(max);
    setMinPriceCode(undefined);
    setMaxPriceCode(undefined);
    setCurrentPage(1);
  };

  const handlePriceCodeChange = (min?: number, max?: number) => {
    setMinPriceCode(min);
    setMaxPriceCode(max);
    setMinSellingPrice(undefined);
    setMaxSellingPrice(undefined);
    setCurrentPage(1);
  };

  // Handle Dynamic Attribute Filter
  const handleAttributeFilterChange = (slug: string, values: string[]) => {
    setAttributeFilters((prev) => {
      const filtered = prev.filter((af) => af.slug !== slug);
      if (values.length > 0) {
        filtered.push({ slug, values });
      }
      return filtered;
    });
    setCurrentPage(1);
  };

  // Handle Atomic Mobile Filters Application
  const handleApplyMobileFilters = (newFilters: {
    categoryId: string;
    brandIds: string[];
    inStockOnly: boolean;
    minSellingPrice?: number;
    maxSellingPrice?: number;
    minPriceCode?: number;
    maxPriceCode?: number;
    attributeFilters: AttributeFilterParam[];
  }) => {
    setSelectedCategoryId(newFilters.categoryId);
    setHasUserClearedCategory(!newFilters.categoryId);
    setSelectedBrandIds(newFilters.brandIds);
    setInStockOnly(newFilters.inStockOnly);
    setMinSellingPrice(newFilters.minSellingPrice);
    setMaxSellingPrice(newFilters.maxSellingPrice);
    setMinPriceCode(newFilters.minPriceCode);
    setMaxPriceCode(newFilters.maxPriceCode);
    setAttributeFilters(newFilters.attributeFilters);
    setCurrentPage(1);
  };

  // Handle Clear All
  const handleClearAll = () => {
    setSearch("");
    setSelectedCategoryId("");
    setHasUserClearedCategory(true);
    setSelectedBrandIds([]);
    setMinSellingPrice(undefined);
    setMaxSellingPrice(undefined);
    setMinPriceCode(undefined);
    setMaxPriceCode(undefined);
    setInStockOnly(true);
    setAttributeFilters([]);
    setCurrentPage(1);
  };

  // Comparison Handlers
  const handleToggleCompare = (product: CatalogueProductItem) => {
    setComparedProducts((prev) => {
      if (prev.some((p) => p.id === product.id)) {
        return prev.filter((p) => p.id !== product.id);
      }
      if (prev.length >= 3) {
        return prev;
      }
      return [...prev, product];
    });
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Header */}
      <ShowroomHeader
        comparedCount={comparedProducts.length}
        searchQuery={search}
        onSearchChange={(val) => {
          setSearch(val);
          setCurrentPage(1);
        }}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Mobile Search Bar (Visible on small screens) */}
        <div className="md:hidden">
          <div className="relative w-full">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="Search appliances, brands, models..."
              className="w-full pl-9 pr-4 py-2.5 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-blue-600 transition shadow-2xs"
            />
          </div>
        </div>

        {/* Mobile Dynamic 2-Row Scrollable Category Filter & Compact Count/Sorting Row */}
        <div className="lg:hidden space-y-3">
          <MobileCategoryScrollFilter
            categories={categories}
            selectedCategoryId={selectedCategoryId}
            onSelectCategory={handleCategoryChange}
            onOpenAllFilters={() => setMobileFilterOpen(true)}
            hasActiveFilters={
              Boolean(selectedBrandIds.length > 0 ||
                minSellingPrice !== undefined ||
                maxSellingPrice !== undefined ||
                minPriceCode !== undefined ||
                maxPriceCode !== undefined ||
                !inStockOnly ||
                attributeFilters.length > 0)
            }
          />

          {/* Mobile Product Count & Sorting Row */}
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-xs font-medium text-slate-600">
              {loading ? (
                "Loading products..."
              ) : pagination ? (
                <>
                  Showing <strong className="font-semibold text-slate-900">{products.length}</strong> of{" "}
                  <strong className="font-semibold text-slate-900">{pagination.totalCount}</strong> products
                </>
              ) : (
                `Showing ${products.length} products`
              )}
            </span>

            {/* Mobile Compact Sort Dropdown */}
            <div className="relative shrink-0">
              <select
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value);
                  setCurrentPage(1);
                }}
                className="pl-2.5 pr-7 py-1.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-blue-600 transition cursor-pointer appearance-none shadow-2xs"
              >
                <option value="featured">Featured First</option>
                <option value="price_asc">Price: Low to High</option>
                <option value="price_desc">Price: High to Low</option>
                <option value="name_asc">Name: A to Z</option>
                <option value="name_desc">Name: Z to A</option>
                <option value="newest">Newest Arrivals</option>
              </select>
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>
        </div>

        {/* Top Control Bar: Total Count, Sorting & Mobile Filter Toggle (Tablet & Desktop) */}
        <div className="hidden lg:flex flex-wrap items-center justify-between gap-3 bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200 shadow-2xs">
          <div className="flex items-center gap-2">
            {/* Tablet Filter Drawer Button */}
            <button
              type="button"
              onClick={() => setMobileFilterOpen(true)}
              className="lg:hidden inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold transition"
            >
              <Filter className="w-3.5 h-3.5" />
              <span>Filters</span>
            </button>

            <span className="text-xs sm:text-sm font-semibold text-slate-700">
              {loading ? (
                "Loading appliances..."
              ) : pagination ? (
                <>
                  Showing <strong>{products.length}</strong> of <strong>{pagination.totalCount}</strong>{" "}
                  appliances
                </>
              ) : (
                "Showroom Catalogue"
              )}
            </span>
          </div>

          {/* Sort Dropdown */}
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-400 font-medium hidden sm:inline">Sort by:</span>
            <div className="relative">
              <select
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value);
                  setCurrentPage(1);
                }}
                className="pl-3 pr-8 py-1.5 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-blue-600 transition cursor-pointer appearance-none"
              >
                <option value="featured">Featured First</option>
                <option value="price_asc">Price: Low to High</option>
                <option value="price_desc">Price: High to Low</option>
                <option value="name_asc">Name: A to Z</option>
                <option value="name_desc">Name: Z to A</option>
                <option value="newest">Newest Arrivals</option>
              </select>
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>
        </div>

        {/* Catalogue Content Layout (Sidebar + Grid) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Desktop Filter Sidebar (3 cols) */}
          <aside className="hidden lg:block lg:col-span-3 sticky top-24 space-y-4">
            <DynamicFilterSidebar
              categories={categories}
              brands={brands}
              availableFilters={availableFilters}
              sellingPriceRange={sellingPriceBounds}
              priceCodeRange={priceCodeBounds}
              selectedCategoryId={selectedCategoryId}
              selectedBrandIds={selectedBrandIds}
              minSellingPrice={minSellingPrice}
              maxSellingPrice={maxSellingPrice}
              minPriceCode={minPriceCode}
              maxPriceCode={maxPriceCode}
              inStockOnly={inStockOnly}
              attributeFilters={attributeFilters}
              onCategoryChange={handleCategoryChange}
              onBrandToggle={handleBrandToggle}
              onSellingPriceChange={handleSellingPriceChange}
              onPriceCodeChange={handlePriceCodeChange}
              onInStockToggle={(val) => {
                setInStockOnly(val);
                setCurrentPage(1);
              }}
              onAttributeFilterChange={handleAttributeFilterChange}
              onClearAll={handleClearAll}
            />
          </aside>

          {/* Product Grid (9 cols) */}
          <div className="lg:col-span-9 space-y-6">
            {loading ? (
              <div className="py-24 text-center space-y-3 bg-white rounded-2xl border border-slate-200 shadow-2xs">
                <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto" />
                <div className="text-xs text-slate-500 font-medium">Loading showroom appliances...</div>
              </div>
            ) : products.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center space-y-4 shadow-2xs">
                <div className="w-12 h-12 rounded-2xl bg-slate-100 flex items-center justify-center text-slate-400 mx-auto">
                  <Package className="w-6 h-6" />
                </div>
                <h3 className="text-base font-bold text-slate-900">No Appliances Found</h3>
                <p className="text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">
                  We couldn&apos;t find any kitchen appliances matching your search or active filter criteria. Try adjusting or clearing your filters.
                </p>
                <button
                  type="button"
                  onClick={handleClearAll}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-blue-600 text-white hover:bg-blue-700 transition shadow-xs"
                >
                  Clear All Filters
                </button>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5">
                  {products.map((product) => (
                    <ProductCard
                      key={product.id}
                      product={product}
                      isCompared={comparedProducts.some((p) => p.id === product.id)}
                      onToggleCompare={handleToggleCompare}
                      canCompare={comparedProducts.length < 3}
                    />
                  ))}
                </div>

                {/* Pagination Controls */}
                {pagination && pagination.totalPages > 1 && (
                  <div className="flex items-center justify-between bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs">
                    <span className="text-xs text-slate-500 font-medium">
                      Page <strong>{pagination.page}</strong> of <strong>{pagination.totalPages}</strong>
                    </span>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                        disabled={!pagination.hasPrevPage}
                        className="p-2 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-30 disabled:hover:bg-white transition"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>

                      {Array.from({ length: pagination.totalPages }, (_, i) => i + 1)
                        .filter((p) => Math.abs(p - pagination.page) <= 2 || p === 1 || p === pagination.totalPages)
                        .map((p, idx, arr) => (
                          <React.Fragment key={p}>
                            {idx > 0 && arr[idx - 1] !== p - 1 && (
                              <span className="text-xs text-slate-400 px-1">...</span>
                            )}
                            <button
                              type="button"
                              onClick={() => setCurrentPage(p)}
                              className={`w-8 h-8 rounded-xl text-xs font-bold transition ${p === pagination.page
                                ? "bg-blue-600 text-white shadow-xs"
                                : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                                }`}
                            >
                              {p}
                            </button>
                          </React.Fragment>
                        ))}

                      <button
                        type="button"
                        onClick={() => setCurrentPage((p) => Math.min(pagination.totalPages, p + 1))}
                        disabled={!pagination.hasNextPage}
                        className="p-2 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-30 disabled:hover:bg-white transition"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </main>

      {/* Mobile Filter: Amazon-Inspired Two-Panel Modal */}
      {mobileFilterOpen && (
        <MobileTwoPanelFilterModal
          isOpen={mobileFilterOpen}
          onClose={() => setMobileFilterOpen(false)}
          categories={categories}
          brands={brands}
          availableFilters={availableFilters}
          sellingPriceBounds={sellingPriceBounds}
          priceCodeBounds={priceCodeBounds}
          appliedCategoryId={selectedCategoryId}
          appliedBrandIds={selectedBrandIds}
          appliedInStockOnly={inStockOnly}
          appliedMinSellingPrice={minSellingPrice}
          appliedMaxSellingPrice={maxSellingPrice}
          appliedMinPriceCode={minPriceCode}
          appliedMaxPriceCode={maxPriceCode}
          appliedAttributeFilters={attributeFilters}
          catalogSearch={debouncedSearch}
          initialProductCount={pagination?.totalCount ?? products.length}
          onApplyFilters={handleApplyMobileFilters}
        />
      )}

      {/* Floating Comparison Bar */}
      <ComparisonFloatingBar
        comparedProducts={comparedProducts}
        onRemoveProduct={(id) => setComparedProducts((prev) => prev.filter((p) => p.id !== id))}
        onClearAll={() => setComparedProducts([])}
      />
    </div>
  );
}

export default function Home() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 flex items-center justify-center text-xs text-slate-400">
          Loading showroom...
        </div>
      }
    >
      <CustomerCatalogueContent />
    </Suspense>
  );
}
