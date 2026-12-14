import { useEffect, useMemo, useRef, useState } from "react";
import { Image, PanResponder, Platform, Text, View } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import type { BBox, EditOperation, RegionCandidate, TextElement } from "../shared/contracts";
import { attachWebMarquee, localPointInNode, markWebHitbox } from "./web-gestures";

export interface SelectionItem {
  kind: "text" | "region" | "added";
  id: string;
}

export function selectionKey(item: SelectionItem): string {
  return `${item.kind}:${item.id}`;
}

export interface FigureCanvasProps {
  theme: PluginHostProps["theme"];
  imageUri: string;
  widthPt: number;
  heightPt: number;
  displayWidth: number;
  displayHeight: number;
  showOutlines: boolean;
  texts: readonly TextElement[];
  regions: readonly RegionCandidate[];
  operations: readonly EditOperation[];
  selections: readonly SelectionItem[];
  inlineEditTarget: { kind: "text" | "added"; id: string } | null;
  viewportNode?: unknown;
  previewPending: boolean;
  onDragActiveChange?: (active: boolean) => void;
  onSelectItem: (item: SelectionItem, additive: boolean) => void;
  onStartInlineEdit: (target: { kind: "text" | "added"; id: string }) => void;
  onInlineTextChange: (target: { kind: "text" | "added"; id: string }, text: string) => void;
  onFinishInlineEdit: () => void;
  onClearSelection: () => void;
  onMoveItemOrGroup: (item: SelectionItem, dxDeltaPt: number, dyDeltaPt: number) => void;
  onMarqueeSelect: (bbox: BBox) => void;
  onAddTextAt: (xPt: number, yPt: number) => void;
}

interface MarqueeState {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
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
  scaleX: number;
  scaleY: number;
  externalDragDx?: number;
  externalDragDy?: number;
  badgeText?: string;
  badgeColor?: string;
  onTap: (shiftKey: boolean) => void;
  onDoubleTap?: () => void;
  onDragStart: () => void;
  onDragProgress: (dxPx: number, dyPx: number) => void;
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
  scaleX,
  scaleY,
  externalDragDx = 0,
  externalDragDy = 0,
  badgeText,
  badgeColor,
  onTap,
  onDoubleTap,
  onDragStart,
  onDragProgress,
  onDragEnd,
}: DraggableHitboxProps) {
  const [selfDrag, setSelfDrag] = useState<{ dx: number; dy: number } | null>(null);
  const shiftDownRef = useRef(false);
  const lastTapAtRef = useRef(0);

  const callbacksRef = useRef({ draggable, scaleX, scaleY, onTap, onDoubleTap, onDragStart, onDragProgress, onDragEnd });
  callbacksRef.current = { draggable, scaleX, scaleY, onTap, onDoubleTap, onDragStart, onDragProgress, onDragEnd };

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
          callbacksRef.current.onDragStart();
          setSelfDrag({ dx: 0, dy: 0 });
        },
        onPanResponderMove: (_, gs) => {
          if (!callbacksRef.current.draggable) return;
          setSelfDrag({ dx: gs.dx, dy: gs.dy });
          callbacksRef.current.onDragProgress(gs.dx, gs.dy);
        },
        onPanResponderRelease: (_, gs) => {
          setSelfDrag(null);
          const {
            draggable: canDrag,
            scaleX: sx,
            scaleY: sy,
            onTap: tap,
            onDoubleTap: doubleTap,
            onDragEnd: end,
          } = callbacksRef.current;
          if (!canDrag || (Math.abs(gs.dx) <= 3 && Math.abs(gs.dy) <= 3)) {
            const now = Date.now();
            if (!shiftDownRef.current && doubleTap && now - lastTapAtRef.current < 360) {
              lastTapAtRef.current = 0;
              doubleTap();
            } else {
              lastTapAtRef.current = now;
              tap(shiftDownRef.current);
            }
            end(0, 0);
            return;
          }
          const dxPt = Math.round((gs.dx / sx) * 10) / 10;
          const dyPt = Math.round((gs.dy / sy) * 10) / 10;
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
  const isMoving = Math.abs(liveDx) > 3 || Math.abs(liveDy) > 3;
  const liveBadge =
    selfDrag && isMoving
      ? `${liveDx / scaleX >= 0 ? "+" : ""}${(liveDx / scaleX).toFixed(1)}, ${liveDy / scaleY >= 0 ? "+" : ""}${(liveDy / scaleY).toFixed(1)} pt`
      : badgeText;

  const setHitboxRef = useMemo(() => (node: unknown) => markWebHitbox(node, "hitbox"), []);

  return (
    <View
      ref={setHitboxRef}
      testID="pdf-hitbox"
      {...pan.panHandlers}
      style={{
        position: "absolute",
        left: left + liveDx,
        top: top + liveDy,
        width,
        height,
        borderWidth: isMoving ? 2 : borderWidth,
        borderStyle: isMoving ? "solid" : borderStyle,
        borderColor,
        backgroundColor: isMoving ? "rgba(37, 99, 235, 0.20)" : backgroundColor,
        borderRadius,
        zIndex: isMoving ? 80 : zIndex,
      }}
    >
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

export function FigureCanvas({
  theme,
  imageUri,
  widthPt,
  heightPt,
  displayWidth,
  displayHeight,
  showOutlines,
  texts,
  regions,
  operations,
  selections,
  inlineEditTarget,
  viewportNode,
  previewPending,
  onDragActiveChange,
  onSelectItem,
  onStartInlineEdit,
  onInlineTextChange,
  onFinishInlineEdit,
  onClearSelection,
  onMoveItemOrGroup,
  onMarqueeSelect,
  onAddTextAt,
}: FigureCanvasProps) {
  const scaleX = displayWidth / Math.max(1, widthPt);
  const scaleY = displayHeight / Math.max(1, heightPt);
  const canvasNodeRef = useRef<View>(null);
  const hitboxDraggingRef = useRef(false);
  const [marquee, setMarquee] = useState<MarqueeState | null>(null);
  const [groupDrag, setGroupDrag] = useState<{ dxPx: number; dyPx: number } | null>(null);

  const selectedKeys = useMemo(() => new Set(selections.map(selectionKey)), [selections]);

  const opById = useMemo(() => {
    const map = new Map<string, EditOperation>();
    for (const op of operations) {
      map.set(op.id, op);
    }
    return map;
  }, [operations]);

  const addedOps = useMemo(
    () => operations.filter((op): op is Extract<EditOperation, { kind: "add_text" }> => op.kind === "add_text"),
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
  };

  // Background canvas responder:
  // - Drag on empty space: draws a Figma-style marquee rectangle to multi-select items
  // - Double-click on empty space: adds a new text label right at that point and opens inline editing
  // - Single-click: selects any plotted curve under cursor or clears selection
  const canvasShiftRef = useRef(false);
  const lastBgTapRef = useRef<{ at: number; x: number; y: number }>({ at: 0, x: 0, y: 0 });
  const canvasPan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_, gs) => Math.abs(gs.dx) > 4 || Math.abs(gs.dy) > 4,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (evt) => {
          const { onDragActiveChange: setDragging } = latestRef.current;
          const ne = evt.nativeEvent as unknown as {
            locationX: number;
            locationY: number;
            shiftKey?: boolean;
            metaKey?: boolean;
            ctrlKey?: boolean;
          };
          canvasShiftRef.current = Boolean(ne?.shiftKey || ne?.metaKey || ne?.ctrlKey);
          const pt = localPointInNode(canvasNodeRef.current, ne);
          const lx = clamp(pt.x, 0, latestRef.current.displayWidth);
          const ly = clamp(pt.y, 0, latestRef.current.displayHeight);
          setDragging?.(true);
          setMarquee({ startX: lx, startY: ly, curX: lx, curY: ly });
        },
        onPanResponderMove: (_, gs) => {
          const { displayWidth: dw, displayHeight: dh } = latestRef.current;
          setMarquee((prev) =>
            prev
              ? {
                  ...prev,
                  curX: clamp(prev.startX + gs.dx, 0, dw),
                  curY: clamp(prev.startY + gs.dy, 0, dh),
                }
              : null,
          );
        },
        onPanResponderRelease: (_, gs) => {
          latestRef.current.onDragActiveChange?.(false);
          setMarquee((prev) => {
            if (!prev) return null;
            const {
              scaleX: sx,
              scaleY: sy,
              widthPt: wp,
              heightPt: hp,
              displayWidth: dw,
              displayHeight: dh,
              allRegions: regs,
              opById: opsMap,
              onMarqueeSelect: marqueeSel,
              onSelectItem: selItem,
              onClearSelection: clearSel,
              onAddTextAt: addAt,
            } = latestRef.current;
            const endX = clamp(prev.startX + gs.dx, 0, dw);
            const endY = clamp(prev.startY + gs.dy, 0, dh);
            const x0 = Math.min(prev.startX, endX) / sx;
            const y0 = Math.min(prev.startY, endY) / sy;
            const x1 = Math.max(prev.startX, endX) / sx;
            const y1 = Math.max(prev.startY, endY) / sy;
            if (x1 - x0 >= 8 && y1 - y0 >= 8) {
              lastBgTapRef.current = { at: 0, x: 0, y: 0 };
              marqueeSel([
                Math.round(x0 * 10) / 10,
                Math.round(y0 * 10) / 10,
                Math.round(x1 * 10) / 10,
                Math.round(y1 * 10) / 10,
              ]);
            } else {
              const xPt = clamp(prev.startX / sx, 2, wp - 2);
              const yPt = clamp(prev.startY / sy, 6, hp - 2);
              const curveHit = hitTestCurve(xPt, yPt, regs, opsMap);
              if (curveHit) {
                lastBgTapRef.current = { at: 0, x: 0, y: 0 };
                selItem({ kind: "region", id: curveHit.id }, canvasShiftRef.current);
              } else {
                const now = Date.now();
                const last = lastBgTapRef.current;
                if (
                  !canvasShiftRef.current &&
                  now - last.at < 380 &&
                  Math.hypot(prev.startX - last.x, prev.startY - last.y) < 14
                ) {
                  lastBgTapRef.current = { at: 0, x: 0, y: 0 };
                  addAt(Math.round(xPt * 10) / 10, Math.round(yPt * 10) / 10);
                } else {
                  lastBgTapRef.current = { at: now, x: prev.startX, y: prev.startY };
                  clearSel();
                }
              }
            }
            return null;
          });
        },
        onPanResponderTerminate: () => {
          latestRef.current.onDragActiveChange?.(false);
          setMarquee(null);
        },
      }),
    [],
  );

  const imageSource = useMemo(() => ({ uri: imageUri }), [imageUri]);

  const handleProgress = (item: SelectionItem, dxPx: number, dyPx: number) => {
    if (selectedKeys.has(selectionKey(item)) && selections.length > 1) {
      setGroupDrag({ dxPx, dyPx });
    }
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
  const marqueeActive = marqueeBoxPx !== null && (marqueeBoxPx.x1 - marqueeBoxPx.x0 >= 8 || marqueeBoxPx.y1 - marqueeBoxPx.y0 >= 8);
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
      isBlocked: () => hitboxDraggingRef.current,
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
        const {
          scaleX: sx,
          scaleY: sy,
          widthPt: wp,
          heightPt: hp,
          displayWidth: dw,
          displayHeight: dh,
          allRegions: regs,
          opById: opsMap,
          onMarqueeSelect: marqueeSel,
          onSelectItem: selItem,
          onClearSelection: clearSel,
          onAddTextAt: addAt,
        } = latestRef.current;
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
        } else if (x >= 0 && x <= dw && y >= 0 && y <= dh) {
          const xPt = clamp(x / sx, 2, wp - 2);
          const yPt = clamp(y / sy, 6, hp - 2);
          const curveHit = hitTestCurve(xPt, yPt, regs, opsMap);
          if (curveHit) {
            lastBgTapRef.current = { at: 0, x: 0, y: 0 };
            selItem({ kind: "region", id: curveHit.id }, shiftKey);
          } else {
            const now = Date.now();
            const last = lastBgTapRef.current;
            if (!shiftKey && now - last.at < 380 && Math.hypot(x - last.x, y - last.y) < 14) {
              lastBgTapRef.current = { at: 0, x: 0, y: 0 };
              addAt(Math.round(xPt * 10) / 10, Math.round(yPt * 10) / 10);
            } else {
              lastBgTapRef.current = { at: now, x, y };
              clearSel();
            }
          }
        } else {
          clearSel();
        }
      },
    });
  }, [viewportNode]);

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

      {/* Non-text Graphic Elements: Legends, Bars, Shapes, Brackets, Error Bars, Axis Lines, Images, & Selected Curves */}
      <View
        pointerEvents={marquee !== null ? "none" : "box-none"}
        style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
      >
      {allRegions.map((reg) => {
          const item: SelectionItem = { kind: "region", id: reg.id };
          const op = opById.get(reg.id);
          const isSelected = selectedKeys.has(selectionKey(item));
          const isMoved = op?.kind === "move_region";
          const isDeleted = op?.kind === "delete_region";

          // Curves use direct polyline hit-testing when unselected so their diagonal bbox never blocks marquee dragging
          if (reg.elementType === "curve" && !isSelected && !isMoved && !isDeleted) {
            return null;
          }

          const curDx = isMoved ? op.dx : 0;
          const curDy = isMoved ? op.dy : 0;
          const curScale = isMoved && op.scale ? op.scale : 1;

          const baseW = Math.max(8, (reg.bbox[2] - reg.bbox[0]) * scaleX);
          const baseH = Math.max(8, (reg.bbox[3] - reg.bbox[1]) * scaleY);
          const width = baseW * curScale;
          const height = baseH * curScale;
          const cx = ((reg.bbox[0] + reg.bbox[2]) * 0.5 + curDx) * scaleX;
          const cy = ((reg.bbox[1] + reg.bbox[3]) * 0.5 + curDy) * scaleY;
          const left = cx - width * 0.5;
          const top = cy - height * 0.5;
          const marqueeHit = inMarqueePx(left, top, width, height);

          const borderColor = isDeleted
            ? "#dc2626"
            : isSelected || marqueeHit
              ? "#0d9488"
              : isMoved
                ? "#059669"
                : showOutlines
                  ? shapeOutlineColor(reg.elementType)
                  : "transparent";

          const bgColor = isDeleted
            ? "rgba(220, 38, 38, 0.12)"
            : isSelected || marqueeHit
              ? "rgba(13, 148, 136, 0.16)"
              : isMoved
                ? "rgba(5, 150, 105, 0.08)"
                : "transparent";

          return (
            <DraggableHitbox
              key={reg.id}
              left={left}
              top={top}
              width={width}
              height={height}
              zIndex={isSelected ? 50 : reg.elementType === "axis" ? 9 : 12}
              borderWidth={isSelected || marqueeHit ? 2 : showOutlines || isMoved || isDeleted ? 1 : 0}
              borderStyle={isSelected ? "solid" : "dashed"}
              borderColor={borderColor}
              backgroundColor={bgColor}
              borderRadius={3}
              draggable={!isDeleted}
              scaleX={scaleX}
              scaleY={scaleY}
              externalDragDx={isSelected && groupDrag ? groupDrag.dxPx : 0}
              externalDragDy={isSelected && groupDrag ? groupDrag.dyPx : 0}
              badgeText={isDeleted ? `Deleted ${reg.elementType}` : isSelected && selections.length === 1 ? reg.elementType : undefined}
              badgeColor={isDeleted ? "#dc2626" : "#0d9488"}
              onTap={(shift) => onSelectItem(item, shift)}
              onDragStart={() => {
                hitboxDraggingRef.current = true;
                setMarquee(null);
                onDragActiveChange?.(true);
              }}
              onDragProgress={(dxPx, dyPx) => handleProgress(item, dxPx, dyPx)}
              onDragEnd={(dxPt, dyPt) => {
                hitboxDraggingRef.current = false;
                setGroupDrag(null);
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
          const left = (t.bbox[0] + curDx) * scaleX - pad;
          const top = (t.bbox[1] + curDy) * scaleY - pad;
          const width = Math.max(16, (t.bbox[2] - t.bbox[0]) * scaleX + pad * 2);
          const height = Math.max(14, (t.bbox[3] - t.bbox[1]) * scaleY + pad * 2);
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
              ? "rgba(37, 99, 235, 0.16)"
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
            const estTextPx = Math.max(width + 16, curText.length * fontPx * 0.65 + 24);
            const boxWidth = Math.min(displayWidth - 8, estTextPx);
            const boxLeft =
              curAlign === "center"
                ? clamp(left + width * 0.5 - boxWidth * 0.5, 4, Math.max(4, displayWidth - boxWidth - 4))
                : curAlign === "right"
                  ? clamp(left + width - boxWidth, 4, Math.max(4, displayWidth - boxWidth - 4))
                  : clamp(left - 2, 4, Math.max(4, displayWidth - boxWidth - 4));
            const boxHeight = Math.max(height + 6, fontPx + 10);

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
                  selectTextOnFocus
                  value={curText}
                  onChangeText={(val) => onInlineTextChange({ kind: "text", id: t.id }, val)}
                  onSubmitEditing={onFinishInlineEdit}
                  onBlur={onFinishInlineEdit}
                  onKeyPress={(e) => {
                    if (e.nativeEvent.key === "Escape") onFinishInlineEdit();
                  }}
                  style={{
                    color: curColor,
                    fontSize: fontPx,
                    fontWeight: curBold ? "700" : "400",
                    fontStyle: curItalic ? "italic" : "normal",
                    textAlign: curAlign,
                    paddingHorizontal: 4,
                    paddingVertical: 1,
                    minHeight: boxHeight - 4,
                  }}
                />
              </View>
            );
          }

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
              scaleX={scaleX}
              scaleY={scaleY}
              externalDragDx={isSelected && groupDrag ? groupDrag.dxPx : 0}
              externalDragDy={isSelected && groupDrag ? groupDrag.dyPx : 0}
              badgeColor="#2563eb"
              onTap={(shift) => onSelectItem(item, shift)}
              onDoubleTap={!isDeleted ? () => onStartInlineEdit({ kind: "text", id: t.id }) : undefined}
              onDragStart={() => {
                hitboxDraggingRef.current = true;
                setMarquee(null);
                onDragActiveChange?.(true);
              }}
              onDragProgress={(dxPx, dyPx) => handleProgress(item, dxPx, dyPx)}
              onDragEnd={(dxPt, dyPt) => {
                hitboxDraggingRef.current = false;
                setGroupDrag(null);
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
        const estW = Math.max(40, op.text.length * op.fontSize * 0.62 * scaleX + 10);
        const estH = Math.max(18, op.fontSize * 1.35 * scaleY + 4);
        const alignOffset = op.align === "center" ? -estW * 0.5 : op.align === "right" ? -estW : 0;
        const left = op.x * scaleX + alignOffset - 3;
        const top = (op.y - op.fontSize) * scaleY - 2;
        const marqueeHit = inMarqueePx(left, top, estW, estH);

        const isInlineEditing = inlineEditTarget?.kind === "added" && inlineEditTarget.id === op.id;
        if (isInlineEditing) {
          const fontPx = Math.max(11, Math.round(op.fontSize * scaleY));
          const boxWidth = Math.min(displayWidth - 8, Math.max(110, op.text.length * fontPx * 0.68 + 28));
          const boxHeight = Math.max(24, fontPx + 10);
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
                selectTextOnFocus
                value={op.text}
                onChangeText={(val) => onInlineTextChange({ kind: "added", id: op.id }, val)}
                onSubmitEditing={onFinishInlineEdit}
                onBlur={onFinishInlineEdit}
                onKeyPress={(e) => {
                  if (e.nativeEvent.key === "Escape") onFinishInlineEdit();
                }}
                style={{
                  color: op.color,
                  fontSize: fontPx,
                  fontWeight: op.bold ? "700" : "400",
                  fontStyle: op.italic ? "italic" : "normal",
                  textAlign: op.align ?? "left",
                  paddingHorizontal: 4,
                  paddingVertical: 1,
                  minHeight: boxHeight - 4,
                }}
              />
            </View>
          );
        }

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
            scaleX={scaleX}
            scaleY={scaleY}
            externalDragDx={isSelected && groupDrag ? groupDrag.dxPx : 0}
            externalDragDy={isSelected && groupDrag ? groupDrag.dyPx : 0}
            badgeColor="#7c3aed"
            onTap={(shift) => onSelectItem(item, shift)}
            onDoubleTap={() => onStartInlineEdit({ kind: "added", id: op.id })}
            onDragStart={() => {
              hitboxDraggingRef.current = true;
              setMarquee(null);
              onDragActiveChange?.(true);
            }}
            onDragProgress={(dxPx, dyPx) => handleProgress(item, dxPx, dyPx)}
            onDragEnd={(dxPt, dyPt) => {
              hitboxDraggingRef.current = false;
              setGroupDrag(null);
              onDragActiveChange?.(false);
              if (dxPt !== 0 || dyPt !== 0) {
                onMoveItemOrGroup(item, dxPt, dyPt);
              }
            }}
          />
        );
      })}

      {/* Live Figma-style marquee selection rectangle */}
      </View>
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

      {/* Subtle status badge while vector preview re-renders */}
      {previewPending && (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 8,
            right: 8,
            backgroundColor: "rgba(15, 23, 42, 0.78)",
            paddingHorizontal: 8,
            paddingVertical: 4,
            borderRadius: 6,
            zIndex: 75,
          }}
        >
          <Text style={{ color: "#ffffff", fontSize: 11, fontWeight: "600" }}>Updating vector preview…</Text>
        </View>
      )}
    </View>
  );
}
