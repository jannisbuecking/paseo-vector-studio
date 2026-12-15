import type { BBox, EditOperation, RegionCandidate, TextAlign, TextElement } from "../shared/contracts";
import type { SelectionItem } from "./canvas";

export type GroupAlignMode = "left" | "center_h" | "right" | "top" | "middle_v" | "bottom";
export type GroupDistributeAxis = "horizontal" | "vertical";

export interface GroupContext {
  texts: readonly TextElement[];
  regions: readonly RegionCandidate[];
  operations: readonly EditOperation[];
  pageWidthPt: number;
  defaultAlignFor: (textEl: TextElement) => TextAlign;
}

/** Return the element's current visual bounding box in PDF points (accounting for existing edits). */
export function currentBBoxOf(item: SelectionItem, ctx: GroupContext): BBox | null {
  const op = ctx.operations.find((o) => o.id === item.id);
  if (item.kind === "text") {
    const t = ctx.texts.find((x) => x.id === item.id);
    if (!t) return null;
    if (op?.kind === "delete_text") return null;
    const dx = op?.kind === "edit_text" ? op.dx : 0;
    const dy = op?.kind === "edit_text" ? op.dy : 0;
    return [t.bbox[0] + dx, t.bbox[1] + dy, t.bbox[2] + dx, t.bbox[3] + dy];
  }
  if (item.kind === "region") {
    const r = ctx.regions.find((x) => x.id === item.id);
    if (!r) return null;
    if (op?.kind === "delete_region") return null;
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
    if (!op || op.kind !== "add_text") return null;
    const estW = Math.max(20, op.text.length * op.fontSize * 0.58);
    const estH = op.fontSize * 1.15;
    const left = op.align === "center" ? op.x - estW * 0.5 : op.align === "right" ? op.x - estW : op.x;
    return [left, op.y - op.fontSize, left + estW, op.y - op.fontSize + estH];
  }
  if (item.kind === "comment") {
    if (!op || op.kind !== "comment") return null;
    return [op.x - 10, op.y - 10, op.x + 10, op.y + 10];
  }
  if (item.kind === "shape") {
    if (!op || op.kind !== "add_shape") return null;
    return [Math.min(op.x0, op.x1), Math.min(op.y0, op.y1), Math.max(op.x0, op.x1), Math.max(op.y0, op.y1)];
  }
  if (item.kind === "image") {
    if (!op || op.kind !== "add_image") return null;
    return [op.x, op.y, op.x + op.width, op.y + op.height];
  }
  return null;
}

export function describeSelectionItem(item: SelectionItem, ctx: GroupContext): string {
  if (item.kind === "text") {
    const t = ctx.texts.find((x) => x.id === item.id);
    return t ? `"${t.text.slice(0, 28)}"` : item.id;
  }
  if (item.kind === "region") {
    const r = ctx.regions.find((x) => x.id === item.id);
    return r ? r.label.slice(0, 32) : item.id;
  }
  if (item.kind === "comment") {
    const op = ctx.operations.find((o) => o.kind === "comment" && o.id === item.id);
    return op && op.kind === "comment" ? `Comment: "${op.text.slice(0, 24)}"` : "Agent comment";
  }
  if (item.kind === "shape") {
    const op = ctx.operations.find((o) => o.kind === "add_shape" && o.id === item.id);
    return op && op.kind === "add_shape" ? `Added ${op.shapeType}` : "Added shape";
  }
  if (item.kind === "image") {
    const op = ctx.operations.find((o) => o.kind === "add_image" && o.id === item.id);
    if (op && op.kind === "add_image") {
      const parts = op.imagePath.split("/");
      return `Image: ${parts[parts.length - 1] || op.imagePath}`;
    }
    return "Added image";
  }
  const op = ctx.operations.find((o) => o.kind === "add_text" && o.id === item.id);
  return op && op.kind === "add_text" ? `"${op.text.slice(0, 28)}"` : "Added label";
}

/** Apply per-item (dx, dy) deltas to an operations array in a single atomic batch. */
export function applyItemDeltas(
  prev: readonly EditOperation[],
  deltas: ReadonlyArray<{ item: SelectionItem; dx: number; dy: number }>,
  ctx: Pick<GroupContext, "texts" | "regions" | "defaultAlignFor">,
): EditOperation[] {
  let next = [...prev];

  for (const { item, dx, dy } of deltas) {
    if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) continue;
    const rdx = Math.round(dx * 10) / 10;
    const rdy = Math.round(dy * 10) / 10;

    if (item.kind === "text") {
      const textEl = ctx.texts.find((t) => t.id === item.id);
      if (!textEl) continue;
      const existing = next.find((op) => op.id === textEl.id);
      if (existing?.kind === "delete_text") continue;
      const defAlign = ctx.defaultAlignFor(textEl);
      const base =
        existing && existing.kind === "edit_text"
          ? existing
          : {
              kind: "edit_text" as const,
              id: textEl.id,
              originalText: textEl.text,
              newText: textEl.text,
              bbox: textEl.bbox,
              origin: textEl.origin,
              dx: 0,
              dy: 0,
              fontSize: textEl.fontSize,
              originalFontSize: textEl.fontSize,
              fontName: textEl.fontName,
              bold: textEl.bold,
              italic: textEl.italic,
              color: textEl.color,
              angle: textEl.angle,
              align: defAlign,
              bgColor: textEl.bgColor,
            };
      const updated = {
        ...base,
        dx: Math.round((base.dx + rdx) * 10) / 10,
        dy: Math.round((base.dy + rdy) * 10) / 10,
      };
      next = next.filter((op) => op.id !== textEl.id);
      const unchanged =
        updated.newText === textEl.text &&
        Math.abs(updated.dx) < 0.1 &&
        Math.abs(updated.dy) < 0.1 &&
        Math.abs(updated.fontSize - textEl.fontSize) < 0.1 &&
        updated.bold === textEl.bold &&
        updated.italic === textEl.italic &&
        updated.color === textEl.color &&
        (updated.align ?? "left") === defAlign;
      if (!unchanged) next.push(updated);
    } else if (item.kind === "region") {
      const reg = ctx.regions.find((r) => r.id === item.id);
      if (!reg) continue;
      const existing = next.find((op) => op.id === reg.id);
      if (existing?.kind === "delete_region") continue;
      const base =
        existing && existing.kind === "move_region"
          ? existing
          : {
              kind: "move_region" as const,
              id: reg.id,
              elementType: reg.elementType,
              label: reg.label,
              bbox: reg.bbox,
              dx: 0,
              dy: 0,
              scale: 1,
              recolorHex: null,
              originalFillColor: reg.fillColor ?? null,
              strokeColor: reg.strokeColor ?? null,
              bgColor: reg.bgColor,
              containedTexts: reg.containedTexts,
            };
      const updated = {
        ...base,
        dx: Math.round((base.dx + rdx) * 10) / 10,
        dy: Math.round((base.dy + rdy) * 10) / 10,
      };
      next = next.filter((op) => op.id !== reg.id);
      const unchanged =
        Math.abs(updated.dx) < 0.1 &&
        Math.abs(updated.dy) < 0.1 &&
        Math.abs((updated.scale ?? 1) - 1) < 0.01 &&
        !updated.recolorHex;
      if (!unchanged) next.push(updated);
    } else if (item.kind === "added") {
      next = next.map((op) =>
        op.kind === "add_text" && op.id === item.id
          ? {
              ...op,
              x: Math.round((op.x + rdx) * 10) / 10,
              y: Math.round((op.y + rdy) * 10) / 10,
            }
          : op,
      );
    } else if (item.kind === "comment") {
      next = next.map((op) =>
        op.kind === "comment" && op.id === item.id
          ? {
              ...op,
              x: Math.round((op.x + rdx) * 10) / 10,
              y: Math.round((op.y + rdy) * 10) / 10,
              ...(op.bbox
                ? {
                    bbox: [
                      Math.round((op.bbox[0] + rdx) * 10) / 10,
                      Math.round((op.bbox[1] + rdy) * 10) / 10,
                      Math.round((op.bbox[2] + rdx) * 10) / 10,
                      Math.round((op.bbox[3] + rdy) * 10) / 10,
                    ] as BBox,
                  }
                : {}),
            }
          : op,
      );
    } else if (item.kind === "shape") {
      next = next.map((op) =>
        op.kind === "add_shape" && op.id === item.id
          ? {
              ...op,
              x0: Math.round((op.x0 + rdx) * 10) / 10,
              y0: Math.round((op.y0 + rdy) * 10) / 10,
              x1: Math.round((op.x1 + rdx) * 10) / 10,
              y1: Math.round((op.y1 + rdy) * 10) / 10,
            }
          : op,
      );
    } else if (item.kind === "image") {
      next = next.map((op) =>
        op.kind === "add_image" && op.id === item.id
          ? {
              ...op,
              x: Math.round((op.x + rdx) * 10) / 10,
              y: Math.round((op.y + rdy) * 10) / 10,
            }
          : op,
      );
    }
  }

  return next;
}

export function computeAlignDeltas(
  items: readonly SelectionItem[],
  mode: GroupAlignMode,
  ctx: GroupContext,
): Array<{ item: SelectionItem; dx: number; dy: number }> {
  const entries = items
    .map((item) => ({ item, bbox: currentBBoxOf(item, ctx) }))
    .filter((e): e is { item: SelectionItem; bbox: BBox } => e.bbox !== null);
  if (entries.length < 2) return [];

  const minX = Math.min(...entries.map((e) => e.bbox[0]));
  const maxX = Math.max(...entries.map((e) => e.bbox[2]));
  const midX = (minX + maxX) * 0.5;
  const minY = Math.min(...entries.map((e) => e.bbox[1]));
  const maxY = Math.max(...entries.map((e) => e.bbox[3]));
  const midY = (minY + maxY) * 0.5;

  return entries.map(({ item, bbox }) => {
    const cx = (bbox[0] + bbox[2]) * 0.5;
    const cy = (bbox[1] + bbox[3]) * 0.5;
    switch (mode) {
      case "left":
        return { item, dx: minX - bbox[0], dy: 0 };
      case "center_h":
        return { item, dx: midX - cx, dy: 0 };
      case "right":
        return { item, dx: maxX - bbox[2], dy: 0 };
      case "top":
        return { item, dx: 0, dy: minY - bbox[1] };
      case "middle_v":
        return { item, dx: 0, dy: midY - cy };
      case "bottom":
        return { item, dx: 0, dy: maxY - bbox[3] };
    }
  });
}

export function computeDistributeDeltas(
  items: readonly SelectionItem[],
  axis: GroupDistributeAxis,
  ctx: GroupContext,
): Array<{ item: SelectionItem; dx: number; dy: number }> {
  const entries = items
    .map((item) => ({ item, bbox: currentBBoxOf(item, ctx) }))
    .filter((e): e is { item: SelectionItem; bbox: BBox } => e.bbox !== null);
  if (entries.length < 3) return [];

  if (axis === "horizontal") {
    entries.sort((a, b) => (a.bbox[0] + a.bbox[2]) * 0.5 - (b.bbox[0] + b.bbox[2]) * 0.5);
    const firstC = (entries[0].bbox[0] + entries[0].bbox[2]) * 0.5;
    const lastC = (entries[entries.length - 1].bbox[0] + entries[entries.length - 1].bbox[2]) * 0.5;
    const step = (lastC - firstC) / (entries.length - 1);
    return entries.map((e, i) => {
      const targetC = firstC + step * i;
      const curC = (e.bbox[0] + e.bbox[2]) * 0.5;
      return { item: e.item, dx: targetC - curC, dy: 0 };
    });
  } else {
    entries.sort((a, b) => (a.bbox[1] + a.bbox[3]) * 0.5 - (b.bbox[1] + b.bbox[3]) * 0.5);
    const firstC = (entries[0].bbox[1] + entries[0].bbox[3]) * 0.5;
    const lastC = (entries[entries.length - 1].bbox[1] + entries[entries.length - 1].bbox[3]) * 0.5;
    const step = (lastC - firstC) / (entries.length - 1);
    return entries.map((e, i) => {
      const targetC = firstC + step * i;
      const curC = (e.bbox[1] + e.bbox[3]) * 0.5;
      return { item: e.item, dx: 0, dy: targetC - curC };
    });
  }
}

export function computeCenterGroupOnPageDeltas(
  items: readonly SelectionItem[],
  ctx: GroupContext,
): Array<{ item: SelectionItem; dx: number; dy: number }> {
  const entries = items
    .map((item) => ({ item, bbox: currentBBoxOf(item, ctx) }))
    .filter((e): e is { item: SelectionItem; bbox: BBox } => e.bbox !== null);
  if (entries.length === 0) return [];
  const minX = Math.min(...entries.map((e) => e.bbox[0]));
  const maxX = Math.max(...entries.map((e) => e.bbox[2]));
  const groupMidX = (minX + maxX) * 0.5;
  const shiftX = ctx.pageWidthPt * 0.5 - groupMidX;
  return entries.map(({ item }) => ({ item, dx: shiftX, dy: 0 }));
}

export function applyGroupDelete(
  prev: readonly EditOperation[],
  items: readonly SelectionItem[],
  ctx: Pick<GroupContext, "texts" | "regions">,
): EditOperation[] {
  let next = [...prev];
  for (const item of items) {
    if (item.kind === "text") {
      const textEl = ctx.texts.find((t) => t.id === item.id);
      if (!textEl) continue;
      next = next.filter((op) => op.id !== textEl.id);
      next.push({
        kind: "delete_text",
        id: textEl.id,
        text: textEl.text,
        bbox: textEl.bbox,
        bgColor: textEl.bgColor,
      });
    } else if (item.kind === "region") {
      const reg = ctx.regions.find((r) => r.id === item.id);
      if (!reg) continue;
      next = next.filter((op) => op.id !== reg.id);
      next.push({
        kind: "delete_region",
        id: reg.id,
        elementType: reg.elementType,
        label: reg.label,
        bbox: reg.bbox,
        bgColor: reg.bgColor,
        containedTexts: reg.containedTexts,
      });
    } else if (item.kind === "added" || item.kind === "comment" || item.kind === "shape" || item.kind === "image") {
      next = next.filter((op) => op.id !== item.id);
    }
  }
  return next;
}
