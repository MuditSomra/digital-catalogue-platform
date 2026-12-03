"use client";

const CATALOGUE_SCROLL_KEY = "somra_catalogue_scroll_v1";
const CATALOGUE_POP_RESTORE_KEY = "somra_catalogue_pop_restore_v1";

export interface CatalogueScrollSnapshot {
  url: string;
  scrollY: number;
  hasUserClearedCategory?: boolean;
}

let popListenerInstalled = false;

/**
 * Installs a singleton popstate listener on window so back/forward navigations
 * landing on `/` can restore the saved catalogue scroll position after data loads.
 */
export function ensureShowroomPopstateListener(): void {
  if (typeof window === "undefined" || popListenerInstalled) return;
  popListenerInstalled = true;

  window.addEventListener("popstate", () => {
    try {
      if (window.location.pathname === "/") {
        window.sessionStorage.setItem(CATALOGUE_POP_RESTORE_KEY, "1");
      } else {
        window.sessionStorage.removeItem(CATALOGUE_POP_RESTORE_KEY);
      }
    } catch {
      // Ignore storage access errors
    }
  });
}

export function saveCatalogueScrollSnapshot(snapshot: CatalogueScrollSnapshot): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(CATALOGUE_SCROLL_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore storage access errors
  }
}

export function saveCurrentCatalogueScrollIfOnHome(): void {
  if (typeof window === "undefined") return;
  if (window.location.pathname !== "/") return;
  try {
    const existingRaw = window.sessionStorage.getItem(CATALOGUE_SCROLL_KEY);
    let existingCleared = false;
    if (existingRaw) {
      try {
        const parsed = JSON.parse(existingRaw) as Partial<CatalogueScrollSnapshot>;
        if (parsed.url === window.location.pathname + window.location.search) {
          existingCleared = Boolean(parsed.hasUserClearedCategory);
        }
      } catch {
        // ignore
      }
    }
    saveCatalogueScrollSnapshot({
      url: window.location.pathname + window.location.search,
      scrollY: window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0,
      hasUserClearedCategory: existingCleared,
    });
    window.sessionStorage.removeItem(CATALOGUE_POP_RESTORE_KEY);
  } catch {
    // Ignore storage access errors
  }
}

export function readPendingCatalogueRestore(currentUrl: string): CatalogueScrollSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const isPopRestore = window.sessionStorage.getItem(CATALOGUE_POP_RESTORE_KEY) === "1";
    if (!isPopRestore) return null;

    const raw = window.sessionStorage.getItem(CATALOGUE_SCROLL_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as CatalogueScrollSnapshot;
    if (parsed && typeof parsed.scrollY === "number" && parsed.url === currentUrl) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function clearCataloguePopRestore(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(CATALOGUE_POP_RESTORE_KEY);
  } catch {
    // Ignore storage access errors
  }
}

export function resetWindowScrollTop(): void {
  if (typeof window === "undefined") return;
  window.scrollTo(0, 0);
  if (document.documentElement) {
    document.documentElement.scrollTop = 0;
  }
  if (document.body) {
    document.body.scrollTop = 0;
  }
}
