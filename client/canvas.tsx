import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Image, PanResponder, Platform, Text, View } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import type { BBox, EditOperation, RegionCandidate, TextElement } from "../shared/contracts";
import { computeSmartSnap, type SnapGuideLine } from "./snap-guides";
import { attachWebHover, attachWebMarquee, localPointInNode, markWebHitbox, setWebCursor } from "./web-gestures";

export type DrawToolKind = "arrow" | "rect" | "line";

export interface SelectionItem {
  kind: "text" | "region" | "added" | "comment" | "shape" | "image";
  id: string;
}

export function selectionKey(item: SelectionItem): string {
  return `${item.kind}:${item.id}`;
}

export interface FigureCanvasProps {
  theme: PluginHostProps["theme"];
  imageUri: string;
  originalImageUri?: string;
  widthPt: number;
  heightPt: number;
  displayWidth: number;
  displayHeight: number;
  showOutlines: boolean;
  isTouch?: boolean;
  commentMode?: boolean;
  drawTool?: DrawToolKind | null;
  compareMode?: boolean;
  texts: readonly TextElement[];
  regions: readonly RegionCandidate[];
  operations: readonly EditOperation[];
  renderedOperations: readonly EditOperation[];
  selections: readonly SelectionItem[];
  inlineEditTarget: { kind: "text" | "added" | "comment"; id: string } | null;
  viewportNode?: unknown;
  previewPending: boolean;
  onDragActiveChange?: (active: boolean) => void;
  onZoomFactor?: (factor: number) => void;
  onSelectItem: (item: SelectionItem, additive: boolean) => void;
  onStartInlineEdit: (target: { kind: "text" | "added" | "comment"; id: string }) => void;
  onInlineTextChange: (target: { kind: "text" | "added" | "comment"; id: string }, text: string) => void;
  onFinishInlineEdit: () => void;
  onClearSelection: () => void;
  onMoveItemOrGroup: (item: SelectionItem, dxDeltaPt: number, dyDeltaPt: number) => void;
  onMarqueeSelect: (bbox: BBox) => void;
  onAddTextAt: (xPt: number, yPt: number) => void;
  onAddCommentAt?: (xPt: number, yPt: number, areaBbox?: BBox) => void;
  onAddShape?: (shapeType: DrawToolKind, x0Pt: number, y0Pt: number, x1Pt: number, y1Pt: number) => void;
}

interface MarqueeState {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

interface ActiveDragState {
  leadItem: SelectionItem;
  dxPx: number;
  dyPx: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function measureMultiline(text: string): { lineCount: number; maxChars: number } {
  const lines = text.split("\n");
  let maxChars = 1;
  for (const l of lines) {
    if (l.length > maxChars) maxChars = l.length;
  }
  return { lineCount: Math.max(1, lines.length), maxChars };
}

function handleInlineKeyPress(
  e: { nativeEvent: { key?: string; shiftKey?: boolean }; preventDefault?: () => void },
  onFinish: () => void,
): void {
  const key = e.nativeEvent?.key;
  if (key === "Escape") {
    e.preventDefault?.();
    onFinish();
    return;
  }
  // Enter finishes editing; Shift+Enter inserts a new line below!
  if (key === "Enter" && !e.nativeEvent?.shiftKey) {
    e.preventDefault?.();
    onFinish();
  }
}

function pointToSegmentDist(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Find the closest plotted curve within maxDistPt of click (xPt, yPt) along its actual polyline path. */
function hitTestCurve(
  xPt: number,
  yPt: number,
  regions: readonly RegionCandidate[],
  opById: Map<string, EditOperation>,
  maxDistPt = 7.5,
): RegionCandidate | null {
  let best: RegionCandidate | null = null;
  let bestDist = maxDistPt;

  for (const r of regions) {
    if (r.elementType !== "curve" || !r.points || r.points.length < 2) continue;
    const op = opById.get(r.id);
    if (op?.kind === "delete_region") continue;
    const dx = op?.kind === "move_region" ? op.dx : 0;
    const dy = op?.kind === "move_region" ? op.dy : 0;
    const pts = r.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const d = pointToSegmentDist(
        xPt,
        yPt,
        pts[i][0] + dx,
        pts[i][1] + dy,
        pts[i + 1][0] + dx,
        pts[i + 1][1] + dy,
      );
      if (d < bestDist) {
        bestDist = d;
        best = r;
      }
    }
  }
  return best;
}

function shapeOutlineColor(elType: RegionCandidate["elementType"]): string {
  switch (elType) {
    case "legend":
      return "rgba(13, 148, 136, 0.72)";
    case "bar":
      return "rgba(217, 119, 6, 0.62)";
    case "bracket":
    case "error_bar":
      return "rgba(147, 51, 234, 0.65)";
    case "curve":
      return "rgba(236, 72, 153, 0.65)";
    case "axis":
      return "rgba(100, 116, 139, 0.55)";
    case "image":
      return "rgba(14, 165, 233, 0.70)";
    default:
      return "rgba(13, 148, 136, 0.52)";
  }
}

interface DraggableHitboxProps {
  left: number;
  top: number;
  width: number;
  height: number;
  zIndex: number;
  borderWidth: number;
  borderStyle: "solid" | "dashed";
  borderColor: string;
  backgroundColor: string;
  borderRadius: number;
  draggable: boolean;
  isTouch: boolean;
  scaleX: number;
  scaleY: number;
  externalDragDx?: number;
  externalDragDy?: number;
  badgeText?: string;
  badgeColor?: string;
  children?: ReactNode;
  onTap: (shiftKey: boolean) => void;
  onDoubleTap?: () => void;
  onDragStart: () => void;
  onDragProgress: (dxPx: number, dyPx: number, altKey: boolean) => { dxPx: number; dyPx: number };
  onDragEnd: (dxPt: number, dyPt: number) => void;
}

function DraggableHitbox({
  left,
  top,
  width,
  height,
  zIndex,
  borderWidth,
  borderStyle,
  borderColor,
  backgroundColor,
  borderRadius,
  draggable,
  isTouch,
  scaleX,
  scaleY,
  externalDragDx = 0,
  externalDragDy = 0,
  badgeText,
  badgeColor,
  children,
  onTap,
  onDoubleTap,
  onDragStart,
  onDragProgress,
  onDragEnd,
}: DraggableHitboxProps) {
  const [selfDrag, setSelfDrag] = useState<{ dx: number; dy: number } | null>(null);
  const shiftDownRef = useRef(false);
  const lastSnappedRef = useRef<{ dxPx: number; dyPx: number }>({ dxPx: 0, dyPx: 0 });
  const lastTapAtRef = useRef(0);

  const tapThreshold = isTouch ? 6 : 3;
  const callbacksRef = useRef({
    draggable,
    tapThreshold,
    scaleX,
    scaleY,
    onTap,
    onDoubleTap,
    onDragStart,
    onDragProgress,
    onDragEnd,
  });
  callbacksRef.current = {
    draggable,
    tapThreshold,
    scaleX,
    scaleY,
    onTap,
    onDoubleTap,
    onDragStart,
    onDragProgress,
    onDragEnd,
  };

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onStartShouldSetPanResponderCapture: () => false,
        onMoveShouldSetPanResponder: (_, gs) =>
          callbacksRef.current.draggable && (Math.abs(gs.dx) > 2 || Math.abs(gs.dy) > 2),
        onMoveShouldSetPanResponderCapture: (_, gs) =>
          callbacksRef.current.draggable && (Math.abs(gs.dx) > 3 || Math.abs(gs.dy) > 3),
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (evt) => {
          const ne = evt.nativeEvent as unknown as { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean };
          shiftDownRef.current = Boolean(ne?.shiftKey || ne?.metaKey || ne?.ctrlKey);
          lastSnappedRef.current = { dxPx: 0, dyPx: 0 };
          callbacksRef.current.onDragStart();
          setSelfDrag({ dx: 0, dy: 0 });
        },
        onPanResponderMove: (evt, gs) => {
          if (!callbacksRef.current.draggable) return;
          const ne = evt.nativeEvent as unknown as { altKey?: boolean };
          const snapped = callbacksRef.current.onDragProgress(gs.dx, gs.dy, Boolean(ne?.altKey));
          lastSnappedRef.current = snapped;
          setSelfDrag({ dx: snapped.dxPx, dy: snapped.dyPx });
        },
        onPanResponderRelease: (_, gs) => {
          setSelfDrag(null);
          const {
            draggable: canDrag,
            tapThreshold: thresh,
            scaleX: sx,
            scaleY: sy,
            onTap: tap,
            onDoubleTap: doubleTap,
            onDragEnd: end,
          } = callbacksRef.current;
          if (!canDrag || (Math.abs(gs.dx) <= thresh && Math.abs(gs.dy) <= thresh)) {
            const now = Date.now();
            if (!shiftDownRef.current && doubleTap && now - lastTapAtRef.current < 380) {
              lastTapAtRef.current = 0;
              doubleTap();
            } else {
              lastTapAtRef.current = now;
              tap(shiftDownRef.current);
            }
            end(0, 0);
            return;
          }
          const finalDx = lastSnappedRef.current.dxPx;
          const finalDy = lastSnappedRef.current.dyPx;
          const dxPt = Math.round((finalDx / sx) * 10) / 10;
          const dyPt = Math.round((finalDy / sy) * 10) / 10;
          end(dxPt, dyPt);
        },
        onPanResponderTerminate: () => {
          setSelfDrag(null);
          callbacksRef.current.onDragEnd(0, 0);
        },
      }),
    [],
  );

  const liveDx = selfDrag ? selfDrag.dx : externalDragDx;
  const liveDy = selfDrag ? selfDrag.dy : externalDragDy;
  const isMoving = Math.abs(liveDx) > tapThreshold || Math.abs(liveDy) > tapThreshold;
  const liveBadge =
    selfDrag && isMoving
      ? `${liveDx / scaleX >= 0 ? "+" : ""}${(liveDx / scaleX).toFixed(1)}, ${liveDy / scaleY >= 0 ? "+" : ""}${(liveDy / scaleY).toFixed(1)} pt`
      : badgeText;

  const [hovered, setHovered] = useState(false);
  const [boxNode, setBoxNode] = useState<unknown>(null);

  useEffect(() => {
    if (!boxNode) return;
    markWebHitbox(boxNode, "hitbox");
    return attachWebHover(boxNode, setHovered);
  }, [boxNode]);

  const showHover = hovered && !isMoving && borderWidth === 0;

  return (
    <View
      ref={setBoxNode}
      testID="pdf-hitbox"
      {...pan.panHandlers}
      style={{
        position: "absolute",
        left: left + liveDx,
        top: top + liveDy,
        width,
        height,
        borderWidth: isMoving ? 2 : showHover ? 1 : borderWidth,
        borderStyle: isMoving ? "solid" : showHover ? "dashed" : borderStyle,
        borderColor: showHover ? "rgba(37, 99, 235, 0.45)" : borderColor,
        backgroundColor: isMoving ? "rgba(37, 99, 235, 0.14)" : showHover ? "rgba(37, 99, 235, 0.05)" : backgroundColor,
        borderRadius,
        zIndex: isMoving ? 80 : zIndex,
        alignItems: children ? "center" : undefined,
        justifyContent: children ? "center" : undefined,
      }}
    >
      {children}
      {liveBadge && (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: -16,
            left: 0,
            backgroundColor: badgeColor ?? borderColor,
            paddingHorizontal: 5,
            paddingVertical: 1,
            borderRadius: 3,
          }}
        >
          <Text numberOfLines={1} style={{ color: "#ffffff", fontSize: 10, fontWeight: "600" }}>
            {liveBadge}
          </Text>
        </View>
      )}
    </View>
  );
}

/** Pixel-perfect GPU-clipped cutout from the current rendered PDF image that glides at 60 FPS during drag & pending updates. */
function PixelCutout({
  imageSource,
  displayWidth,
  displayHeight,
  srcLeft,
  srcTop,
  srcWidth,
  srcHeight,
  dstLeft,
  dstTop,
  scale = 1,
  zIndex = 16,
}: {
  imageSource: { uri: string };
  displayWidth: number;
  displayHeight: number;
  srcLeft: number;
  srcTop: number;
  srcWidth: number;
  srcHeight: number;
  dstLeft: number;
  dstTop: number;
  scale?: number;
  zIndex?: number;
}) {
  if (srcWidth < 1 || srcHeight < 1) return null;
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: dstLeft,
        top: dstTop,
        width: srcWidth,
        height: srcHeight,
        overflow: "hidden",
        zIndex,
        ...(Math.abs(scale - 1) > 0.005 ? { transform: [{ scale }] } : {}),
      }}
    >
      <Image
        source={imageSource}
        resizeMode="stretch"
        style={{
          position: "absolute",
          left: -srcLeft,
          top: -srcTop,
          width: displayWidth,
          height: displayHeight,
        }}
      />
    </View>
  );
}

export function FigureCanvas({
  theme,
  imageUri,
  originalImageUri,
  widthPt,
  heightPt,
  displayWidth,
  displayHeight,
  showOutlines,
  isTouch = Platform.OS !== "web",
  commentMode = false,
  drawTool = null,
  compareMode = false,
  texts,
  regions,
  operations,
  renderedOperations,
  selections,
  inlineEditTarget,
  viewportNode,
  previewPending,
  onDragActiveChange,
  onZoomFactor,
  onSelectItem,
  onStartInlineEdit,
  onInlineTextChange,
  onFinishInlineEdit,
  onClearSelection,
  onMoveItemOrGroup,
  onMarqueeSelect,
  onAddTextAt,
  onAddCommentAt,
  onAddShape,
}: FigureCanvasProps) {
  const scaleX = displayWidth / Math.max(1, widthPt);
  const scaleY = displayHeight / Math.max(1, heightPt);
  const canvasNodeRef = useRef<View>(null);
  const hitboxDraggingRef = useRef(false);
  const [marquee, setMarquee] = useState<MarqueeState | null>(null);
  const [activeDrag, setActiveDrag] = useState<ActiveDragState | null>(null);
  const [snapGuides, setSnapGuides] = useState<SnapGuideLine[]>([]);
  const [drawDraft, setDrawDraft] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [compareSplit, setCompareSplit] = useState(0.5);

  const selectedKeys = useMemo(() => new Set(selections.map(selectionKey)), [selections]);

  const opById = useMemo(() => {
    const map = new Map<string, EditOperation>();
    for (const op of operations) {
      map.set(op.id, op);
    }
    return map;
  }, [operations]);

  const renderedOpById = useMemo(() => {
    const map = new Map<string, EditOperation>();
    for (const op of renderedOperations) {
      map.set(op.id, op);
    }
    return map;
  }, [renderedOperations]);

  const addedOps = useMemo(
    () => operations.filter((op): op is Extract<EditOperation, { kind: "add_text" }> => op.kind === "add_text"),
    [operations],
  );

  const commentOps = useMemo(
    () => operations.filter((op): op is Extract<EditOperation, { kind: "comment" }> => op.kind === "comment"),
    [operations],
  );

  const addedShapeOps = useMemo(
    () => operations.filter((op): op is Extract<EditOperation, { kind: "add_shape" }> => op.kind === "add_shape"),
    [operations],
  );

  const addedImageOps = useMemo(
    () => operations.filter((op): op is Extract<EditOperation, { kind: "add_image" }> => op.kind === "add_image"),
    [operations],
  );

  // Merge auto-detected graphic elements + custom regions
  const allRegions = useMemo(() => {
    const list: RegionCandidate[] = [...regions];
    const seen = new Set(regions.map((r) => r.id));
    for (const op of operations) {
      if ((op.kind === "move_region" || op.kind === "delete_region") && !seen.has(op.id)) {
        list.push({
          id: op.id,
          elementType: op.elementType ?? "region",
          label: op.label,
          bbox: op.bbox,
          bgColor: op.bgColor,
          fillColor: op.kind === "move_region" ? op.originalFillColor ?? null : null,
          strokeColor: op.kind === "move_region" ? op.strokeColor ?? null : null,
          containedTexts: op.containedTexts,
        });
        seen.add(op.id);
      }
    }
    list.sort((a, b) => {
      const areaA = (a.bbox[2] - a.bbox[0]) * (a.bbox[3] - a.bbox[1]);
      const areaB = (b.bbox[2] - b.bbox[0]) * (b.bbox[3] - b.bbox[1]);
      return areaB - areaA;
    });
    return list;
  }, [regions, operations]);

  const latestRef = useRef({
    scaleX,
    scaleY,
    widthPt,
    heightPt,
    displayWidth,
    displayHeight,
    allRegions,
    opById,
    onMarqueeSelect,
    onAddTextAt,
    onSelectItem,
    onClearSelection,
    onDragActiveChange,
    onZoomFactor,
    commentMode,
    drawTool,
    compareMode,
    onAddCommentAt,
    onAddShape,
  });
  latestRef.current = {
    scaleX,
    scaleY,
    widthPt,
    heightPt,
    displayWidth,
    displayHeight,
    allRegions,
    opById,
    onMarqueeSelect,
    onAddTextAt,
    onSelectItem,
    onClearSelection,
    onDragActiveChange,
    onZoomFactor,
    commentMode,
    drawTool,
    compareMode,
    onAddCommentAt,
    onAddShape,
  };

  const handleEmptyCanvasTap = (xPx: number, yPx: number, shiftKey: boolean) => {
    const {
      scaleX: sx,
      scaleY: sy,
      widthPt: wp,
      heightPt: hp,
      displayWidth: dw,
      displayHeight: dh,
      allRegions: regs,
      opById: opsMap,
      onSelectItem: selItem,
      onClearSelection: clearSel,
      onAddTextAt: addAt,
    } = latestRef.current;

    if (xPx < 0 || xPx > dw || yPx < 0 || yPx > dh) {
      clearSel();
      return;
    }
    const xPt = clamp(xPx / sx, 2, wp - 2);
    const yPt = clamp(yPx / sy, 6, hp - 2);
    const curveHit = hitTestCurve(xPt, yPt, regs, opsMap, isTouch ? 11.0 : 7.5);
    if (curveHit) {
      lastBgTapRef.current = { at: 0, x: 0, y: 0 };
      selItem({ kind: "region", id: curveHit.id }, shiftKey);
      return;
    }
    const now = Date.now();
    const last = lastBgTapRef.current;
    const dblRadius = isTouch ? 24 : 14;
    if (!shiftKey && now - last.at < 400 && Math.hypot(xPx - last.x, yPx - last.y) < dblRadius) {
      lastBgTapRef.current = { at: 0, x: 0, y: 0 };
      addAt(Math.round(xPt * 10) / 10, Math.round(yPt * 10) / 10);
    } else {
      lastBgTapRef.current = { at: now, x: xPx, y: yPx };
      clearSel();
    }
  };

  // Native mobile (iOS / Android) canvas responder:
  // - Two-finger pinch-to-zoom
  // - Single tap: select curve or clear selection; double-tap: add label
  // - Lets 1-finger drags fall through to native ScrollView panning!
  const lastBgTapRef = useRef<{ at: number; x: number; y: number }>({ at: 0, x: 0, y: 0 });
  const nativePinchDistRef = useRef<number>(0);
  const nativeTapStartRef = useRef<{ x: number; y: number } | null>(null);
  const canvasPan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: (evt) => {
          const touches = evt.nativeEvent.touches;
          return !touches || touches.length <= 2;
        },
        onMoveShouldSetPanResponder: (evt) => {
          // Only claim move events for 2-finger pinch-to-zoom; let 1-finger pan scroll the ScrollView naturally!
          return (evt.nativeEvent.touches?.length ?? 0) === 2;
        },
        onPanResponderTerminationRequest: (evt) => (evt.nativeEvent.touches?.length ?? 0) < 2,
        onPanResponderGrant: (evt) => {
          const touches = evt.nativeEvent.touches;
          if (touches && touches.length === 2) {
            nativeTapStartRef.current = null;
            nativePinchDistRef.current = Math.hypot(
              touches[1].pageX - touches[0].pageX,
              touches[1].pageY - touches[0].pageY,
            );
            latestRef.current.onDragActiveChange?.(true);
            return;
          }
          nativePinchDistRef.current = 0;
          const pt = localPointInNode(canvasNodeRef.current, evt.nativeEvent);
          nativeTapStartRef.current = {
            x: clamp(pt.x, 0, latestRef.current.displayWidth),
            y: clamp(pt.y, 0, latestRef.current.displayHeight),
          };
        },
        onPanResponderMove: (evt) => {
          const touches = evt.nativeEvent.touches;
          if (touches && touches.length === 2) {
            nativeTapStartRef.current = null;
            const d = Math.hypot(
              touches[1].pageX - touches[0].pageX,
              touches[1].pageY - touches[0].pageY,
            );
            if (nativePinchDistRef.current > 10) {
              const factor = d / nativePinchDistRef.current;
              if (Number.isFinite(factor) && factor > 0.7 && factor < 1.4 && Math.abs(factor - 1) > 0.01) {
                nativePinchDistRef.current = d;
                latestRef.current.onZoomFactor?.(factor);
              }
            } else {
              nativePinchDistRef.current = d;
            }
          }
        },
        onPanResponderRelease: (_, gs) => {
          if (nativePinchDistRef.current > 0) {
            nativePinchDistRef.current = 0;
            latestRef.current.onDragActiveChange?.(false);
            return;
          }
          const tapPt = nativeTapStartRef.current;
          nativeTapStartRef.current = null;
          if (tapPt && Math.abs(gs.dx) <= 8 && Math.abs(gs.dy) <= 8) {
            handleEmptyCanvasTap(tapPt.x, tapPt.y, false);
          }
        },
        onPanResponderTerminate: () => {
          nativePinchDistRef.current = 0;
          nativeTapStartRef.current = null;
          latestRef.current.onDragActiveChange?.(false);
        },
      }),
    [],
  );

  const imageSource = useMemo(() => ({ uri: imageUri }), [imageUri]);
  const originalSource = useMemo(
    () => (originalImageUri ? { uri: originalImageUri } : null),
    [originalImageUri],
  );

  // Current bboxes of all elements in PDF pt for Figma-style magnetic smart snap guides
  const itemBBoxPt = (item: SelectionItem): BBox | null => {
    if (item.kind === "text") {
      const t = texts.find((x) => x.id === item.id);
      if (!t) return null;
      const op = opById.get(t.id);
      const dx = op?.kind === "edit_text" ? op.dx : 0;
      const dy = op?.kind === "edit_text" ? op.dy : 0;
      return [t.bbox[0] + dx, t.bbox[1] + dy, t.bbox[2] + dx, t.bbox[3] + dy];
    }
    if (item.kind === "region") {
      const r = allRegions.find((x) => x.id === item.id);
      if (!r) return null;
      const op = opById.get(r.id);
      const dx = op?.kind === "move_region" ? op.dx : 0;
      const dy = op?.kind === "move_region" ? op.dy : 0;
      const sc = op?.kind === "move_region" && op.scale ? op.scale : 1;
      const cx = (r.bbox[0] + r.bbox[2]) * 0.5 + dx;
      const cy = (r.bbox[1] + r.bbox[3]) * 0.5 + dy;
      const hw = (r.bbox[2] - r.bbox[0]) * 0.5 * sc;
      const hh = (r.bbox[3] - r.bbox[1]) * 0.5 * sc;
      return [cx - hw, cy - hh, cx + hw, cy + hh];
    }
    if (item.kind === "added") {
      const op = opById.get(item.id);
      if (!op || op.kind !== "add_text") return null;
      const estW = Math.max(20, op.text.length * op.fontSize * 0.58);
      const estH = op.fontSize * 1.15;
      const l = op.align === "center" ? op.x - estW * 0.5 : op.align === "right" ? op.x - estW : op.x;
      return [l, op.y - op.fontSize, l + estW, op.y - op.fontSize + estH];
    }
    if (item.kind === "shape") {
      const op = opById.get(item.id);
      if (!op || op.kind !== "add_shape") return null;
      return [Math.min(op.x0, op.x1), Math.min(op.y0, op.y1), Math.max(op.x0, op.x1), Math.max(op.y0, op.y1)];
    }
    if (item.kind === "image") {
      const op = opById.get(item.id);
      if (!op || op.kind !== "add_image") return null;
      return [op.x, op.y, op.x + op.width, op.y + op.height];
    }
    return null;
  };

  const handleProgress = (item: SelectionItem, dxPx: number, dyPx: number, altKey: boolean): { dxPx: number; dyPx: number } => {
    let snappedDxPx = dxPx;
    let snappedDyPx = dyPx;

    if (!altKey && item.kind !== "comment") {
      const movingBox = itemBBoxPt(item);
      if (movingBox) {
        const draggedKey = selectionKey(item);
        const isGroup = selections.length > 1 && selectedKeys.has(draggedKey);
        const excluded = isGroup ? selectedKeys : new Set([draggedKey]);
        const others: BBox[] = [];
        for (const t of texts) {
          if (excluded.has(`text:${t.id}`) || opById.get(t.id)?.kind === "delete_text") continue;
          const b = itemBBoxPt({ kind: "text", id: t.id });
          if (b) others.push(b);
        }
        for (const r of allRegions) {
          if (r.elementType === "curve" || excluded.has(`region:${r.id}`) || opById.get(r.id)?.kind === "delete_region") continue;
          const b = itemBBoxPt({ kind: "region", id: r.id });
          if (b) others.push(b);
        }
        for (const op of addedOps) {
          if (excluded.has(`added:${op.id}`)) continue;
          const b = itemBBoxPt({ kind: "added", id: op.id });
          if (b) others.push(b);
        }
        for (const op of addedShapeOps) {
          if (excluded.has(`shape:${op.id}`)) continue;
          const b = itemBBoxPt({ kind: "shape", id: op.id });
          if (b) others.push(b);
        }
        for (const op of addedImageOps) {
          if (excluded.has(`image:${op.id}`)) continue;
          const b = itemBBoxPt({ kind: "image", id: op.id });
          if (b) others.push(b);
        }
        const snapThresholdPt = clamp(5.0 / Math.max(0.5, scaleX), 2.0, 6.0);
        const snap = computeSmartSnap(movingBox, dxPx / scaleX, dyPx / scaleY, others, widthPt, heightPt, snapThresholdPt);
        snappedDxPx = snap.snappedDxPt * scaleX;
        snappedDyPx = snap.snappedDyPt * scaleY;
        setSnapGuides(snap.guides);
      } else {
        setSnapGuides([]);
      }
    } else {
      setSnapGuides([]);
    }

    setActiveDrag({ leadItem: item, dxPx: snappedDxPx, dyPx: snappedDyPx });
    return { dxPx: snappedDxPx, dyPx: snappedDyPx };
  };

  // Overlay responder for Comment Mode (click -> pin, drag -> area comment box) & Vector Draw Tool (arrow / box / line)
  const drawStartRef = useRef<{ x: number; y: number } | null>(null);
  const overlayDrawPan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (evt) => {
          const pt = localPointInNode(canvasNodeRef.current, evt.nativeEvent);
          const lx = clamp(pt.x, 0, latestRef.current.displayWidth);
          const ly = clamp(pt.y, 0, latestRef.current.displayHeight);
          drawStartRef.current = { x: lx, y: ly };
          latestRef.current.onDragActiveChange?.(true);
          setDrawDraft({ x0: lx, y0: ly, x1: lx, y1: ly });
        },
        onPanResponderMove: (_, gs) => {
          const start = drawStartRef.current;
          if (!start) return;
          const { displayWidth: dw, displayHeight: dh } = latestRef.current;
          setDrawDraft({
            x0: start.x,
            y0: start.y,
            x1: clamp(start.x + gs.dx, 0, dw),
            y1: clamp(start.y + gs.dy, 0, dh),
          });
        },
        onPanResponderRelease: (_, gs) => {
          const start = drawStartRef.current;
          drawStartRef.current = null;
          setDrawDraft(null);
          latestRef.current.onDragActiveChange?.(false);
          if (!start) return;
          const {
            scaleX: sx,
            scaleY: sy,
            widthPt: wp,
            heightPt: hp,
            displayWidth: dw,
            displayHeight: dh,
            commentMode: isCmt,
            drawTool: tool,
            onAddCommentAt: addCmt,
            onAddShape: addShp,
          } = latestRef.current;
          const endX = clamp(start.x + gs.dx, 0, dw);
          const endY = clamp(start.y + gs.dy, 0, dh);
          const distPx = Math.hypot(endX - start.x, endY - start.y);

          if (isCmt && addCmt) {
            if (distPx >= 12) {
              const bx0 = clamp(Math.round((Math.min(start.x, endX) / sx) * 10) / 10, 2, wp - 2);
              const by0 = clamp(Math.round((Math.min(start.y, endY) / sy) * 10) / 10, 2, hp - 2);
              const bx1 = clamp(Math.round((Math.max(start.x, endX) / sx) * 10) / 10, 2, wp - 2);
              const by1 = clamp(Math.round((Math.max(start.y, endY) / sy) * 10) / 10, 2, hp - 2);
              addCmt(bx0, by0, [bx0, by0, bx1, by1]);
            } else {
              const xPt = clamp(Math.round((start.x / sx) * 10) / 10, 4, wp - 4);
              const yPt = clamp(Math.round((start.y / sy) * 10) / 10, 4, hp - 4);
              addCmt(xPt, yPt);
            }
          } else if (tool && addShp && distPx >= 8) {
            const x0Pt = clamp(Math.round((start.x / sx) * 10) / 10, 2, wp - 2);
            const y0Pt = clamp(Math.round((start.y / sy) * 10) / 10, 2, hp - 2);
            const x1Pt = clamp(Math.round((endX / sx) * 10) / 10, 2, wp - 2);
            const y1Pt = clamp(Math.round((endY / sy) * 10) / 10, 2, hp - 2);
            addShp(tool, x0Pt, y0Pt, x1Pt, y1Pt);
          }
        },
        onPanResponderTerminate: () => {
          drawStartRef.current = null;
          setDrawDraft(null);
          latestRef.current.onDragActiveChange?.(false);
        },
      }),
    [],
  );

  // Before/After split-view slider PanResponder
  const compareSplitStartRef = useRef(0.5);
  const compareSplitRef = useRef(compareSplit);
  compareSplitRef.current = compareSplit;
  const comparePan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (evt) => {
          const pt = localPointInNode(canvasNodeRef.current, evt.nativeEvent);
          const next = clamp(pt.x / Math.max(1, latestRef.current.displayWidth), 0.04, 0.96);
          compareSplitStartRef.current = next;
          setCompareSplit(next);
          latestRef.current.onDragActiveChange?.(true);
        },
        onPanResponderMove: (_, gs) => {
          const next = clamp(
            compareSplitStartRef.current + gs.dx / Math.max(1, latestRef.current.displayWidth),
            0.04,
            0.96,
          );
          setCompareSplit(next);
        },
        onPanResponderRelease: () => {
          latestRef.current.onDragActiveChange?.(false);
        },
        onPanResponderTerminate: () => {
          latestRef.current.onDragActiveChange?.(false);
        },
      }),
    [],
  );

  const isItemDragged = (item: SelectionItem): boolean => {
    if (!activeDrag) return false;
    const leadKey = selectionKey(activeDrag.leadItem);
    const key = selectionKey(item);
    if (leadKey === key) return true;
    return selectedKeys.has(leadKey) && selectedKeys.has(key);
  };

  // Helper to visually preview marquee intersection while dragging
  const marqueeBoxPx = marquee
    ? {
        x0: Math.min(marquee.startX, marquee.curX),
        y0: Math.min(marquee.startY, marquee.curY),
        x1: Math.max(marquee.startX, marquee.curX),
        y1: Math.max(marquee.startY, marquee.curY),
      }
    : null;
  const marqueeActive =
    marqueeBoxPx !== null && (marqueeBoxPx.x1 - marqueeBoxPx.x0 >= 8 || marqueeBoxPx.y1 - marqueeBoxPx.y0 >= 8);
  const inMarqueePx = (l: number, t: number, w: number, h: number) => {
    if (!marqueeActive || !marqueeBoxPx) return false;
    return l < marqueeBoxPx.x1 && l + w > marqueeBoxPx.x0 && t < marqueeBoxPx.y1 && t + h > marqueeBoxPx.y0;
  };

  // Native DOM pointer marquee + double-click-to-add on Web/Electron (rock-solid even when dragging from outside the PDF border!)
  const marqueeStartRef = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const host = viewportNode ?? canvasNodeRef.current;
    if (!host) return;
    return attachWebMarquee(host, {
      getCanvasNode: () => canvasNodeRef.current,
      isBlocked: () =>
        hitboxDraggingRef.current ||
        latestRef.current.commentMode ||
        Boolean(latestRef.current.drawTool) ||
        latestRef.current.compareMode,
      onStart: (x, y) => {
        const { displayWidth: dw, displayHeight: dh, onDragActiveChange: setDragging } = latestRef.current;
        const cx = clamp(x, 0, dw);
        const cy = clamp(y, 0, dh);
        marqueeStartRef.current = { x: cx, y: cy };
        setDragging?.(true);
        setMarquee({ startX: cx, startY: cy, curX: cx, curY: cy });
      },
      onMove: (x, y) => {
        const start = marqueeStartRef.current;
        if (!start) return;
        const { displayWidth: dw, displayHeight: dh } = latestRef.current;
        setMarquee({
          startX: start.x,
          startY: start.y,
          curX: clamp(x, 0, dw),
          curY: clamp(y, 0, dh),
        });
      },
      onEnd: (x, y, shiftKey) => {
        const start = marqueeStartRef.current;
        marqueeStartRef.current = null;
        latestRef.current.onDragActiveChange?.(false);
        setMarquee(null);
        if (!start) return;
        const { scaleX: sx, scaleY: sy, displayWidth: dw, displayHeight: dh, onMarqueeSelect: marqueeSel } = latestRef.current;
        const endX = clamp(x, 0, dw);
        const endY = clamp(y, 0, dh);
        const x0 = Math.min(start.x, endX) / sx;
        const y0 = Math.min(start.y, endY) / sy;
        const x1 = Math.max(start.x, endX) / sx;
        const y1 = Math.max(start.y, endY) / sy;
        if (x1 - x0 >= 6 && y1 - y0 >= 6) {
          lastBgTapRef.current = { at: 0, x: 0, y: 0 };
          marqueeSel([
            Math.round(x0 * 10) / 10,
            Math.round(y0 * 10) / 10,
            Math.round(x1 * 10) / 10,
            Math.round(y1 * 10) / 10,
          ]);
        } else {
          handleEmptyCanvasTap(x, y, shiftKey);
        }
      },
      onTouchTap: (x, y) => {
        handleEmptyCanvasTap(x, y, false);
      },
    });
  }, [viewportNode]);

  // Pre-compute live optimistic covers & moving cutouts (0 ms latency during drag AND while vector PNG renders!)
  const optimisticMasks: Array<{ key: string; left: number; top: number; width: number; height: number; bg: string }> = [];
  const optimisticCutouts: Array<{
    key: string;
    srcLeft: number;
    srcTop: number;
    srcWidth: number;
    srcHeight: number;
    dstLeft: number;
    dstTop: number;
    scale: number;
    zIndex: number;
  }> = [];
  const optimisticTexts: Array<{
    key: string;
    left: number;
    top: number;
    width: number;
    height: number;
    text: string;
    fontSizePx: number;
    bold: boolean;
    italic: boolean;
    color: string;
    align: "left" | "center" | "right";
    angle: number;
  }> = [];
  const optimisticRecolors: Array<{
    key: string;
    left: number;
    top: number;
    width: number;
    height: number;
    fill: string;
    stroke: string | null;
  }> = [];

  for (const reg of allRegions) {
    const item: SelectionItem = { kind: "region", id: reg.id };
    const op = opById.get(reg.id);
    const rOp = renderedOpById.get(reg.id);
    const isDeleted = op?.kind === "delete_region";
    const wasRenderedDeleted = rOp?.kind === "delete_region";

    const curDx = op?.kind === "move_region" ? op.dx : 0;
    const curDy = op?.kind === "move_region" ? op.dy : 0;
    const curScale = op?.kind === "move_region" && op.scale ? op.scale : 1;
    const curRecolor = op?.kind === "move_region" ? (op.recolorHex ?? null) : null;

    const rDx = rOp?.kind === "move_region" ? rOp.dx : 0;
    const rDy = rOp?.kind === "move_region" ? rOp.dy : 0;
    const rScale = rOp?.kind === "move_region" && rOp.scale ? rOp.scale : 1;
    const rRecolor = rOp?.kind === "move_region" ? (rOp.recolorHex ?? null) : null;

    const dragged = isItemDragged(item) && !isDeleted;
    const dragDx = dragged && activeDrag ? activeDrag.dxPx : 0;
    const dragDy = dragged && activeDrag ? activeDrag.dyPx : 0;

    const pendingDxPx = (curDx - rDx) * scaleX;
    const pendingDyPx = (curDy - rDy) * scaleY;
    const totalDx = pendingDxPx + dragDx;
    const totalDy = pendingDyPx + dragDy;

    const hasMove = Math.abs(totalDx) > 0.75 || Math.abs(totalDy) > 0.75;
    const hasScale = Math.abs(curScale - rScale) > 0.005;
    const hasRecolor = curRecolor !== rRecolor;
    const hasOptDelete = isDeleted && !wasRenderedDeleted;

    if (!hasMove && !hasScale && !hasRecolor && !hasOptDelete) continue;

    const rCx = ((reg.bbox[0] + reg.bbox[2]) * 0.5 + rDx) * scaleX;
    const rCy = ((reg.bbox[1] + reg.bbox[3]) * 0.5 + rDy) * scaleY;
    const rW = Math.max(4, (reg.bbox[2] - reg.bbox[0]) * scaleX * rScale);
    const rH = Math.max(4, (reg.bbox[3] - reg.bbox[1]) * scaleY * rScale);
    const rLeft = rCx - rW * 0.5;
    const rTop = rCy - rH * 0.5;

    const canOpaqueMask = reg.elementType !== "curve";
    if (!wasRenderedDeleted && canOpaqueMask && (hasMove || hasScale || hasOptDelete)) {
      optimisticMasks.push({
        key: `rmask_${reg.id}`,
        left: rLeft - 1,
        top: rTop - 1,
        width: rW + 2,
        height: rH + 2,
        bg: reg.bgColor || "#ffffff",
      });
    }

    if (isDeleted) continue;

    if (curRecolor && (reg.elementType === "bar" || reg.elementType === "shape") && (hasRecolor || hasMove || hasScale)) {
      const dstW = rW * (curScale / rScale);
      const dstH = rH * (curScale / rScale);
      const dstCx = rCx + totalDx;
      const dstCy = rCy + totalDy;
      optimisticRecolors.push({
        key: `rcol_${reg.id}`,
        left: dstCx - dstW * 0.5 + 1,
        top: dstCy - dstH * 0.5 + 1,
        width: Math.max(2, dstW - 2),
        height: Math.max(2, dstH - 2),
        fill: curRecolor,
        stroke: reg.strokeColor ?? null,
      });
    } else if (!wasRenderedDeleted && reg.elementType !== "curve" && (hasMove || hasScale)) {
      optimisticCutouts.push({
        key: `rcut_${reg.id}`,
        srcLeft: rLeft,
        srcTop: rTop,
        srcWidth: rW,
        srcHeight: rH,
        dstLeft: rLeft + totalDx,
        dstTop: rTop + totalDy,
        scale: curScale / rScale,
        zIndex: dragged ? 17 : 15,
      });
    }
  }

  for (const t of texts) {
    const item: SelectionItem = { kind: "text", id: t.id };
    const op = opById.get(t.id);
    const rOp = renderedOpById.get(t.id);
    const isDeleted = op?.kind === "delete_text";
    const wasRenderedDeleted = rOp?.kind === "delete_text";
    const isInline = inlineEditTarget?.kind === "text" && inlineEditTarget.id === t.id;

    const curDx = op?.kind === "edit_text" ? op.dx : 0;
    const curDy = op?.kind === "edit_text" ? op.dy : 0;
    const curText = op?.kind === "edit_text" ? op.newText : t.text;
    const curSize = op?.kind === "edit_text" ? op.fontSize : t.fontSize;
    const curBold = op?.kind === "edit_text" ? op.bold : t.bold;
    const curItalic = op?.kind === "edit_text" ? op.italic : t.italic;
    const curColor = op?.kind === "edit_text" ? op.color : t.color;
    const curAlign = op?.kind === "edit_text" ? (op.align ?? "left") : "left";

    const rDx = rOp?.kind === "edit_text" ? rOp.dx : 0;
    const rDy = rOp?.kind === "edit_text" ? rOp.dy : 0;
    const rText = rOp?.kind === "edit_text" ? rOp.newText : t.text;
    const rSize = rOp?.kind === "edit_text" ? rOp.fontSize : t.fontSize;
    const rBold = rOp?.kind === "edit_text" ? rOp.bold : t.bold;
    const rItalic = rOp?.kind === "edit_text" ? rOp.italic : t.italic;
    const rColor = rOp?.kind === "edit_text" ? rOp.color : t.color;
    const rAlign = rOp?.kind === "edit_text" ? (rOp.align ?? "left") : "left";

    const dragged = isItemDragged(item) && !isDeleted;
    const dragDx = dragged && activeDrag ? activeDrag.dxPx : 0;
    const dragDy = dragged && activeDrag ? activeDrag.dyPx : 0;

    const pendingDxPx = (curDx - rDx) * scaleX;
    const pendingDyPx = (curDy - rDy) * scaleY;
    const totalDx = pendingDxPx + dragDx;
    const totalDy = pendingDyPx + dragDy;

    const hasMove = Math.abs(totalDx) > 0.75 || Math.abs(totalDy) > 0.75;
    const hasStyleOrContentChange =
      !isDeleted &&
      (curText !== rText ||
        Math.abs(curSize - rSize) > 0.05 ||
        curBold !== rBold ||
        curItalic !== rItalic ||
        curColor !== rColor ||
        curAlign !== rAlign);
    const hasOptDelete = isDeleted && !wasRenderedDeleted;

    if (!hasMove && !hasStyleOrContentChange && !hasOptDelete) continue;

    const pad = 1.5;
    const rLeft = (t.bbox[0] + rDx) * scaleX - pad;
    const rTop = (t.bbox[1] + rDy) * scaleY - pad;
    const rW = Math.max(8, (t.bbox[2] - t.bbox[0]) * scaleX + pad * 2);
    const rH = Math.max(8, (t.bbox[3] - t.bbox[1]) * scaleY + pad * 2);

    if (!wasRenderedDeleted) {
      optimisticMasks.push({
        key: `tmask_${t.id}`,
        left: rLeft,
        top: rTop,
        width: rW,
        height: rH,
        bg: t.bgColor || "#ffffff",
      });
    }

    if (isDeleted || isInline) continue;

    // Pixel-perfect cutout whenever the rendered text matches current text & style (moves rotated/math/embedded fonts flawlessly!)
    const canUseCutout =
      !wasRenderedDeleted && !hasStyleOrContentChange && !rText.includes("\n") && rText.length <= t.text.length * 1.18 + 2;
    if (canUseCutout && hasMove) {
      optimisticCutouts.push({
        key: `tcut_${t.id}`,
        srcLeft: rLeft,
        srcTop: rTop,
        srcWidth: rW,
        srcHeight: rH,
        dstLeft: rLeft + totalDx,
        dstTop: rTop + totalDy,
        scale: 1,
        zIndex: dragged ? 18 : 16,
      });
    } else if (hasStyleOrContentChange || hasMove) {
      const fontPx = Math.max(8, curSize * scaleY);
      const { lineCount, maxChars } = measureMultiline(curText);
      const estW = Math.max(rW, maxChars * fontPx * 0.62 + 8);
      const boxLeft =
        curAlign === "center"
          ? rLeft + totalDx + (rW - estW) * 0.5
          : curAlign === "right"
            ? rLeft + totalDx + (rW - estW)
            : rLeft + totalDx;
      optimisticTexts.push({
        key: `ttxt_${t.id}`,
        left: boxLeft,
        top: rTop + totalDy,
        width: estW,
        height: Math.max(rH, lineCount * fontPx * 1.25 + 4),
        text: curText,
        fontSizePx: fontPx,
        bold: curBold,
        italic: curItalic,
        color: curColor,
        align: curAlign,
        angle: t.angle,
      });
    }
  }

  for (const op of addedOps) {
    const item: SelectionItem = { kind: "added", id: op.id };
    const isInline = inlineEditTarget?.kind === "added" && inlineEditTarget.id === op.id;
    const rOp = renderedOpById.get(op.id);
    const dragged = isItemDragged(item);
    const dragDx = dragged && activeDrag ? activeDrag.dxPx : 0;
    const dragDy = dragged && activeDrag ? activeDrag.dyPx : 0;

    const rAdded = rOp?.kind === "add_text" ? rOp : null;
    const { lineCount, maxChars } = measureMultiline(op.text);
    const estW = Math.max(40, maxChars * op.fontSize * 0.64 * scaleX + 10);
    const estH = Math.max(16, lineCount * op.fontSize * 1.25 * scaleY + 4);
    const alignOff = op.align === "center" ? -estW * 0.5 : op.align === "right" ? -estW : 0;
    const dstLeft = op.x * scaleX + alignOff + dragDx;
    const dstTop = (op.y - op.fontSize) * scaleY + dragDy;

    const changed =
      !rAdded ||
      rAdded.text !== op.text ||
      Math.abs(rAdded.x - op.x) > 0.1 ||
      Math.abs(rAdded.y - op.y) > 0.1 ||
      Math.abs(rAdded.fontSize - op.fontSize) > 0.1 ||
      rAdded.bold !== op.bold ||
      rAdded.italic !== op.italic ||
      rAdded.color !== op.color ||
      (rAdded.align ?? "left") !== (op.align ?? "left") ||
      Math.abs(dragDx) > 0.75 ||
      Math.abs(dragDy) > 0.75;

    if (!changed) continue;

    if (rAdded) {
      const rMeas = measureMultiline(rAdded.text);
      const rW = Math.max(40, rMeas.maxChars * rAdded.fontSize * 0.64 * scaleX + 12);
      const rH = Math.max(16, rMeas.lineCount * rAdded.fontSize * 1.3 * scaleY + 4);
      const rAlignOff = rAdded.align === "center" ? -rW * 0.5 : rAdded.align === "right" ? -rW : 0;
      optimisticMasks.push({
        key: `amask_${op.id}`,
        left: rAdded.x * scaleX + rAlignOff - 2,
        top: (rAdded.y - rAdded.fontSize) * scaleY - 2,
        width: rW + 4,
        height: rH + 4,
        bg: "#ffffff",
      });
    }

    if (!isInline) {
      optimisticTexts.push({
        key: `atxt_${op.id}`,
        left: dstLeft,
        top: dstTop,
        width: estW,
        height: estH,
        text: op.text,
        fontSizePx: Math.max(8, op.fontSize * scaleY),
        bold: op.bold,
        italic: op.italic,
        color: op.color,
        align: op.align ?? "left",
        angle: op.angle ?? 0,
      });
    }
  }

  // Live 60 FPS moving pixel cutouts for inserted vector shapes (Arrow, Box, Line)
  for (const op of addedShapeOps) {
    const item: SelectionItem = { kind: "shape", id: op.id };
    const rOp = renderedOpById.get(op.id);
    if (!rOp || rOp.kind !== "add_shape") continue;
    const dragged = isItemDragged(item);
    const dragDx = dragged && activeDrag ? activeDrag.dxPx : 0;
    const dragDy = dragged && activeDrag ? activeDrag.dyPx : 0;
    const pad = Math.max(8, op.strokeWidth * scaleX * 3);
    const rLeft = Math.min(rOp.x0, rOp.x1) * scaleX - pad;
    const rTop = Math.min(rOp.y0, rOp.y1) * scaleY - pad;
    const rW = Math.max(12, Math.abs(rOp.x1 - rOp.x0) * scaleX + pad * 2);
    const rH = Math.max(12, Math.abs(rOp.y1 - rOp.y0) * scaleY + pad * 2);
    const pendingDx = (Math.min(op.x0, op.x1) - Math.min(rOp.x0, rOp.x1)) * scaleX;
    const pendingDy = (Math.min(op.y0, op.y1) - Math.min(rOp.y0, rOp.y1)) * scaleY;
    const totalDx = pendingDx + dragDx;
    const totalDy = pendingDy + dragDy;
    if (Math.abs(totalDx) <= 0.75 && Math.abs(totalDy) <= 0.75) continue;
    optimisticMasks.push({ key: `smask_${op.id}`, left: rLeft, top: rTop, width: rW, height: rH, bg: "#ffffff" });
    optimisticCutouts.push({
      key: `scut_${op.id}`,
      srcLeft: rLeft,
      srcTop: rTop,
      srcWidth: rW,
      srcHeight: rH,
      dstLeft: rLeft + totalDx,
      dstTop: rTop + totalDy,
      scale: 1,
      zIndex: dragged ? 18 : 16,
    });
  }

  // Live 60 FPS moving pixel cutouts for inserted workspace images
  for (const op of addedImageOps) {
    const item: SelectionItem = { kind: "image", id: op.id };
    const rOp = renderedOpById.get(op.id);
    if (!rOp || rOp.kind !== "add_image") continue;
    const dragged = isItemDragged(item);
    const dragDx = dragged && activeDrag ? activeDrag.dxPx : 0;
    const dragDy = dragged && activeDrag ? activeDrag.dyPx : 0;
    const rLeft = rOp.x * scaleX;
    const rTop = rOp.y * scaleY;
    const rW = Math.max(8, rOp.width * scaleX);
    const rH = Math.max(8, rOp.height * scaleY);
    const pendingDx = (op.x - rOp.x) * scaleX;
    const pendingDy = (op.y - rOp.y) * scaleY;
    const totalDx = pendingDx + dragDx;
    const totalDy = pendingDy + dragDy;
    const hasResize = Math.abs(op.width - rOp.width) > 0.5 || Math.abs(op.height - rOp.height) > 0.5;
    if (Math.abs(totalDx) <= 0.75 && Math.abs(totalDy) <= 0.75 && !hasResize) continue;
    optimisticMasks.push({ key: `imask_${op.id}`, left: rLeft - 1, top: rTop - 1, width: rW + 2, height: rH + 2, bg: "#ffffff" });
    optimisticCutouts.push({
      key: `icut_${op.id}`,
      srcLeft: rLeft,
      srcTop: rTop,
      srcWidth: rW,
      srcHeight: rH,
      dstLeft: rLeft + totalDx,
      dstTop: rTop + totalDy,
      scale: op.width / Math.max(1, rOp.width),
      zIndex: dragged ? 18 : 16,
    });
  }

  const minHitW = isTouch ? 28 : 16;
  const minHitH = isTouch ? 24 : 14;

  return (
    <View
      ref={canvasNodeRef}
      style={{
        width: displayWidth,
        height: displayHeight,
        backgroundColor: "#ffffff",
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        overflow: "hidden",
        position: "relative",
      }}
      {...(Platform.OS === "web" ? {} : canvasPan.panHandlers)}
    >
      {/* Crisp vector-rendered PDF/SVG image */}
      <View pointerEvents="none" style={{ width: displayWidth, height: displayHeight }}>
        <Image source={imageSource} resizeMode="stretch" style={{ width: displayWidth, height: displayHeight }} />
      </View>

      {/* Instant 0ms Optimistic Visual Layer: masks old positions & glides actual text/shapes at 60 FPS! */}
      {optimisticMasks.map((m) => (
        <View
          key={m.key}
          pointerEvents="none"
          style={{
            position: "absolute",
            left: m.left,
            top: m.top,
            width: m.width,
            height: m.height,
            backgroundColor: m.bg,
            zIndex: 10,
          }}
        />
      ))}

      {optimisticRecolors.map((r) => (
        <View
          key={r.key}
          pointerEvents="none"
          style={{
            position: "absolute",
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
            backgroundColor: r.fill,
            borderWidth: r.stroke ? 1 : 0,
            borderColor: r.stroke ?? "transparent",
            zIndex: 14,
          }}
        />
      ))}

      {optimisticCutouts.map((c) => (
        <PixelCutout
          key={c.key}
          imageSource={imageSource}
          displayWidth={displayWidth}
          displayHeight={displayHeight}
          srcLeft={c.srcLeft}
          srcTop={c.srcTop}
          srcWidth={c.srcWidth}
          srcHeight={c.srcHeight}
          dstLeft={c.dstLeft}
          dstTop={c.dstTop}
          scale={c.scale}
          zIndex={c.zIndex}
        />
      ))}

      {optimisticTexts.map((ot) => (
        <View
          key={ot.key}
          pointerEvents="none"
          style={{
            position: "absolute",
            left: ot.left,
            top: ot.top,
            width: ot.width,
            minHeight: ot.height,
            justifyContent: "center",
            zIndex: 17,
            ...(Math.abs(ot.angle) > 0.5 ? { transform: [{ rotate: `${-ot.angle}deg` }] } : {}),
          }}
        >
          <Text
            style={{
              color: ot.color,
              fontSize: ot.fontSizePx,
              lineHeight: ot.fontSizePx * 1.25,
              fontWeight: ot.bold ? "700" : "400",
              fontStyle: ot.italic ? "italic" : "normal",
              textAlign: ot.align,
            }}
          >
            {ot.text}
          </Text>
        </View>
      ))}

      {/* Interactive Hitboxes Layer (passes through while marquee/comment/draw/compare is active) */}
      <View
        pointerEvents={marquee !== null || commentMode || Boolean(drawTool) || compareMode ? "none" : "box-none"}
        style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, zIndex: 20 }}
      >
        {/* Non-text Graphic Elements: Legends, Bars, Shapes, Brackets, Error Bars, Axis Lines, Images, & Selected Curves */}
        {allRegions.map((reg) => {
          const item: SelectionItem = { kind: "region", id: reg.id };
          const op = opById.get(reg.id);
          const isSelected = selectedKeys.has(selectionKey(item));
          const isMoved = op?.kind === "move_region";
          const isDeleted = op?.kind === "delete_region";

          if (reg.elementType === "curve" && !isSelected && !isMoved && !isDeleted) {
            return null;
          }

          const curDx = isMoved ? op.dx : 0;
          const curDy = isMoved ? op.dy : 0;
          const curScale = isMoved && op.scale ? op.scale : 1;

          const cx = ((reg.bbox[0] + reg.bbox[2]) * 0.5 + curDx) * scaleX;
          const cy = ((reg.bbox[1] + reg.bbox[3]) * 0.5 + curDy) * scaleY;
          const rawW = (reg.bbox[2] - reg.bbox[0]) * scaleX * curScale;
          const rawH = (reg.bbox[3] - reg.bbox[1]) * scaleY * curScale;
          const width = Math.max(isTouch ? 24 : 12, rawW);
          const height = Math.max(isTouch ? 24 : 12, rawH);
          const left = cx - width * 0.5;
          const top = cy - height * 0.5;
          const marqueeHit = inMarqueePx(left, top, width, height);

          const isSmallShape =
            reg.elementType === "bar" ||
            reg.elementType === "error_bar" ||
            reg.elementType === "bracket" ||
            reg.elementType === "axis";
          const baseZ = isSmallShape ? 16 : 8;

          const borderColor =
            isSelected || marqueeHit
              ? "#0d9488"
              : isDeleted
                ? "rgba(220, 38, 38, 0.78)"
                : isMoved
                  ? "rgba(13, 148, 136, 0.9)"
                  : showOutlines
                    ? shapeOutlineColor(reg.elementType)
                    : "transparent";

          const bgColor =
            isSelected || marqueeHit
              ? "rgba(13, 148, 136, 0.14)"
              : isDeleted
                ? "rgba(220, 38, 38, 0.10)"
                : isMoved
                  ? "rgba(13, 148, 136, 0.08)"
                  : "transparent";

          const draggedExternally =
            activeDrag !== null && selectionKey(activeDrag.leadItem) !== selectionKey(item) && isItemDragged(item);

          return (
            <DraggableHitbox
              key={reg.id}
              left={left}
              top={top}
              width={width}
              height={height}
              zIndex={isSelected ? 52 : baseZ}
              borderWidth={isSelected || marqueeHit ? 2 : showOutlines || isMoved || isDeleted ? 1.5 : 0}
              borderStyle={isSelected ? "solid" : "dashed"}
              borderColor={borderColor}
              backgroundColor={bgColor}
              borderRadius={3}
              draggable={!isDeleted}
              isTouch={isTouch}
              scaleX={scaleX}
              scaleY={scaleY}
              externalDragDx={draggedExternally && activeDrag ? activeDrag.dxPx : 0}
              externalDragDy={draggedExternally && activeDrag ? activeDrag.dyPx : 0}
              badgeText={isDeleted ? `Deleted ${reg.elementType}` : isSelected && selections.length === 1 ? reg.elementType : undefined}
              badgeColor={isDeleted ? "#dc2626" : "#0d9488"}
              onTap={(shift) => onSelectItem(item, shift)}
              onDragStart={() => {
                hitboxDraggingRef.current = true;
                setMarquee(null);
                onDragActiveChange?.(true);
              }}
              onDragProgress={(dxPx, dyPx, altKey) => handleProgress(item, dxPx, dyPx, altKey)}
              onDragEnd={(dxPt, dyPt) => {
                hitboxDraggingRef.current = false;
                setActiveDrag(null);
                  setSnapGuides([]);
                onDragActiveChange?.(false);
                if (dxPt !== 0 || dyPt !== 0) {
                  onMoveItemOrGroup(item, dxPt, dyPt);
                }
              }}
            />
          );
        })}

        {/* Text Labels & Headings */}
        {texts.map((t) => {
          const item: SelectionItem = { kind: "text", id: t.id };
          const op = opById.get(t.id);
          const isSelected = selectedKeys.has(selectionKey(item));
          const isDeleted = op?.kind === "delete_text";
          const isEdited = op?.kind === "edit_text";

          const curDx = isEdited ? op.dx : 0;
          const curDy = isEdited ? op.dy : 0;

          const pad = 2;
          const rawLeft = (t.bbox[0] + curDx) * scaleX - pad;
          const rawTop = (t.bbox[1] + curDy) * scaleY - pad;
          const rawW = (t.bbox[2] - t.bbox[0]) * scaleX + pad * 2;
          const rawH = (t.bbox[3] - t.bbox[1]) * scaleY + pad * 2;
          const width = Math.max(minHitW, rawW);
          const height = Math.max(minHitH, rawH);
          const left = rawLeft - (width - rawW) * 0.5;
          const top = rawTop - (height - rawH) * 0.5;
          const marqueeHit = inMarqueePx(left, top, width, height);

          const isHeading = t.role === "heading" || t.role === "panel_label";
          const borderColor =
            isSelected || marqueeHit
              ? "#2563eb"
              : isDeleted
                ? "rgba(220, 38, 38, 0.75)"
                : isEdited
                  ? "rgba(217, 119, 6, 0.85)"
                  : showOutlines
                    ? isHeading
                      ? "rgba(37, 99, 235, 0.5)"
                      : "rgba(100, 116, 139, 0.30)"
                    : "transparent";

          const bgColor =
            isSelected || marqueeHit
              ? "rgba(37, 99, 235, 0.14)"
              : isDeleted
                ? "rgba(220, 38, 38, 0.12)"
                : isEdited
                  ? "rgba(245, 158, 11, 0.12)"
                  : "transparent";

          const isInlineEditing = inlineEditTarget?.kind === "text" && inlineEditTarget.id === t.id;
          if (isInlineEditing) {
            const curText = isEdited ? op.newText : t.text;
            const curFontSize = isEdited ? op.fontSize : t.fontSize;
            const curBold = isEdited ? op.bold : t.bold;
            const curItalic = isEdited ? op.italic : t.italic;
            const curColor = isEdited ? op.color : t.color;
            const curAlign = isEdited ? (op.align ?? "left") : "left";
            const fontPx = Math.max(10, Math.round(curFontSize * scaleY));
            const lineH = Math.round(fontPx * 1.28);
            const { lineCount, maxChars } = measureMultiline(curText);
            const isParagraphBox = height > lineH * 1.5;
            const isMonoFont = /mono|cour|consol|code|menlo|fira|cascadia/i.test(t.fontName || "");
            const estTextPx = isParagraphBox ? width + 14 : Math.max(width + 16, maxChars * fontPx * 0.65 + 24);
            const boxWidth = Math.min(displayWidth - 8, estTextPx);
            const boxLeft =
              curAlign === "center"
                ? clamp(left + width * 0.5 - boxWidth * 0.5, 4, Math.max(4, displayWidth - boxWidth - 4))
                : curAlign === "right"
                  ? clamp(left + width - boxWidth, 4, Math.max(4, displayWidth - boxWidth - 4))
                  : clamp(left - 2, 4, Math.max(4, displayWidth - boxWidth - 4));
            const wrappedLines = isParagraphBox
              ? Math.max(lineCount, Math.ceil((curText.length * fontPx * 0.56) / Math.max(40, boxWidth - 10)))
              : lineCount;
            const boxHeight = Math.max(height + 6, wrappedLines * lineH + 10);

            return (
              <View
                key={`inline_${t.id}`}
                ref={(node) => markWebHitbox(node, "inline")}
                testID="pdf-inline-input"
                style={{
                  position: "absolute",
                  left: boxLeft,
                  top: Math.max(2, top - 3),
                  width: boxWidth,
                  minHeight: boxHeight,
                  backgroundColor: t.bgColor || "#ffffff",
                  borderWidth: 2,
                  borderColor: "#2563eb",
                  borderRadius: 4,
                  zIndex: 95,
                  justifyContent: "center",
                }}
              >
                <TextInput
                  autoFocus
                  multiline
                  selectTextOnFocus
                  value={curText}
                  onChangeText={(val) => onInlineTextChange({ kind: "text", id: t.id }, val)}
                  onBlur={onFinishInlineEdit}
                  onKeyPress={(e) => handleInlineKeyPress(e as never, onFinishInlineEdit)}
                  style={{
                    color: curColor,
                    fontSize: fontPx,
                    lineHeight: lineH,
                    fontWeight: curBold ? "700" : "400",
                    fontStyle: curItalic ? "italic" : "normal",
                    ...(isMonoFont ? { fontFamily: "monospace" } : {}),
                    textAlign: curAlign,
                    paddingHorizontal: 4,
                    paddingVertical: 2,
                    minHeight: boxHeight - 4,
                  }}
                />
              </View>
            );
          }

          const draggedExternally =
            activeDrag !== null && selectionKey(activeDrag.leadItem) !== selectionKey(item) && isItemDragged(item);

          return (
            <DraggableHitbox
              key={t.id}
              left={left}
              top={top}
              width={width}
              height={height}
              zIndex={isSelected ? 54 : isDeleted || isEdited ? 28 : 20}
              borderWidth={isSelected || marqueeHit ? 2 : showOutlines || isDeleted || isEdited ? 1 : 0}
              borderStyle={isSelected ? "solid" : "dashed"}
              borderColor={borderColor}
              backgroundColor={bgColor}
              borderRadius={2}
              draggable={!isDeleted}
              isTouch={isTouch}
              scaleX={scaleX}
              scaleY={scaleY}
              externalDragDx={draggedExternally && activeDrag ? activeDrag.dxPx : 0}
              externalDragDy={draggedExternally && activeDrag ? activeDrag.dyPx : 0}
              badgeColor="#2563eb"
              onTap={(shift) => onSelectItem(item, shift)}
              onDoubleTap={!isDeleted ? () => onStartInlineEdit({ kind: "text", id: t.id }) : undefined}
              onDragStart={() => {
                hitboxDraggingRef.current = true;
                setMarquee(null);
                onDragActiveChange?.(true);
              }}
              onDragProgress={(dxPx, dyPx, altKey) => handleProgress(item, dxPx, dyPx, altKey)}
              onDragEnd={(dxPt, dyPt) => {
                hitboxDraggingRef.current = false;
                setActiveDrag(null);
                  setSnapGuides([]);
                onDragActiveChange?.(false);
                if (dxPt !== 0 || dyPt !== 0) {
                  onMoveItemOrGroup(item, dxPt, dyPt);
                }
              }}
            />
          );
        })}

        {/* Newly added text labels */}
        {addedOps.map((op) => {
          const item: SelectionItem = { kind: "added", id: op.id };
          const isSelected = selectedKeys.has(selectionKey(item));
          const { lineCount, maxChars } = measureMultiline(op.text);
          const estW = Math.max(40, maxChars * op.fontSize * 0.62 * scaleX + 10);
          const estH = Math.max(isTouch ? 24 : 18, lineCount * op.fontSize * 1.25 * scaleY + 6);
          const alignOffset = op.align === "center" ? -estW * 0.5 : op.align === "right" ? -estW : 0;
          const left = op.x * scaleX + alignOffset - 3;
          const top = (op.y - op.fontSize) * scaleY - 2;
          const marqueeHit = inMarqueePx(left, top, estW, estH);

          const isInlineEditing = inlineEditTarget?.kind === "added" && inlineEditTarget.id === op.id;
          if (isInlineEditing) {
            const fontPx = Math.max(11, Math.round(op.fontSize * scaleY));
            const lineH = Math.round(fontPx * 1.25);
            const boxWidth = Math.min(displayWidth - 8, Math.max(110, maxChars * fontPx * 0.68 + 28));
            const boxHeight = Math.max(24, lineCount * lineH + 10);
            const alignOff = op.align === "center" ? -boxWidth * 0.5 : op.align === "right" ? -boxWidth : 0;
            const boxLeft = clamp(op.x * scaleX + alignOff - 3, 4, Math.max(4, displayWidth - boxWidth - 4));

            return (
              <View
                key={`inline_${op.id}`}
                ref={(node) => markWebHitbox(node, "inline")}
                testID="pdf-inline-input"
                style={{
                  position: "absolute",
                  left: boxLeft,
                  top: Math.max(2, top - 3),
                  width: boxWidth,
                  minHeight: boxHeight,
                  backgroundColor: "#ffffff",
                  borderWidth: 2,
                  borderColor: "#7c3aed",
                  borderRadius: 4,
                  zIndex: 96,
                  justifyContent: "center",
                }}
              >
                <TextInput
                  autoFocus
                  multiline
                  selectTextOnFocus
                  value={op.text}
                  onChangeText={(val) => onInlineTextChange({ kind: "added", id: op.id }, val)}
                  onBlur={onFinishInlineEdit}
                  onKeyPress={(e) => handleInlineKeyPress(e as never, onFinishInlineEdit)}
                  style={{
                    color: op.color,
                    fontSize: fontPx,
                    lineHeight: lineH,
                    fontWeight: op.bold ? "700" : "400",
                    fontStyle: op.italic ? "italic" : "normal",
                    textAlign: op.align ?? "left",
                    paddingHorizontal: 4,
                    paddingVertical: 2,
                    minHeight: boxHeight - 4,
                  }}
                />
              </View>
            );
          }

          const draggedExternally =
            activeDrag !== null && selectionKey(activeDrag.leadItem) !== selectionKey(item) && isItemDragged(item);

          return (
            <DraggableHitbox
              key={op.id}
              left={left}
              top={top}
              width={estW}
              height={estH}
              zIndex={isSelected ? 58 : 34}
              borderWidth={isSelected || marqueeHit ? 2 : 1}
              borderStyle={isSelected ? "solid" : "dashed"}
              borderColor={isSelected || marqueeHit ? "#7c3aed" : "rgba(124, 58, 237, 0.72)"}
              backgroundColor={isSelected || marqueeHit ? "rgba(124, 58, 237, 0.14)" : "rgba(124, 58, 237, 0.06)"}
              borderRadius={3}
              draggable
              isTouch={isTouch}
              scaleX={scaleX}
              scaleY={scaleY}
              externalDragDx={draggedExternally && activeDrag ? activeDrag.dxPx : 0}
              externalDragDy={draggedExternally && activeDrag ? activeDrag.dyPx : 0}
              badgeColor="#7c3aed"
              onTap={(shift) => onSelectItem(item, shift)}
              onDoubleTap={() => onStartInlineEdit({ kind: "added", id: op.id })}
              onDragStart={() => {
                hitboxDraggingRef.current = true;
                setMarquee(null);
                onDragActiveChange?.(true);
              }}
              onDragProgress={(dxPx, dyPx, altKey) => handleProgress(item, dxPx, dyPx, altKey)}
              onDragEnd={(dxPt, dyPt) => {
                hitboxDraggingRef.current = false;
                setActiveDrag(null);
                  setSnapGuides([]);
                onDragActiveChange?.(false);
                if (dxPt !== 0 || dyPt !== 0) {
                  onMoveItemOrGroup(item, dxPt, dyPt);
                }
              }}
            />
          );
        })}

        {/* Inserted Vector Shapes (Arrows, Boxes, Lines) */}
        {addedShapeOps.map((op) => {
          const item: SelectionItem = { kind: "shape", id: op.id };
          const isSelected = selectedKeys.has(selectionKey(item));
          const x0 = Math.min(op.x0, op.x1) * scaleX;
          const y0 = Math.min(op.y0, op.y1) * scaleY;
          const w = Math.max(isTouch ? 24 : 14, Math.abs(op.x1 - op.x0) * scaleX);
          const h = Math.max(isTouch ? 24 : 14, Math.abs(op.y1 - op.y0) * scaleY);
          const pad = 4;
          const left = x0 - pad;
          const top = y0 - pad;
          const width = w + pad * 2;
          const height = h + pad * 2;
          const marqueeHit = inMarqueePx(left, top, width, height);
          const draggedExternally =
            activeDrag !== null && selectionKey(activeDrag.leadItem) !== selectionKey(item) && isItemDragged(item);
          return (
            <DraggableHitbox
              key={op.id}
              left={left}
              top={top}
              width={width}
              height={height}
              zIndex={isSelected ? 59 : 36}
              borderWidth={isSelected || marqueeHit ? 2 : 1}
              borderStyle={isSelected ? "solid" : "dashed"}
              borderColor={isSelected || marqueeHit ? "#0284c7" : "rgba(2, 132, 199, 0.55)"}
              backgroundColor={isSelected || marqueeHit ? "rgba(2, 132, 199, 0.12)" : "transparent"}
              borderRadius={3}
              draggable
              isTouch={isTouch}
              scaleX={scaleX}
              scaleY={scaleY}
              externalDragDx={draggedExternally && activeDrag ? activeDrag.dxPx : 0}
              externalDragDy={draggedExternally && activeDrag ? activeDrag.dyPx : 0}
              badgeText={isSelected ? op.shapeType : undefined}
              badgeColor="#0284c7"
              onTap={(shift) => onSelectItem(item, shift)}
              onDragStart={() => {
                hitboxDraggingRef.current = true;
                setMarquee(null);
                onDragActiveChange?.(true);
              }}
              onDragProgress={(dxPx, dyPx, altKey) => handleProgress(item, dxPx, dyPx, altKey)}
              onDragEnd={(dxPt, dyPt) => {
                hitboxDraggingRef.current = false;
                setActiveDrag(null);
                setSnapGuides([]);
                onDragActiveChange?.(false);
                if (dxPt !== 0 || dyPt !== 0) {
                  onMoveItemOrGroup(item, dxPt, dyPt);
                }
              }}
            />
          );
        })}

        {/* Inserted Workspace Images (PNG/JPG/SVG) */}
        {addedImageOps.map((op) => {
          const item: SelectionItem = { kind: "image", id: op.id };
          const isSelected = selectedKeys.has(selectionKey(item));
          const left = op.x * scaleX;
          const top = op.y * scaleY;
          const width = Math.max(16, op.width * scaleX);
          const height = Math.max(16, op.height * scaleY);
          const marqueeHit = inMarqueePx(left, top, width, height);
          const draggedExternally =
            activeDrag !== null && selectionKey(activeDrag.leadItem) !== selectionKey(item) && isItemDragged(item);
          return (
            <DraggableHitbox
              key={op.id}
              left={left}
              top={top}
              width={width}
              height={height}
              zIndex={isSelected ? 60 : 37}
              borderWidth={isSelected || marqueeHit ? 2 : 1}
              borderStyle={isSelected ? "solid" : "dashed"}
              borderColor={isSelected || marqueeHit ? "#0ea5e9" : "rgba(14, 165, 233, 0.55)"}
              backgroundColor={isSelected || marqueeHit ? "rgba(14, 165, 233, 0.10)" : "transparent"}
              borderRadius={3}
              draggable
              isTouch={isTouch}
              scaleX={scaleX}
              scaleY={scaleY}
              externalDragDx={draggedExternally && activeDrag ? activeDrag.dxPx : 0}
              externalDragDy={draggedExternally && activeDrag ? activeDrag.dyPx : 0}
              badgeText={isSelected ? "image" : undefined}
              badgeColor="#0ea5e9"
              onTap={(shift) => onSelectItem(item, shift)}
              onDragStart={() => {
                hitboxDraggingRef.current = true;
                setMarquee(null);
                onDragActiveChange?.(true);
              }}
              onDragProgress={(dxPx, dyPx, altKey) => handleProgress(item, dxPx, dyPx, altKey)}
              onDragEnd={(dxPt, dyPt) => {
                hitboxDraggingRef.current = false;
                setActiveDrag(null);
                setSnapGuides([]);
                onDragActiveChange?.(false);
                if (dxPt !== 0 || dyPt !== 0) {
                  onMoveItemOrGroup(item, dxPt, dyPt);
                }
              }}
            />
          );
        })}

        {/* Numbered Agent Comment Pins (never printed into saved PDF; visible on canvas & agent sync PNG!) */}
        {commentOps.map((op, idx) => {
          const item: SelectionItem = { kind: "comment", id: op.id };
          const pinNum = idx + 1;
          const isSelected = selectedKeys.has(selectionKey(item));
          const isInlineEditing = inlineEditTarget?.kind === "comment" && inlineEditTarget.id === op.id;
          const pinSize = isTouch ? 28 : 24;
          const pinLeft = op.x * scaleX - pinSize * 0.5;
          const pinTop = op.y * scaleY - pinSize * 0.5;
          const marqueeHit = inMarqueePx(pinLeft, pinTop, pinSize, pinSize);
          const draggedExternally =
            activeDrag !== null && selectionKey(activeDrag.leadItem) !== selectionKey(item) && isItemDragged(item);

          const cmtDragged = isItemDragged(item);
          const cmtDxPx = cmtDragged && activeDrag ? activeDrag.dxPx : 0;
          const cmtDyPx = cmtDragged && activeDrag ? activeDrag.dyPx : 0;

          const targetBox = op.bbox ? (
            <View
              pointerEvents="none"
              style={{
                position: "absolute",
                left: op.bbox[0] * scaleX + cmtDxPx,
                top: op.bbox[1] * scaleY + cmtDyPx,
                width: Math.max(4, (op.bbox[2] - op.bbox[0]) * scaleX),
                height: Math.max(4, (op.bbox[3] - op.bbox[1]) * scaleY),
                borderWidth: isSelected ? 2 : 1.5,
                borderStyle: "dashed",
                borderColor: "#f59e0b",
                backgroundColor: isSelected ? "rgba(245, 158, 11, 0.12)" : "rgba(245, 158, 11, 0.05)",
                borderRadius: 3,
                zIndex: 55,
              }}
            />
          ) : null;

          const bubbleWidth = Math.min(240, Math.max(150, displayWidth - 24));
          const bubbleLeft = clamp(
            pinLeft + pinSize + 6 + bubbleWidth > displayWidth ? pinLeft - bubbleWidth - 6 : pinLeft + pinSize + 6,
            6,
            Math.max(6, displayWidth - bubbleWidth - 6),
          );
          const bubbleTop = clamp(pinTop - 2, 6, Math.max(6, displayHeight - 68));

          return (
            <View key={op.id} pointerEvents="box-none" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, zIndex: isSelected || isInlineEditing ? 92 : 62 }}>
              {targetBox}
              <DraggableHitbox
                left={pinLeft}
                top={pinTop}
                width={pinSize}
                height={pinSize}
                zIndex={isSelected ? 75 : 64}
                borderWidth={isSelected || marqueeHit ? 2 : 1.5}
                borderStyle="solid"
                borderColor={isSelected || marqueeHit ? "#ffffff" : "#b45309"}
                backgroundColor="#f59e0b"
                borderRadius={pinSize * 0.5}
                draggable
                isTouch={isTouch}
                scaleX={scaleX}
                scaleY={scaleY}
                externalDragDx={draggedExternally && activeDrag ? activeDrag.dxPx : 0}
                externalDragDy={draggedExternally && activeDrag ? activeDrag.dyPx : 0}
                badgeColor="#d97706"
                onTap={(shift) => onSelectItem(item, shift)}
                onDoubleTap={() => onStartInlineEdit({ kind: "comment", id: op.id })}
                onDragStart={() => {
                  hitboxDraggingRef.current = true;
                  setMarquee(null);
                  onDragActiveChange?.(true);
                }}
                onDragProgress={(dxPx, dyPx, altKey) => handleProgress(item, dxPx, dyPx, altKey)}
                onDragEnd={(dxPt, dyPt) => {
                  hitboxDraggingRef.current = false;
                  setActiveDrag(null);
                  setSnapGuides([]);
                  onDragActiveChange?.(false);
                  if (dxPt !== 0 || dyPt !== 0) {
                    onMoveItemOrGroup(item, dxPt, dyPt);
                  }
                }}
              >
                <Text style={{ color: "#ffffff", fontSize: 12, fontWeight: "800" }}>{pinNum}</Text>
              </DraggableHitbox>

              {isInlineEditing ? (
                <View
                  ref={(node) => markWebHitbox(node, "inline")}
                  testID="pdf-inline-input"
                  style={{
                    position: "absolute",
                    left: bubbleLeft,
                    top: bubbleTop,
                    width: bubbleWidth,
                    backgroundColor: "#fffbeb",
                    borderWidth: 2,
                    borderColor: "#f59e0b",
                    borderRadius: 6,
                    padding: 6,
                    zIndex: 98,
                    gap: 4,
                  }}
                >
                  <Text style={{ color: "#92400e", fontSize: 10, fontWeight: "700" }}>
                    Agent Comment #{pinNum}{op.targetLabel ? ` · ${op.targetLabel.slice(0, 22)}` : ""}
                  </Text>
                  <TextInput
                    autoFocus
                    multiline
                    selectTextOnFocus
                    placeholder="Tell the agent what to change here…"
                    placeholderTextColor="#b45309"
                    value={op.text}
                    onChangeText={(val) => onInlineTextChange({ kind: "comment", id: op.id }, val)}
                    onBlur={onFinishInlineEdit}
                    onKeyPress={(e) => handleInlineKeyPress(e as never, onFinishInlineEdit)}
                    style={{
                      color: "#1f2937",
                      fontSize: 12,
                      lineHeight: 16,
                      minHeight: 38,
                      paddingHorizontal: 4,
                      paddingVertical: 2,
                    }}
                  />
                </View>
              ) : isSelected ? (
                <View
                  pointerEvents="none"
                  style={{
                    position: "absolute",
                    left: bubbleLeft,
                    top: bubbleTop,
                    maxWidth: bubbleWidth,
                    backgroundColor: "#fffbeb",
                    borderWidth: 1.5,
                    borderColor: "#f59e0b",
                    borderRadius: 6,
                    paddingHorizontal: 8,
                    paddingVertical: 5,
                    zIndex: 90,
                  }}
                >
                  <Text style={{ color: "#92400e", fontSize: 10, fontWeight: "700" }}>
                    Pin #{pinNum} (double-click to edit)
                  </Text>
                  <Text style={{ color: "#1f2937", fontSize: 11, lineHeight: 15 }}>
                    {op.text || "Empty comment"}
                  </Text>
                </View>
              ) : null}
            </View>
          );
        })}
      </View>

      {/* Live Magnetic Smart Snap Alignment Guides (cyan = page center, magenta = element edge/center) */}
      {snapGuides.map((g, idx) =>
        g.orientation === "v" ? (
          <View
            key={`sg_v_${idx}`}
            pointerEvents="none"
            style={{
              position: "absolute",
              left: g.posPt * scaleX,
              top: Math.max(0, g.startPt * scaleY),
              width: 1,
              height: Math.max(8, (g.endPt - g.startPt) * scaleY),
              backgroundColor: g.isPageCenter ? "#06b6d4" : "#ec4899",
              zIndex: 82,
            }}
          />
        ) : (
          <View
            key={`sg_h_${idx}`}
            pointerEvents="none"
            style={{
              position: "absolute",
              left: Math.max(0, g.startPt * scaleX),
              top: g.posPt * scaleY,
              width: Math.max(8, (g.endPt - g.startPt) * scaleX),
              height: 1,
              backgroundColor: g.isPageCenter ? "#06b6d4" : "#ec4899",
              zIndex: 82,
            }}
          />
        ),
      )}

      {/* Unified Comment Mode (click -> Pin, drag -> Area Comment Box) & Vector Draw Tool (Arrow / Box / Line) */}
      {((commentMode && onAddCommentAt) || (drawTool && onAddShape)) && (
        <View
          ref={(node) => setWebCursor(node, "crosshair")}
          {...overlayDrawPan.panHandlers}
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            backgroundColor: commentMode ? "rgba(245, 158, 11, 0.05)" : "rgba(2, 132, 199, 0.04)",
            zIndex: 86,
          }}
        >
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              top: 8,
              alignSelf: "center",
              backgroundColor: commentMode ? "#d97706" : "#0284c7",
              paddingHorizontal: 10,
              paddingVertical: 4,
              borderRadius: 999,
            }}
          >
            <Text style={{ color: "#ffffff", fontSize: 11, fontWeight: "700" }}>
              {commentMode
                ? "Click to drop a Comment Pin — or drag a box to highlight an area (Esc to cancel)"
                : `Drag on the PDF to draw ${drawTool === "arrow" ? "an arrow" : drawTool === "rect" ? "a box" : "a line"} (Esc to cancel)`}
            </Text>
          </View>

          {drawDraft && Math.hypot(drawDraft.x1 - drawDraft.x0, drawDraft.y1 - drawDraft.y0) >= 6 && (
            commentMode || drawTool === "rect" ? (
              <View
                pointerEvents="none"
                style={{
                  position: "absolute",
                  left: Math.min(drawDraft.x0, drawDraft.x1),
                  top: Math.min(drawDraft.y0, drawDraft.y1),
                  width: Math.abs(drawDraft.x1 - drawDraft.x0),
                  height: Math.abs(drawDraft.y1 - drawDraft.y0),
                  borderWidth: 2,
                  borderStyle: commentMode ? "dashed" : "solid",
                  borderColor: commentMode ? "#f59e0b" : "#0284c7",
                  backgroundColor: commentMode ? "rgba(245, 158, 11, 0.14)" : "rgba(2, 132, 199, 0.08)",
                  borderRadius: 3,
                }}
              />
            ) : (
              (() => {
                const dx = drawDraft.x1 - drawDraft.x0;
                const dy = drawDraft.y1 - drawDraft.y0;
                const len = Math.max(2, Math.hypot(dx, dy));
                const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
                const midX = (drawDraft.x0 + drawDraft.x1) * 0.5;
                const midY = (drawDraft.y0 + drawDraft.y1) * 0.5;
                return (
                  <View
                    pointerEvents="none"
                    style={{
                      position: "absolute",
                      left: midX - len * 0.5,
                      top: midY - 1.5,
                      width: len,
                      height: 3,
                      backgroundColor: "#0284c7",
                      borderRadius: 2,
                      transform: [{ rotate: `${deg}deg` }],
                    }}
                  />
                );
              })()
            )
          )}
        </View>
      )}

      {/* Before / After Compare Split-View Slider Overlay */}
      {compareMode && originalSource && (
        <View
          ref={(node) => setWebCursor(node, "ew-resize")}
          {...comparePan.panHandlers}
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            zIndex: 88,
          }}
        >
          {/* Clipped LEFT half = Original untouched PDF */}
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              width: Math.round(displayWidth * compareSplit),
              height: displayHeight,
              overflow: "hidden",
            }}
          >
            <Image source={originalSource} resizeMode="stretch" style={{ width: displayWidth, height: displayHeight }} />
          </View>

          {/* Vertical divider & handle */}
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: Math.round(displayWidth * compareSplit) - 1,
              top: 0,
              width: 2,
              height: displayHeight,
              backgroundColor: "#2563eb",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <View
              style={{
                width: 26,
                height: 26,
                borderRadius: 13,
                backgroundColor: "#2563eb",
                borderWidth: 2,
                borderColor: "#ffffff",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text style={{ color: "#ffffff", fontSize: 11, fontWeight: "800" }}>⇄</Text>
            </View>
          </View>

          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 10,
              top: 10,
              backgroundColor: "rgba(15, 23, 42, 0.78)",
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 4,
            }}
          >
            <Text style={{ color: "#ffffff", fontSize: 10, fontWeight: "700" }}>Original</Text>
          </View>
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              right: 10,
              top: 10,
              backgroundColor: "rgba(37, 99, 235, 0.88)",
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 4,
            }}
          >
            <Text style={{ color: "#ffffff", fontSize: 10, fontWeight: "700" }}>Edited</Text>
          </View>
        </View>
      )}

      {/* Live Figma-style marquee selection rectangle */}
      {marqueeActive && marqueeBoxPx && (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: marqueeBoxPx.x0,
            top: marqueeBoxPx.y0,
            width: marqueeBoxPx.x1 - marqueeBoxPx.x0,
            height: marqueeBoxPx.y1 - marqueeBoxPx.y0,
            borderWidth: 1.5,
            borderStyle: "solid",
            borderColor: "#2563eb",
            backgroundColor: "rgba(37, 99, 235, 0.12)",
            zIndex: 70,
          }}
        />
      )}

      {/* Subtle status badge only while vector render is updating */}
      {previewPending && (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            right: 8,
            bottom: 8,
            backgroundColor: "rgba(15, 23, 42, 0.72)",
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: 4,
            zIndex: 90,
          }}
        >
          <Text style={{ color: "#ffffff", fontSize: 10, fontWeight: "600" }}>Updating vector…</Text>
        </View>
      )}
    </View>
  );
}
