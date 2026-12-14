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

interface KeyboardEventLike {
  key: string;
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
  style?: {
    overflow?: string;
    overflowX?: string;
    overflowY?: string;
    overscrollBehavior?: string;
  };
  addEventListener?(type: string, listener: (evt: unknown) => void, options?: { passive?: boolean }): void;
  removeEventListener?(type: string, listener: (evt: unknown) => void): void;
  getBoundingClientRect?(): DomRectLike;
}

interface WindowLike {
  addEventListener(type: string, listener: (evt: unknown) => void): void;
  removeEventListener(type: string, listener: (evt: unknown) => void): void;
}

declare const window: WindowLike | undefined;

/**
 * Enable native 2D browser scrolling (smooth macOS trackpad horizontal & vertical swiping)
 * and attach macOS trackpad pinch-to-zoom (wheel with ctrlKey + Safari gesture events)
 * to a single React Native Web viewport View node.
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

  // Enable native 2D scrolling on this single viewport so macOS trackpad diagonal two-finger swipe works smoothly
  if (el.style) {
    el.style.overflow = "auto";
    el.style.overscrollBehavior = "contain";
  }

  const onWheel = (raw: unknown) => {
    const evt = raw as WheelEventLike;
    // Pinch-to-zoom (ctrlKey on macOS trackpad) or Cmd/Ctrl + scroll zooms the figure without zooming Paseo
    if (evt.ctrlKey || evt.metaKey) {
      evt.preventDefault();
      const clampedDelta = Math.max(-80, Math.min(80, evt.deltaY));
      const factor = Math.exp(-clampedDelta * 0.0085);
      if (Number.isFinite(factor) && factor > 0.5 && factor < 2.0) {
        onZoomFactor(factor);
      }
    }
    // Non-pinch wheel events (two-finger swipe X & Y) pass straight through to native 2D overflow:auto scrolling!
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

  el.addEventListener("wheel", onWheel, { passive: false });
  el.addEventListener("gesturestart", onGestureStart, { passive: false });
  el.addEventListener("gesturechange", onGestureChange, { passive: false });

  return () => {
    el.removeEventListener?.("wheel", onWheel);
    el.removeEventListener?.("gesturestart", onGestureStart);
    el.removeEventListener?.("gesturechange", onGestureChange);
  };
}

export function setWebScrollLocked(hostNode: unknown, locked: boolean): void {
  if (Platform.OS !== "web" || !hostNode || typeof hostNode !== "object") return;
  const el = hostNode as DomElementLike;
  if (el.style) {
    el.style.overflow = locked ? "hidden" : "auto";
  }
}

export interface KeyboardShortcutHandlers {
  hasSelection: () => boolean;
  isInlineEditing: () => boolean;
  onNudge: (dxPt: number, dyPt: number) => void;
  onDelete: () => void;
  onEscape: () => void;
}

/**
 * Listen for arrow-key nudging (2 pt, or 10 pt with Shift), Delete/Backspace, and Escape
 * when figure elements are selected and focus is NOT inside any text input.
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
    if (!handlers.hasSelection()) return;

    if (evt.key === "Escape") {
      evt.preventDefault();
      handlers.onEscape();
      return;
    }

    if (evt.metaKey || evt.ctrlKey || evt.altKey) return;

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
 * Compute coordinates relative to a View node using getBoundingClientRect() on web,
 * avoiding child-relative locationX jumps when starting a marquee drag.
 */
export function localPointInNode(
  hostNode: unknown,
  nativeEvent: { locationX: number; locationY: number; pageX?: number; pageY?: number },
): { x: number; y: number } {
  if (Platform.OS === "web" && hostNode && typeof hostNode === "object") {
    const el = hostNode as DomElementLike;
    const ne = nativeEvent as unknown as { clientX?: number; clientY?: number };
    if (typeof el.getBoundingClientRect === "function" && typeof ne.clientX === "number" && typeof ne.clientY === "number") {
      const r = el.getBoundingClientRect();
      return { x: ne.clientX - r.left, y: ne.clientY - r.top };
    }
  }
  return { x: nativeEvent.locationX, y: nativeEvent.locationY };
}
