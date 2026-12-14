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

interface PointerEventLike {
  button?: number;
  pointerId?: number;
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
  };
  addEventListener?(type: string, listener: (evt: unknown) => void, options?: { passive?: boolean }): void;
  removeEventListener?(type: string, listener: (evt: unknown) => void): void;
  getBoundingClientRect?(): DomRectLike;
}

export function markWebHitbox(node: unknown, role: "hitbox" | "inline"): void {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return;
  const el = node as DomElementLike;
  el.setAttribute?.("data-pdf-role", role);
  if (role === "hitbox" && el.style) {
    el.style.cursor = "grab";
    el.style.userSelect = "none";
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

export interface WebMarqueeHandlers {
  getCanvasNode: () => unknown;
  isBlocked?: () => boolean;
  onStart: (x: number, y: number, shiftKey: boolean) => void;
  onMove: (x: number, y: number) => void;
  onEnd: (x: number, y: number, shiftKey: boolean) => void;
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
 * Attach rock-solid native DOM mouse/pointer marquee selection on Web/Electron.
 * Works whether you start dragging inside empty PDF space OR from the margin outside the PDF!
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
    const pt = toCanvasXY(evt.clientX, evt.clientY);
    if (!pt) return;
    active = true;
    shiftHeld = Boolean(evt.shiftKey || evt.metaKey || evt.ctrlKey);
    handlers.onStart(pt.x, pt.y, shiftHeld);
  };

  const onPointerMove = (raw: unknown) => {
    if (!active) return;
    if (handlers.isBlocked?.()) {
      active = false;
      return;
    }
    const evt = raw as PointerEventLike;
    const pt = toCanvasXY(evt.clientX, evt.clientY);
    if (!pt) return;
    evt.preventDefault();
    handlers.onMove(pt.x, pt.y);
  };

  const onPointerUp = (raw: unknown) => {
    if (!active) return;
    active = false;
    const evt = raw as PointerEventLike;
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
  canUndo: () => boolean;
  canRedo: () => boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onNudge: (dxPt: number, dyPt: number) => void;
  onDelete: () => void;
  onEscape: () => void;
}

/**
 * Listen for macOS & cross-platform keyboard shortcuts:
 * - Cmd/Ctrl+Z (Undo), Shift+Cmd/Ctrl+Z or Cmd/Ctrl+Y (Redo)
 * - Cmd/Ctrl+S (Save), Shift+Cmd/Ctrl+S (Save As)
 * - Cmd/Ctrl+= / - / 0 (Zoom in / out / reset)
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
      if (evt.key === "=" || evt.key === "+") {
        evt.preventDefault();
        handlers.onZoomIn();
        return;
      }
      if (evt.key === "-") {
        evt.preventDefault();
        handlers.onZoomOut();
        return;
      }
      if (evt.key === "0") {
        evt.preventDefault();
        handlers.onZoomReset();
        return;
      }
    }

    if (!handlers.hasSelection()) return;

    if (evt.key === "Escape") {
      evt.preventDefault();
      handlers.onEscape();
      return;
    }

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
    const ne = nativeEvent as unknown as { clientX?: number; clientY?: number };
    if (typeof el.getBoundingClientRect === "function" && typeof ne.clientX === "number" && typeof ne.clientY === "number") {
      const r = el.getBoundingClientRect();
      return { x: ne.clientX - r.left, y: ne.clientY - r.top };
    }
  }
  return { x: nativeEvent.locationX, y: nativeEvent.locationY };
}
