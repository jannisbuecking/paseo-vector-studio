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
    case "comment": {
      const target = op.targetLabel ? ` on ${op.targetLabel}` : "";
      return `Comment${target}: "${op.text.replace(/\s+/g, " ").slice(0, 44)}"`;
    }
    case "add_shape": {
      const lbl = op.shapeType === "arrow" ? "Arrow" : op.shapeType === "rect" ? "Box" : "Line";
      return `Draw ${lbl} (${op.strokeColor})`;
    }
    case "add_image": {
      const parts = op.imagePath.split("/");
      return `Insert image "${parts[parts.length - 1] || op.imagePath}"`;
    }
  }
}

export interface PageEditsBundle {
  pageIndex: number;
  widthPt: number;
  heightPt: number;
  operations: readonly EditOperation[];
  previewImagePath?: string;
}

export interface AgentSyncPromptInput {
  figurePath: string;
  pageIndex: number;
  pageCount: number;
  widthPt: number;
  heightPt: number;
  operations: readonly EditOperation[];
  pages?: readonly PageEditsBundle[];
  sources: readonly SourceMatch[];
  extraNote?: string;
  previewImagePath?: string;
}

type SourceWorkflowKind = "script" | "document" | "standalone";

function classifySources(sources: readonly SourceMatch[]): SourceWorkflowKind {
  if (sources.length === 0) return "standalone";
  const topPath = sources[0].path.toLowerCase();
  if (/\.(tex|typ|qmd|rmd|md|mdx|html|htm|css|scss|tsx|jsx|ts|js|svg)$/.test(topPath)) {
    return "document";
  }
  return "script";
}

function appendOperationsSection(
  lines: string[],
  operations: readonly EditOperation[],
  widthPt: number,
  heightPt: number,
  headingPrefix: string,
): void {
  const comments = operations.filter((op): op is Extract<EditOperation, { kind: "comment" }> => op.kind === "comment");
  const visualEdits = operations.filter((op) => op.kind !== "comment");

  if (comments.length > 0) {
    lines.push(`${headingPrefix} Visual Instructions / Comments`);
    lines.push("");
    comments.forEach((c, idx) => {
      const pinNum = idx + 1;
      const targetStr = c.targetLabel ? ` (anchored to ${c.targetLabel})` : "";
      const normX = ((c.x / Math.max(1, widthPt)) * 100).toFixed(1);
      const normY = ((c.y / Math.max(1, heightPt)) * 100).toFixed(1);
      lines.push(`${pinNum}. **[Pin #${pinNum}]**${targetStr}: ${c.text}`);
      let loc = `   - Location: (${c.x.toFixed(1)}, ${c.y.toFixed(1)}) pt (normalized x=${normX}%, y=${normY}%)`;
      if (c.bbox) {
        const [x0, y0, x1, y1] = c.bbox;
        const areaTag = c.targetLabel ? "target bbox" : "area highlight bbox";
        loc += `, ${areaTag}=[${x0.toFixed(1)}, ${y0.toFixed(1)}, ${x1.toFixed(1)}, ${y1.toFixed(1)}] pt`;
      }
      lines.push(loc);
    });
    lines.push("");
  }

  if (visualEdits.length > 0) {
    lines.push(`${headingPrefix} Visual Layout & Text Edits`);
    lines.push("");
    visualEdits.forEach((op, idx) => {
      const n = idx + 1;
      switch (op.kind) {
        case "delete_text": {
          const [x0, y0, x1, y1] = op.bbox;
          lines.push(`${n}. **Delete text/heading:** \`${op.text}\``);
          lines.push(
            `   - Original position: bbox=[${x0.toFixed(1)}, ${y0.toFixed(1)}, ${x1.toFixed(1)}, ${y1.toFixed(1)}] pt (normalized x=${((x0 / Math.max(1, widthPt)) * 100).toFixed(1)}%, y=${((y0 / Math.max(1, heightPt)) * 100).toFixed(1)}%)`,
          );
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
            parts.push(
              `align **${op.align}** inside its text box (center x=${((((x0 + x1) * 0.5 + op.dx) / Math.max(1, widthPt)) * 100).toFixed(1)}%)`,
            );
          }
          if (Math.abs(op.dx) >= 0.5 || Math.abs(op.dy) >= 0.5) {
            parts.push(
              `move by dx=${fmtPt(op.dx)} (${fmtPct(op.dx, widthPt)} of page width), dy=${fmtPt(op.dy)} (${fmtPct(op.dy, heightPt)} of page height) [${describeDirection(op.dx, op.dy)}]`,
            );
          }
          if (op.originalFontSize && Math.abs(op.fontSize - op.originalFontSize) >= 0.3) {
            parts.push(`change font size ${op.originalFontSize.toFixed(1)} pt → ${op.fontSize.toFixed(1)} pt`);
          }
          lines.push(`${n}. **Edit text:** ${parts.join("; ")}`);
          const extraStyles = [
            op.underline ? "underline" : "",
            op.script === "super" ? "superscript" : op.script === "sub" ? "subscript" : "",
          ].filter(Boolean);
          const styleDesc = `${op.bold ? "bold" : "regular"}${op.italic ? " italic" : ""}${extraStyles.length ? ` ${extraStyles.join(" ")}` : ""}`;
          lines.push(
            `   - Original bbox=[${x0.toFixed(1)}, ${y0.toFixed(1)}, ${x1.toFixed(1)}, ${y1.toFixed(1)}] pt, style: ${styleDesc}, color ${op.color}, align: ${op.align ?? "left"}`,
          );
          break;
        }
        case "add_text": {
          const addExtra = [
            op.italic ? "italic" : "",
            op.underline ? "underline" : "",
            op.script === "super" ? "superscript" : op.script === "sub" ? "subscript" : "",
          ].filter(Boolean);
          const addStyle = `${op.bold ? "bold" : "regular"}${addExtra.length ? ` ${addExtra.join(" ")}` : ""}`;
          lines.push(`${n}. **Add new text:** \`${op.text}\``);
          lines.push(
            `   - Position: (${op.x.toFixed(1)}, ${op.y.toFixed(1)}) pt (normalized x=${((op.x / Math.max(1, widthPt)) * 100).toFixed(1)}%, y=${((op.y / Math.max(1, heightPt)) * 100).toFixed(1)}%), font size ${op.fontSize.toFixed(1)} pt, ${addStyle}, color ${op.color}, align: ${op.align ?? "left"}`,
          );
          break;
        }
        case "move_region": {
          const [x0, y0, x1, y1] = op.bbox;
          const kindLabel = op.elementType ? op.elementType : "region";
          const items =
            op.containedTexts.length > 0
              ? ` containing text: ${op.containedTexts
                  .slice(0, 8)
                  .map((t) => `\`${t}\``)
                  .join(", ")}`
              : "";
          const actions: string[] = [];
          if (Math.abs(op.dx) >= 0.5 || Math.abs(op.dy) >= 0.5) {
            actions.push(
              `shift by dx=${fmtPt(op.dx)} (${fmtPct(op.dx, widthPt)} of width), dy=${fmtPt(op.dy)} (${fmtPct(op.dy, heightPt)} of height) [${describeDirection(op.dx, op.dy)}]`,
            );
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
          lines.push(
            `   - Original bbox=[${x0.toFixed(1)}, ${y0.toFixed(1)}, ${x1.toFixed(1)}, ${y1.toFixed(1)}] pt → target bbox=[${(x0 + op.dx).toFixed(1)}, ${(y0 + op.dy).toFixed(1)}, ${(x1 + op.dx).toFixed(1)}, ${(y1 + op.dy).toFixed(1)}] pt`,
          );
          break;
        }
        case "delete_region": {
          const [x0, y0, x1, y1] = op.bbox;
          const kindLabel = op.elementType ? op.elementType : "region";
          const items =
            op.containedTexts.length > 0
              ? ` containing text: ${op.containedTexts
                  .slice(0, 8)
                  .map((t) => `\`${t}\``)
                  .join(", ")}`
              : "";
          lines.push(`${n}. **Remove ${kindLabel}:** ${op.label}${items}`);
          lines.push(`   - Original bbox=[${x0.toFixed(1)}, ${y0.toFixed(1)}, ${x1.toFixed(1)}, ${y1.toFixed(1)}] pt`);
          break;
        }
        case "add_shape": {
          const kindName = op.shapeType === "arrow" ? "arrow" : op.shapeType === "rect" ? "box/rectangle" : "line";
          const fillInfo = op.fillColor ? `, fill ${op.fillColor}` : "";
          lines.push(`${n}. **Draw ${kindName}:** from (${op.x0.toFixed(1)}, ${op.y0.toFixed(1)}) to (${op.x1.toFixed(1)}, ${op.y1.toFixed(1)}) pt`);
          lines.push(`   - Stroke ${op.strokeColor} (${op.strokeWidth.toFixed(1)} pt)${fillInfo}`);
          break;
        }
        case "add_image": {
          lines.push(`${n}. **Insert image:** \`${op.imagePath}\``);
          lines.push(
            `   - Target bbox=[${op.x.toFixed(1)}, ${op.y.toFixed(1)}, ${(op.x + op.width).toFixed(1)}, ${(op.y + op.height).toFixed(1)}] pt (${op.width.toFixed(1)} × ${op.height.toFixed(1)} pt)`,
          );
          break;
        }
      }
    });
    lines.push("");
  }
}

export function buildAgentSyncPrompt(input: AgentSyncPromptInput): string {
  const { figurePath, pageIndex, pageCount, widthPt, heightPt, operations, pages, sources, extraNote, previewImagePath } = input;
  const activePages: PageEditsBundle[] =
    pages && pages.length > 0
      ? pages.filter((p) => p.operations.length > 0).sort((a, b) => a.pageIndex - b.pageIndex)
      : operations.length > 0
        ? [{ pageIndex, widthPt, heightPt, operations }]
        : [];

  const workflowKind = classifySources(sources);
  const hasAnyComments = activePages.some((p) => p.operations.some((op) => op.kind === "comment"));
  const hasAnyEdits = activePages.some((p) => p.operations.some((op) => op.kind !== "comment"));
  const changeNoun =
    hasAnyComments && hasAnyEdits
      ? "visual edits and comments"
      : hasAnyComments
        ? "visual comments/instructions"
        : "visual edits";

  const lines: string[] = [];

  const isDirectSourceDoc = /\.(html|htm|md|tex|svg)$/i.test(figurePath);

  if (isDirectSourceDoc) {
    lines.push(
      `Please update \`${figurePath}\` directly to apply these ${changeNoun} made in Paseo Vector Studio:`,
    );
  } else if (workflowKind === "script") {
    lines.push(
      `Please update the source script that generates \`${figurePath}\` to apply these ${changeNoun} made in Paseo Vector Studio (and re-render the PDF):`,
    );
  } else if (workflowKind === "document") {
    lines.push(
      `Please update the source document/template that generates \`${figurePath}\` to apply these ${changeNoun} made in Paseo Vector Studio (and re-render the PDF):`,
    );
  } else {
    lines.push(
      `Please apply these ${changeNoun} made in Paseo Vector Studio for \`${figurePath}\` (update its generating source if one exists in the workspace, or update the PDF directly):`,
    );
  }
  lines.push("");

  const pageSummary =
    activePages.length > 1
      ? ` (pages ${activePages.map((p) => p.pageIndex + 1).join(", ")} of ${pageCount})`
      : pageCount > 1
        ? ` (page ${(activePages[0]?.pageIndex ?? pageIndex) + 1} of ${pageCount})`
        : "";
  lines.push(`- **Document:** \`${figurePath}\`${pageSummary}`);
  lines.push(`- **Page size:** ${widthPt.toFixed(1)} × ${heightPt.toFixed(1)} pt (PDF coordinates: origin top-left, +x right, +y down)`);

  if (sources.length > 0) {
    lines.push("- **Likely source file(s):**");
    for (const s of sources.slice(0, 4)) {
      const sample = s.sampleLines.length > 0 ? ` (lines ${s.sampleLines.map((l) => l.line).join(", ")})` : "";
      lines.push(`  - \`${s.path}\`${sample} — ${s.reasons.join("; ")}`);
    }
  }

  if (previewImagePath) {
    const pinHint = hasAnyComments ? " — numbered amber pins correspond to the Visual Instructions below" : "";
    lines.push(`- **Target visual preview PNG:** \`${previewImagePath}\` (inspect this image to see the exact desired appearance${pinHint})`);
  }

  lines.push("");

  if (activePages.length <= 1) {
    const single = activePages[0];
    if (single) {
      appendOperationsSection(lines, single.operations, single.widthPt, single.heightPt, "###");
    }
  } else {
    for (const p of activePages) {
      lines.push(`## Page ${p.pageIndex + 1} of ${pageCount}`);
      if (p.previewImagePath) {
        lines.push(`- **Page ${p.pageIndex + 1} target preview PNG:** \`${p.previewImagePath}\``);
      }
      lines.push("");
      appendOperationsSection(lines, p.operations, p.widthPt, p.heightPt, "###");
    }
  }

  if (extraNote && extraNote.trim()) {
    lines.push("### Additional Notes");
    lines.push(extraNote.trim());
    lines.push("");
  }

  if (isDirectSourceDoc) {
    lines.push(`Please apply these edits cleanly directly in \`${figurePath}\`.`);
  } else if (workflowKind === "script") {
    lines.push("Please update the generating code cleanly (so future re-runs preserve these changes) and re-generate the PDF.");
  } else if (workflowKind === "document") {
    lines.push("Please update the source document/template cleanly and rebuild the PDF.");
  } else {
    lines.push("Please apply these changes cleanly to the source or PDF.");
  }

  return lines.join("\n");
}
