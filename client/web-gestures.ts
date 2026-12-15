import { Platform } from "react-native";

interface DomRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface WheelEventLike {
  ctrlKey?: boolean;
  metaKey?: boolean;
  deltaX: number;
  deltaY: number;
  preventDefault(): void;
}

interface GestureEventLike {
  scale?: number;
  preventDefault(): void;
}

interface TouchPointLike {
  clientX: number;
  clientY: number;
}

interface TouchEventLike {
  touches: ArrayLike<TouchPointLike>;
  preventDefault(): void;
}

interface PointerEventLike {
  button?: number;
  pointerId?: number;
  pointerType?: string;
  clientX: number;
  clientY: number;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  target?: DomElementLike | null;
  preventDefault(): void;
}

interface KeyboardEventLike {
  key: string;
  code?: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  target?: {
    tagName?: string;
    isContentEditable?: boolean;
  } | null;
  preventDefault(): void;
}

interface DomElementLike {
  tagName?: string;
  parentElement?: DomElementLike | null;
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  title?: string;
  style?: {
    overflow?: string;
    overflowX?: string;
    overflowY?: string;
    overscrollBehavior?: string;
    userSelect?: string;
    cursor?: string;
    whiteSpace?: string;
    width?: string;
    boxShadow?: string;
    touchAction?: string;
  };
  addEventListener?(type: string, listener: (evt: unknown) => void, options?: { passive?: boolean }): void;
  removeEventListener?(type: string, listener: (evt: unknown) => void): void;
  getBoundingClientRect?(): DomRectLike;
}

interface WindowLike {
  scrollX?: number;
  scrollY?: number;
  addEventListener(type: string, listener: (evt: unknown) => void): void;
  removeEventListener(type: string, listener: (evt: unknown) => void): void;
  matchMedia?(query: string): { matches: boolean };
  navigator?: {
    platform?: string;
    userAgent?: string;
    maxTouchPoints?: number;
  };
}

declare const window: WindowLike | undefined;

export interface PlatformInfo {
  isMac: boolean;
  isTouchDevice: boolean;
  isFinePointer: boolean;
  modSymbol: string;
}

export function getPlatformInfo(): PlatformInfo {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return {
      isMac: false,
      isTouchDevice: true,
      isFinePointer: false,
      modSymbol: "",
    };
  }
  const nav = window.navigator;
  const plat = (nav?.platform ?? "").toLowerCase();
  const ua = (nav?.userAgent ?? "").toLowerCase();
  const isIOS = /iphone|ipad|ipod/.test(ua) || (plat === "macintel" && (nav?.maxTouchPoints ?? 0) > 1);
  const isAndroid = /android/.test(ua);
  const isMac = !isIOS && (plat.includes("mac") || ua.includes("mac os"));
  const finePointer = window.matchMedia ? window.matchMedia("(hover: hover) and (pointer: fine)").matches : !(isIOS || isAndroid);
  const isTouchDevice = isIOS || isAndroid || !finePointer;
  return {
    isMac,
    isTouchDevice,
    isFinePointer: finePointer,
    modSymbol: isTouchDevice ? "" : isMac ? "⌘" : "Ctrl+",
  };
}

export function formatShortcutLabel(label: string, macCombo?: string, pcCombo?: string): string {
  const info = getPlatformInfo();
  if (info.isTouchDevice) return label;
  const combo = info.isMac ? macCombo : pcCombo;
  return combo ? `${label} (${combo})` : label;
}

export function markWebHitbox(node: unknown, role: "hitbox" | "inline"): void {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return;
  const el = node as DomElementLike;
  el.setAttribute?.("data-pdf-role", role);
  if (role === "hitbox" && el.style) {
    el.style.cursor = "grab";
    el.style.userSelect = "none";
    el.style.touchAction = "none";
  }
}

export function setWebTitle(node: unknown, title: string): void {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return;
  const el = node as DomElementLike;
  el.setAttribute?.("title", title);
}

export function setWebCursor(node: unknown, cursor: string): void {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return;
  const el = node as DomElementLike;
  if (el.style) el.style.cursor = cursor;
}

export function markWebToolbar(node: unknown): void {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return;
  const el = node as DomElementLike;
  el.setAttribute?.("data-pdf-toolbar", "1");
}

export function shouldTooltipAlignLeft(node: unknown): boolean {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return false;
  const el = node as DomElementLike;
  if (typeof el.getBoundingClientRect !== "function") return false;
  const btnRect = el.getBoundingClientRect();
  let cur: DomElementLike | null | undefined = el.parentElement;
  while (cur) {
    if (cur.getAttribute?.("data-pdf-toolbar") === "1" && typeof cur.getBoundingClientRect === "function") {
      const tbRect = cur.getBoundingClientRect();
      return btnRect.left - tbRect.left < 160;
    }
    cur = cur.parentElement;
  }
  return btnRect.left < 160;
}

export function styleWebTooltip(node: unknown): void {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return;
  const el = node as DomElementLike;
  if (el.style) {
    el.style.whiteSpace = "nowrap";
    el.style.width = "max-content";
    el.style.boxShadow = "0 4px 12px rgba(0, 0, 0, 0.28)";
  }
}

export function attachWebHover(node: unknown, onChange: (hovered: boolean) => void): () => void {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return () => {};
  // Avoid sticky hover tooltips on touchscreens
  if (!getPlatformInfo().isFinePointer) return () => {};
  const el = node as DomElementLike;
  if (typeof el.addEventListener !== "function" || typeof el.removeEventListener !== "function") {
    return () => {};
  }
  const onEnter = () => onChange(true);
  const onLeave = () => onChange(false);
  el.addEventListener("mouseenter", onEnter);
  el.addEventListener("mouseleave", onLeave);
  return () => {
    el.removeEventListener?.("mouseenter", onEnter);
    el.removeEventListener?.("mouseleave", onLeave);
  };
}

/**
 * Enable native 2D browser scrolling (smooth trackpad/touch swiping in both X and Y)
 * and attach pinch-to-zoom for:
 * - macOS / Windows / Linux precision touchpads (wheel with ctrlKey/metaKey)
 * - Safari macOS/iOS trackpad gesture events (gesturestart/gesturechange)
 * - Mobile & tablet touchscreens (two-finger touchstart/touchmove pinch)
 */
export function attachTrackpadGestures(
  hostNode: unknown,
  onZoomFactor: (factor: number) => void,
): () => void {
  if (Platform.OS !== "web" || !hostNode || typeof hostNode !== "object") {
    return () => {};
  }
  const el = hostNode as DomElementLike;
  if (typeof el.addEventListener !== "function" || typeof el.removeEventListener !== "function") {
    return () => {};
  }

  if (el.style) {
    el.style.overflow = "auto";
    el.style.overscrollBehavior = "contain";
  }

  const onWheel = (raw: unknown) => {
    const evt = raw as WheelEventLike;
    if (evt.ctrlKey || evt.metaKey) {
      evt.preventDefault();
      const clampedDelta = Math.max(-80, Math.min(80, evt.deltaY));
      const factor = Math.exp(-clampedDelta * 0.0085);
      if (Number.isFinite(factor) && factor > 0.5 && factor < 2.0) {
        onZoomFactor(factor);
      }
    }
  };

  let lastGestureScale = 1;
  const onGestureStart = (raw: unknown) => {
    const evt = raw as GestureEventLike;
    evt.preventDefault();
    lastGestureScale = 1;
  };
  const onGestureChange = (raw: unknown) => {
    const evt = raw as GestureEventLike;
    evt.preventDefault();
    const s = evt.scale ?? 1;
    if (s > 0 && lastGestureScale > 0) {
      const factor = s / lastGestureScale;
      lastGestureScale = s;
      if (Number.isFinite(factor) && Math.abs(factor - 1) > 0.002) {
        onZoomFactor(factor);
      }
    }
  };

  // Two-finger touchscreen pinch-to-zoom (iOS, Android, iPad, Windows touch)
  let lastPinchDist = 0;
  const touchDist = (touches: ArrayLike<TouchPointLike>): number => {
    const dx = touches[1].clientX - touches[0].clientX;
    const dy = touches[1].clientY - touches[0].clientY;
    return Math.hypot(dx, dy);
  };
  const onTouchStart = (raw: unknown) => {
    const evt = raw as TouchEventLike;
    if (evt.touches && evt.touches.length === 2) {
      lastPinchDist = touchDist(evt.touches);
    } else {
      lastPinchDist = 0;
    }
  };
  const onTouchMove = (raw: unknown) => {
    const evt = raw as TouchEventLike;
    if (evt.touches && evt.touches.length === 2 && lastPinchDist > 10) {
      evt.preventDefault();
      const d = touchDist(evt.touches);
      const factor = d / lastPinchDist;
      if (Number.isFinite(factor) && factor > 0.7 && factor < 1.4 && Math.abs(factor - 1) > 0.008) {
        lastPinchDist = d;
        onZoomFactor(factor);
      }
    }
  };
  const onTouchEnd = (raw: unknown) => {
    const evt = raw as TouchEventLike;
    if (!evt.touches || evt.touches.length < 2) {
      lastPinchDist = 0;
    }
  };

  el.addEventListener("wheel", onWheel, { passive: false });
  el.addEventListener("gesturestart", onGestureStart, { passive: false });
  el.addEventListener("gesturechange", onGestureChange, { passive: false });
  el.addEventListener("touchstart", onTouchStart, { passive: true });
  el.addEventListener("touchmove", onTouchMove, { passive: false });
  el.addEventListener("touchend", onTouchEnd, { passive: true });
  el.addEventListener("touchcancel", onTouchEnd, { passive: true });

  return () => {
    el.removeEventListener?.("wheel", onWheel);
    el.removeEventListener?.("gesturestart", onGestureStart);
    el.removeEventListener?.("gesturechange", onGestureChange);
    el.removeEventListener?.("touchstart", onTouchStart);
    el.removeEventListener?.("touchmove", onTouchMove);
    el.removeEventListener?.("touchend", onTouchEnd);
    el.removeEventListener?.("touchcancel", onTouchEnd);
  };
}

export function setWebScrollLocked(hostNode: unknown, locked: boolean): void {
  if (Platform.OS !== "web" || !hostNode || typeof hostNode !== "object") return;
  const el = hostNode as DomElementLike;
  if (el.style) {
    el.style.overflow = locked ? "hidden" : "auto";
  }
}

export interface WebMarqueeHandlers {
  getCanvasNode: () => unknown;
  isBlocked?: () => boolean;
  onStart: (x: number, y: number, shiftKey: boolean) => void;
  onMove: (x: number, y: number) => void;
  onEnd: (x: number, y: number, shiftKey: boolean) => void;
  onTouchTap?: (x: number, y: number) => void;
}

function isInsideInteractiveHitbox(target: DomElementLike | null | undefined, stopAt: DomElementLike): boolean {
  let cur: DomElementLike | null | undefined = target;
  while (cur && cur !== stopAt) {
    const tag = cur.tagName?.toUpperCase() ?? "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON") return true;
    const role = cur.getAttribute?.("data-pdf-role") ?? "";
    const testId = cur.getAttribute?.("data-testid") ?? "";
    if (role === "hitbox" || role === "inline" || testId === "pdf-hitbox" || testId === "pdf-inline-input") {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

/**
 * Attach rock-solid native DOM mouse/pen marquee selection on Web/Electron.
 * For touch pointers (`pointerType === "touch"`), never hijack 1-finger scrolling —
 * instead let the viewport scroll natively and fire `onTouchTap` only for clean stationary taps!
 */
export function attachWebMarquee(viewportNode: unknown, handlers: WebMarqueeHandlers): () => void {
  if (Platform.OS !== "web" || typeof window === "undefined" || !viewportNode || typeof viewportNode !== "object") {
    return () => {};
  }
  const vp = viewportNode as DomElementLike;
  if (typeof vp.addEventListener !== "function" || typeof vp.removeEventListener !== "function") {
    return () => {};
  }

  let active = false;
  let shiftHeld = false;
  let touchStart: { clientX: number; clientY: number; pointerId?: number; moved: boolean } | null = null;

  const toCanvasXY = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const cNode = handlers.getCanvasNode() as DomElementLike | null;
    if (!cNode || typeof cNode.getBoundingClientRect !== "function") return null;
    const r = cNode.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  };

  const onPointerDown = (raw: unknown) => {
    const evt = raw as PointerEventLike;
    if (evt.button !== undefined && evt.button !== 0) return;
    if (handlers.isBlocked?.()) return;
    if (isInsideInteractiveHitbox(evt.target, vp)) return;

    // On touchscreens, let 1-finger drags scroll the PDF natively instead of drawing marquee rectangles
    if (evt.pointerType === "touch") {
      touchStart = { clientX: evt.clientX, clientY: evt.clientY, pointerId: evt.pointerId, moved: false };
      return;
    }

    const pt = toCanvasXY(evt.clientX, evt.clientY);
    if (!pt) return;
    active = true;
    shiftHeld = Boolean(evt.shiftKey || evt.metaKey || evt.ctrlKey);
    handlers.onStart(pt.x, pt.y, shiftHeld);
  };

  const onPointerMove = (raw: unknown) => {
    const evt = raw as PointerEventLike;
    if (touchStart && evt.pointerId === touchStart.pointerId) {
      if (Math.hypot(evt.clientX - touchStart.clientX, evt.clientY - touchStart.clientY) > 10) {
        touchStart.moved = true;
      }
      return;
    }
    if (!active) return;
    if (handlers.isBlocked?.()) {
      active = false;
      return;
    }
    const pt = toCanvasXY(evt.clientX, evt.clientY);
    if (!pt) return;
    evt.preventDefault();
    handlers.onMove(pt.x, pt.y);
  };

  const onPointerUp = (raw: unknown) => {
    const evt = raw as PointerEventLike;
    if (touchStart && evt.pointerId === touchStart.pointerId) {
      const wasTap = !touchStart.moved;
      touchStart = null;
      if (wasTap) {
        const pt = toCanvasXY(evt.clientX, evt.clientY);
        if (pt) {
          if (handlers.onTouchTap) handlers.onTouchTap(pt.x, pt.y);
          else handlers.onEnd(pt.x, pt.y, false);
        }
      }
      return;
    }
    if (!active) return;
    active = false;
    const pt = toCanvasXY(evt.clientX, evt.clientY);
    if (!pt) return;
    handlers.onEnd(pt.x, pt.y, shiftHeld);
  };

  vp.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerUp);

  return () => {
    vp.removeEventListener?.("pointerdown", onPointerDown);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerUp);
  };
}

export interface KeyboardShortcutHandlers {
  hasSelection: () => boolean;
  isInlineEditing: () => boolean;
  isCommentMode?: () => boolean;
  canUndo: () => boolean;
  canRedo: () => boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onToggleComment?: () => void;
  onNudge: (dxPt: number, dyPt: number) => void;
  onDelete: () => void;
  onEscape: () => void;
}

/**
 * Listen for macOS, Windows, and Linux keyboard shortcuts:
 * - Cmd/Ctrl+Z (Undo), Shift+Cmd/Ctrl+Z or Cmd/Ctrl+Y (Redo)
 * - Cmd/Ctrl+S (Save), Shift+Cmd/Ctrl+S (Save As)
 * - Cmd/Ctrl+= / + / - / 0 (Zoom in / out / reset, incl. Numpad)
 * - Arrow keys (2 pt nudge, Shift+Arrow = 10 pt), Delete/Backspace, Escape
 */
export function attachKeyboardShortcuts(handlers: KeyboardShortcutHandlers): () => void {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return () => {};
  }

  const onKeyDown = (raw: unknown) => {
    const evt = raw as KeyboardEventLike;
    const tag = evt.target?.tagName?.toUpperCase() ?? "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || evt.target?.isContentEditable) {
      return;
    }
    if (handlers.isInlineEditing()) return;

    const mod = Boolean(evt.metaKey || evt.ctrlKey);
    const lowKey = evt.key.toLowerCase();

    // Global editor shortcuts (work even when no element is selected)
    if (mod && !evt.altKey) {
      if (lowKey === "z" && !evt.shiftKey) {
        if (handlers.canUndo()) {
          evt.preventDefault();
          handlers.onUndo();
        }
        return;
      }
      if ((lowKey === "z" && evt.shiftKey) || lowKey === "y") {
        if (handlers.canRedo()) {
          evt.preventDefault();
          handlers.onRedo();
        }
        return;
      }
      if (lowKey === "s") {
        evt.preventDefault();
        if (evt.shiftKey) handlers.onSaveAs();
        else handlers.onSave();
        return;
      }
      if (evt.key === "=" || evt.key === "+" || evt.code === "NumpadAdd") {
        evt.preventDefault();
        handlers.onZoomIn();
        return;
      }
      if (evt.key === "-" || evt.code === "NumpadSubtract") {
        evt.preventDefault();
        handlers.onZoomOut();
        return;
      }
      if (evt.key === "0" || evt.code === "Numpad0") {
        evt.preventDefault();
        handlers.onZoomReset();
        return;
      }
    }

    if (!mod && !evt.altKey && !evt.shiftKey && lowKey === "c" && handlers.onToggleComment) {
      evt.preventDefault();
      handlers.onToggleComment();
      return;
    }

    if (evt.key === "Escape" && (handlers.hasSelection() || handlers.isCommentMode?.())) {
      evt.preventDefault();
      handlers.onEscape();
      return;
    }

    if (!handlers.hasSelection()) return;

    if (mod || evt.altKey) return;

    const step = evt.shiftKey ? 10 : 2;
    if (evt.key === "ArrowLeft") {
      evt.preventDefault();
      handlers.onNudge(-step, 0);
    } else if (evt.key === "ArrowRight") {
      evt.preventDefault();
      handlers.onNudge(step, 0);
    } else if (evt.key === "ArrowUp") {
      evt.preventDefault();
      handlers.onNudge(0, -step);
    } else if (evt.key === "ArrowDown") {
      evt.preventDefault();
      handlers.onNudge(0, step);
    } else if (evt.key === "Backspace" || evt.key === "Delete") {
      evt.preventDefault();
      handlers.onDelete();
    }
  };

  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}

/**
 * Compute coordinates relative to a View node using getBoundingClientRect() on web.
 */
export function localPointInNode(
  hostNode: unknown,
  nativeEvent: { locationX: number; locationY: number; pageX?: number; pageY?: number },
): { x: number; y: number } {
  if (Platform.OS === "web" && hostNode && typeof hostNode === "object") {
    const el = hostNode as DomElementLike;
    if (typeof el.getBoundingClientRect === "function") {
      const r = el.getBoundingClientRect();
      const ne = nativeEvent as unknown as { clientX?: number; clientY?: number; pageX?: number; pageY?: number };
      if (typeof ne.clientX === "number" && typeof ne.clientY === "number") {
        return { x: ne.clientX - r.left, y: ne.clientY - r.top };
      }
      if (typeof ne.pageX === "number" && typeof ne.pageY === "number") {
        const sx = typeof window !== "undefined" ? (window.scrollX ?? 0) : 0;
        const sy = typeof window !== "undefined" ? (window.scrollY ?? 0) : 0;
        return { x: ne.pageX - sx - r.left, y: ne.pageY - sy - r.top };
      }
    }
  }
  return { x: nativeEvent.locationX, y: nativeEvent.locationY };
}
