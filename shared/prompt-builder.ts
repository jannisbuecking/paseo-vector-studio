import type { EditOperation, SourceMatch } from "./contracts";

function fmtPt(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return `${rounded >= 0 ? "+" : ""}${rounded.toFixed(1)} pt`;
}

function fmtPct(delta: number, total: number): string {
  if (total <= 0) return "0%";
  const pct = (delta / total) * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

function describeDirection(dx: number, dy: number): string {
  const parts: string[] = [];
  if (Math.abs(dx) >= 0.5) parts.push(`${Math.abs(dx).toFixed(1)} pt ${dx > 0 ? "right" : "left"}`);
  if (Math.abs(dy) >= 0.5) parts.push(`${Math.abs(dy).toFixed(1)} pt ${dy > 0 ? "down" : "up"}`);
  return parts.length > 0 ? parts.join(", ") : "no movement";
}

export function summarizeOperation(op: EditOperation): string {
  switch (op.kind) {
    case "delete_text":
      return `Delete text "${op.text}"`;
    case "edit_text": {
      const changes: string[] = [];
      if (op.newText !== op.originalText) {
        changes.push(`"${op.originalText}" -> "${op.newText}"`);
      } else {
        changes.push(`"${op.originalText}"`);
      }
      if (op.align && op.align !== "left") {
        changes.push(`align ${op.align}`);
      }
      if (Math.abs(op.dx) >= 0.5 || Math.abs(op.dy) >= 0.5) {
        changes.push(`move ${describeDirection(op.dx, op.dy)}`);
      }
      if (op.originalFontSize && Math.abs(op.fontSize - op.originalFontSize) >= 0.3) {
        changes.push(`size ${op.originalFontSize.toFixed(1)} -> ${op.fontSize.toFixed(1)} pt`);
      }
      return `Edit ${changes.join(" · ")}`;
    }
    case "add_text":
      return `Add label "${op.text}" at (${op.x.toFixed(0)}, ${op.y.toFixed(0)})`;
    case "move_region": {
      const details: string[] = [];
      if (Math.abs(op.dx) >= 0.5 || Math.abs(op.dy) >= 0.5) {
        details.push(describeDirection(op.dx, op.dy));
      }
      if (op.scale && Math.abs(op.scale - 1) >= 0.02) {
        details.push(`scale ${Math.round(op.scale * 100)}%`);
      }
      if (op.recolorHex) {
        details.push(`color ${op.recolorHex}`);
      }
      return `Edit ${op.label}${details.length ? ` (${details.join(", ")})` : ""}`;
    }
    case "delete_region":
      return `Delete ${op.label}`;
  }
}

export interface AgentSyncPromptInput {
  figurePath: string;
  pageIndex: number;
  pageCount: number;
  widthPt: number;
  heightPt: number;
  operations: readonly EditOperation[];
  sources: readonly SourceMatch[];
  extraNote?: string;
  previewImagePath?: string;
}

export function buildAgentSyncPrompt(input: AgentSyncPromptInput): string {
  const { figurePath, pageIndex, pageCount, widthPt, heightPt, operations, sources, extraNote, previewImagePath } = input;
  const lines: string[] = [];

  lines.push(`Please update the plotting script that generates \`${figurePath}\` to implement these exact visual edits made in Paseo PDF Editor (and re-render the PDF):`);
  lines.push("");
  lines.push(`- **Figure:** \`${figurePath}\`${pageCount > 1 ? ` (page ${pageIndex + 1} of ${pageCount})` : ""}`);
  lines.push(`- **Page size:** ${widthPt.toFixed(1)} × ${heightPt.toFixed(1)} pt (PDF coordinates: origin top-left, +x right, +y down)`);

  if (sources.length > 0) {
    lines.push("- **Likely source script(s):**");
    for (const s of sources.slice(0, 4)) {
      const sample = s.sampleLines.length > 0 ? ` (lines ${s.sampleLines.map((l) => l.line).join(", ")})` : "";
      lines.push(`  - \`${s.path}\`${sample} — ${s.reasons.join("; ")}`);
    }
  }

  if (previewImagePath) {
    lines.push(`- **Target visual preview PNG:** \`${previewImagePath}\` (inspect this image to see the exact desired appearance)`);
  }

  lines.push("");
  lines.push("### Recorded Visual Edits");
  lines.push("");

  operations.forEach((op, idx) => {
    const n = idx + 1;
    switch (op.kind) {
      case "delete_text": {
        const [x0, y0, x1, y1] = op.bbox;
        lines.push(`${n}. **Delete text/heading:** \`${op.text}\``);
        lines.push(`   - Original position: bbox=[${x0.toFixed(1)}, ${y0.toFixed(1)}, ${x1.toFixed(1)}, ${y1.toFixed(1)}] pt (normalized x=${((x0 / widthPt) * 100).toFixed(1)}%, y=${((y0 / heightPt) * 100).toFixed(1)}%)`);
        break;
      }
      case "edit_text": {
        const [x0, y0, x1, y1] = op.bbox;
        const parts: string[] = [];
        if (op.newText !== op.originalText) {
          parts.push(`rename \`${op.originalText}\` → \`${op.newText}\``);
        } else {
          parts.push(`keep text \`${op.originalText}\``);
        }
        if (op.align && op.align !== "left") {
          parts.push(`align **${op.align}** inside its text box (center x=${(((x0 + x1) * 0.5 + op.dx) / widthPt * 100).toFixed(1)}%)`);
        }
        if (Math.abs(op.dx) >= 0.5 || Math.abs(op.dy) >= 0.5) {
          parts.push(`move by dx=${fmtPt(op.dx)} (${fmtPct(op.dx, widthPt)} of page width), dy=${fmtPt(op.dy)} (${fmtPct(op.dy, heightPt)} of page height) [${describeDirection(op.dx, op.dy)}]`);
        }
        if (op.originalFontSize && Math.abs(op.fontSize - op.originalFontSize) >= 0.3) {
          parts.push(`change font size ${op.originalFontSize.toFixed(1)} pt → ${op.fontSize.toFixed(1)} pt`);
        }
        lines.push(`${n}. **Edit label:** ${parts.join("; ")}`);
        lines.push(`   - Original bbox=[${x0.toFixed(1)}, ${y0.toFixed(1)}, ${x1.toFixed(1)}, ${y1.toFixed(1)}] pt, style: ${op.bold ? "bold" : "regular"}${op.italic ? " italic" : ""}, color ${op.color}, align: ${op.align ?? "left"}`);
        break;
      }
      case "add_text": {
        lines.push(`${n}. **Add new text label:** \`${op.text}\``);
        lines.push(`   - Position: (${op.x.toFixed(1)}, ${op.y.toFixed(1)}) pt (normalized x=${((op.x / widthPt) * 100).toFixed(1)}%, y=${((op.y / heightPt) * 100).toFixed(1)}%), font size ${op.fontSize.toFixed(1)} pt, ${op.bold ? "bold" : "regular"}, color ${op.color}, align: ${op.align ?? "left"}`);
        break;
      }
      case "move_region": {
        const [x0, y0, x1, y1] = op.bbox;
        const kindLabel = op.elementType ? op.elementType : "region";
        const items = op.containedTexts.length > 0 ? ` containing text: ${op.containedTexts.slice(0, 8).map((t) => `\`${t}\``).join(", ")}` : "";
        const actions: string[] = [];
        if (Math.abs(op.dx) >= 0.5 || Math.abs(op.dy) >= 0.5) {
          actions.push(`shift by dx=${fmtPt(op.dx)} (${fmtPct(op.dx, widthPt)} of width), dy=${fmtPt(op.dy)} (${fmtPct(op.dy, heightPt)} of height) [${describeDirection(op.dx, op.dy)}]`);
        }
        if (op.scale && Math.abs(op.scale - 1) >= 0.02) {
          actions.push(`scale to ${Math.round(op.scale * 100)}%`);
        }
        if (op.recolorHex) {
          const from = op.originalFillColor ? `${op.originalFillColor} → ` : "";
          actions.push(`recolor fill ${from}\`${op.recolorHex}\``);
        }
        lines.push(`${n}. **Edit ${kindLabel}:** ${op.label}${items}`);
        if (actions.length > 0) lines.push(`   - Changes: ${actions.join("; ")}`);
        lines.push(`   - Original bbox=[${x0.toFixed(1)}, ${y0.toFixed(1)}, ${x1.toFixed(1)}, ${y1.toFixed(1)}] pt → target bbox=[${(x0 + op.dx).toFixed(1)}, ${(y0 + op.dy).toFixed(1)}, ${(x1 + op.dx).toFixed(1)}, ${(y1 + op.dy).toFixed(1)}] pt`);
        break;
      }
      case "delete_region": {
        const [x0, y0, x1, y1] = op.bbox;
        const kindLabel = op.elementType ? op.elementType : "region";
        const items = op.containedTexts.length > 0 ? ` containing text: ${op.containedTexts.slice(0, 8).map((t) => `\`${t}\``).join(", ")}` : "";
        lines.push(`${n}. **Remove ${kindLabel}:** ${op.label}${items}`);
        lines.push(`   - Original bbox=[${x0.toFixed(1)}, ${y0.toFixed(1)}, ${x1.toFixed(1)}, ${y1.toFixed(1)}] pt`);
        break;
      }
    }
  });

  if (extraNote && extraNote.trim()) {
    lines.push("");
    lines.push("### Additional Notes");
    lines.push(extraNote.trim());
  }

  lines.push("");
  lines.push("Please update the figure-generating code cleanly (so future re-runs preserve these edits) and re-generate the PDF.");

  return lines.join("\n");
}
