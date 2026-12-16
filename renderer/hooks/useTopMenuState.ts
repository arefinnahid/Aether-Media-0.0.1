import React, { useCallback, useEffect, useRef, useState } from "react";
import type { TopMenuId } from "../utils/responsive-controls";

export interface TopMenuClosestTarget {
  closest?: (selector: string) => unknown;
}

export function isTopMenuTargetInside(target: TopMenuClosestTarget | null): boolean {
  return Boolean(
    target?.closest?.(".topmenu-bar") ||
    target?.closest?.(".topmenu-dropdown") ||
    target?.closest?.(".topmenu-submenu"),
  );
}

export function isOverflowMenuTargetInside(
  menuEl: { contains: (node: any) => boolean } | null,
  target: (TopMenuClosestTarget & any) | null,
): boolean {
  if (menuEl?.contains(target)) return true;
  if (target?.closest?.(".overflow-toggle-btn")) return true;
  return false;
}

export interface UseTopMenuStateParams {
  setActiveSubmenu: React.Dispatch<React.SetStateAction<string | null>>;
  containerRef: React.RefObject<HTMLDivElement | null>;
}

export function useTopMenuState({ setActiveSubmenu, containerRef }: UseTopMenuStateParams) {
  const [isTopMenuExpanded, setIsTopMenuExpanded] = useState(true);
  const topMenuAutoCollapsedRef = useRef(false);
  const [activeMenu, setActiveMenu] = useState<string | null>(null);
  const [expandedOverflowTopSection, setExpandedOverflowTopSection] = useState<TopMenuId | null>(null);
  const [isOverflowMenuOpen, setIsOverflowMenuOpen] = useState(false);
  const overflowMenuRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1024
  );
  const topMenuCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const topSubmenuCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTopMenuTimers = useCallback(() => {
    if (topMenuCloseTimerRef.current) {
      clearTimeout(topMenuCloseTimerRef.current);
      topMenuCloseTimerRef.current = null;
    }
    if (topSubmenuCloseTimerRef.current) {
      clearTimeout(topSubmenuCloseTimerRef.current);
      topSubmenuCloseTimerRef.current = null;
    }
  }, []);

  const openTopMenu = useCallback((menuId: string) => {
    clearTopMenuTimers();
    setActiveMenu(menuId);
    setActiveSubmenu(null);
  }, [clearTopMenuTimers, setActiveSubmenu]);

  const closeTopMenuNow = useCallback(() => {
    clearTopMenuTimers();
    setActiveMenu(null);
    setActiveSubmenu(null);
    setExpandedOverflowTopSection(null);
  }, [clearTopMenuTimers, setActiveSubmenu]);

  const scheduleTopMenuClose = useCallback((delayMs = 320) => {
    if (topMenuCloseTimerRef.current) clearTimeout(topMenuCloseTimerRef.current);
    topMenuCloseTimerRef.current = setTimeout(() => {
      topMenuCloseTimerRef.current = null;
      setActiveMenu(null);
      setActiveSubmenu(null);
      setExpandedOverflowTopSection(null);
    }, delayMs);
  }, [setActiveSubmenu]);

  const openTopSubmenu = useCallback((submenuId: string) => {
    clearTopMenuTimers();
    setActiveSubmenu(submenuId);
  }, [clearTopMenuTimers, setActiveSubmenu]);

  const scheduleTopSubmenuClose = useCallback((delayMs = 320) => {
    if (topSubmenuCloseTimerRef.current) clearTimeout(topSubmenuCloseTimerRef.current);
    topSubmenuCloseTimerRef.current = setTimeout(() => {
      topSubmenuCloseTimerRef.current = null;
      setActiveSubmenu(null);
    }, delayMs);
  }, [setActiveSubmenu]);

  useEffect(() => () => clearTopMenuTimers(), [clearTopMenuTimers]);

  useEffect(() => {
    if (!activeMenu) return;
    const closeOnOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (isTopMenuTargetInside(target)) {
        return;
      }
      closeTopMenuNow();
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [activeMenu, closeTopMenuNow]);

  useEffect(() => {
    if (!isOverflowMenuOpen) return;
    const closeOverflow = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (isOverflowMenuTargetInside(overflowMenuRef.current, target)) return;
      setIsOverflowMenuOpen(false);
    };
    const closeOverflowOnEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOverflowMenuOpen(false);
    };
    document.addEventListener("mousedown", closeOverflow);
    document.addEventListener("keydown", closeOverflowOnEsc);
    return () => {
      document.removeEventListener("mousedown", closeOverflow);
      document.removeEventListener("keydown", closeOverflowOnEsc);
    };
  }, [isOverflowMenuOpen]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const rectWidth = el.getBoundingClientRect().width;
      if (rectWidth > 0) setContainerWidth(rectWidth);
    };
    updateWidth();
    const ro = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver((entries) => {
          const w = entries[0]?.contentRect?.width;
          if (w && w > 0) setContainerWidth(w);
        })
      : null;
    if (ro) ro.observe(el);
    window.addEventListener("resize", updateWidth);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", updateWidth);
    };
  }, [containerRef]);

  return {
    isTopMenuExpanded,
    setIsTopMenuExpanded,
    topMenuAutoCollapsedRef,
    activeMenu,
    setActiveMenu,
    expandedOverflowTopSection,
    setExpandedOverflowTopSection,
    isOverflowMenuOpen,
    setIsOverflowMenuOpen,
    overflowMenuRef,
    containerWidth,
    clearTopMenuTimers,
    openTopMenu,
    closeTopMenuNow,
    scheduleTopMenuClose,
    openTopSubmenu,
    scheduleTopSubmenuClose,
  };
}
