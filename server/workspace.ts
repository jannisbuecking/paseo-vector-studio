import { existsSync } from "node:fs";
import { copyFile, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { editOperationSchema, type EditOperation, type FigureEntry, type PageOpAction, type SourceMatch, type WorkspaceImageEntry } from "../shared/contracts";
import { backupPathFor, sidecarPathFor } from "./paths";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  "dist",
  "build",
  ".cache",
  ".next",
  "target",
  ".fignimble",
]);

const SOURCE_EXTS = new Set([
  // Data / plotting scripts
  ".py",
  ".r",
  ".R",
  ".ipynb",
  ".jl",
  ".m",
  // Document / paper / slide deck sources
  ".tex",
  ".typ",
  ".qmd",
  ".rmd",
  ".Rmd",
  ".md",
  ".mdx",
  // Web / HTML / React-PDF / Playwright / WeasyPrint / vector sources
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".tsx",
  ".jsx",
  ".ts",
  ".js",
  ".svg",
]);

const SUPPORTED_EXT_MAP: Record<string, FigureEntry["ext"]> = {
  ".pdf": "pdf",
  ".svg": "svg",
  ".html": "html",
  ".htm": "html",
  ".md": "md",
  ".tex": "tex",
};

export async function listWorkspaceFigures(root: string, query?: string): Promise<{ figures: FigureEntry[]; total: number }> {
  const results: FigureEntry[] = [];
  const q = query?.trim().toLowerCase() ?? "";

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 8 || results.length >= 400) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (ent.name.startsWith(".") && ent.name !== ".") continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        await walk(full, depth + 1);
      } else if (ent.isFile()) {
        const lower = ent.name.toLowerCase();
        if (lower.endsWith(".orig.pdf")) continue;
        const ext = extname(lower);
        const mappedExt = SUPPORTED_EXT_MAP[ext];
        if (!mappedExt) continue;
        const rel = relative(root, full).split(sep).join("/");
        if (q && !rel.toLowerCase().includes(q)) continue;
        const st = await stat(full).catch(() => null);
        if (!st) continue;
        const folder = dirname(rel) === "." ? "" : dirname(rel);
        results.push({
          path: rel,
          name: ent.name,
          folder,
          ext: mappedExt,
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
          hasEdits: existsSync(sidecarPathFor(full)),
          hasBackup: existsSync(backupPathFor(full)),
        });
      }
    }
  }

  await walk(root, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { figures: results.slice(0, 120), total: results.length };
}

export async function readAllSidecarPages(
  absPath: string,
): Promise<{ pages: Record<string, EditOperation[]>; isFresh: boolean }> {
  const scPath = sidecarPathFor(absPath);
  if (!existsSync(scPath)) return { pages: {}, isFresh: false };
  try {
    const raw = JSON.parse(await readFile(scPath, "utf8")) as {
      savedMtimeMs?: number;
      pages?: Record<string, unknown>;
      operations?: unknown;
    };
    const st = await stat(absPath).catch(() => null);
    if (st && typeof raw.savedMtimeMs === "number" && st.mtimeMs > raw.savedMtimeMs + 2000) {
      return { pages: {}, isFresh: false };
    }
    const pages: Record<string, EditOperation[]> = {};
    if (raw.pages && typeof raw.pages === "object") {
      for (const [k, list] of Object.entries(raw.pages)) {
        if (!Array.isArray(list)) continue;
        const parsed: EditOperation[] = [];
        for (const item of list) {
          const ok = editOperationSchema.safeParse(item);
          if (ok.success) parsed.push(ok.data);
        }
        if (parsed.length > 0) pages[k] = parsed;
      }
    } else if (Array.isArray(raw.operations)) {
      const parsed: EditOperation[] = [];
      for (const item of raw.operations) {
        const ok = editOperationSchema.safeParse(item);
        if (ok.success) parsed.push(ok.data);
      }
      if (parsed.length > 0) pages["0"] = parsed;
    }
    return { pages, isFresh: true };
  } catch {
    return { pages: {}, isFresh: false };
  }
}

export async function readSidecarState(
  absPath: string,
  pageIndex: number,
): Promise<{ operations: EditOperation[]; isFresh: boolean }> {
  const all = await readAllSidecarPages(absPath);
  return { operations: all.pages[String(pageIndex)] ?? [], isFresh: all.isFresh };
}

export async function writeSidecarOperations(
  absPath: string,
  relPath: string,
  pageIndex: number,
  operations: EditOperation[],
  pagesOverride?: Record<string, EditOperation[]>,
): Promise<string> {
  const scPath = sidecarPathFor(absPath);
  const st = await stat(absPath).catch(() => null);
  let doc: { figure: string; updatedAt: string; savedMtimeMs?: number; pages: Record<string, EditOperation[]> } = {
    figure: relPath,
    updatedAt: new Date().toISOString(),
    savedMtimeMs: st?.mtimeMs,
    pages: {},
  };
  if (pagesOverride) {
    for (const [k, list] of Object.entries(pagesOverride)) {
      if (Array.isArray(list) && list.length > 0) doc.pages[k] = list;
    }
  } else {
    if (existsSync(scPath)) {
      try {
        const existing = JSON.parse(await readFile(scPath, "utf8")) as { pages?: Record<string, EditOperation[]> };
        if (existing.pages && typeof existing.pages === "object") {
          doc.pages = existing.pages;
        }
      } catch {
        // Overwrite malformed sidecar
      }
    }
    if (operations.length > 0) {
      doc.pages[String(pageIndex)] = operations;
    } else {
      delete doc.pages[String(pageIndex)];
    }
  }
  const hasAnyOps = Object.values(doc.pages).some((list) => Array.isArray(list) && list.length > 0);
  if (!hasAnyOps) {
    if (existsSync(scPath)) {
      await unlink(scPath).catch(() => {});
    }
    return scPath;
  }
  doc.updatedAt = new Date().toISOString();
  if (st) doc.savedMtimeMs = st.mtimeMs;
  await writeFile(scPath, JSON.stringify(doc, null, 2) + "\n", "utf8");
  return scPath;
}

export async function revertFigureBackup(absPath: string): Promise<boolean> {
  const backup = backupPathFor(absPath);
  if (!existsSync(backup)) return false;
  await copyFile(backup, absPath);
  const scPath = sidecarPathFor(absPath);
  if (existsSync(scPath)) {
    await unlink(scPath).catch(() => {});
  }
  return true;
}

export async function findLikelySourceScripts(root: string, relFigurePath: string, searchTerms: string[]): Promise<SourceMatch[]> {
  const base = basename(relFigurePath);
  const stem = base.replace(/\.(pdf|svg|html|htm|md|tex)$/i, "");
  const cleanTerms = searchTerms
    .map((t) => t.trim())
    .filter((t) => t.length >= 4 && t.length <= 80)
    .slice(0, 8);

  const matches: SourceMatch[] = [];
  const normRelTarget = relFigurePath.split("\\").join("/");
  const isDirectTextSource = /\.(html|htm|md|tex|svg)$/i.test(normRelTarget);
  if (isDirectTextSource) {
    matches.push({
      path: normRelTarget,
      score: 200,
      reasons: ["opened source file directly"],
      sampleLines: [],
    });
  }
  let filesScanned = 0;

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 7 || filesScanned >= 600) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (ent.name.startsWith(".")) continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        await walk(full, depth + 1);
      } else if (ent.isFile()) {
        const ext = extname(ent.name);
        if (!SOURCE_EXTS.has(ext)) continue;
        filesScanned++;
        const st = await stat(full).catch(() => null);
        if (!st || st.size > 800_000) continue;
        const content = await readFile(full, "utf8").catch(() => "");
        if (!content) continue;

        let score = 0;
        const reasons: string[] = [];
        const sampleLines: { line: number; text: string }[] = [];
        const lines = content.split("\n");

        const checkTerm = (needle: string, weight: number, label: string) => {
          const lowNeedle = needle.toLowerCase();
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].toLowerCase().includes(lowNeedle)) {
              score += weight;
              if (!reasons.includes(label)) reasons.push(label);
              if (sampleLines.length < 4 && !sampleLines.some((s) => s.line === i + 1)) {
                sampleLines.push({ line: i + 1, text: lines[i].trim().slice(0, 120) });
              }
              return;
            }
          }
        };

        checkTerm(base, 12, `mentions "${base}"`);
        if (stem.length >= 4) checkTerm(stem, 8, `mentions "${stem}"`);
        for (const term of cleanTerms) {
          checkTerm(term, 5, `contains label "${term.slice(0, 32)}"`);
        }

        if (score > 0) {
          const relMatch = relative(root, full).split(sep).join("/");
          if (isDirectTextSource && relMatch === normRelTarget) continue;
          matches.push({
            path: relMatch,
            score,
            reasons: reasons.slice(0, 4),
            sampleLines,
          });
        }
      }
    }
  }

  await walk(root, 0);
  matches.sort((a, b) => b.score - a.score);
  return matches.slice(0, 6);
}

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".svg"]);

export async function listWorkspaceImages(root: string, query?: string): Promise<WorkspaceImageEntry[]> {
  const results: WorkspaceImageEntry[] = [];
  const q = query?.trim().toLowerCase() ?? "";

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 7 || results.length >= 200) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (ent.name.startsWith(".")) continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        await walk(full, depth + 1);
      } else if (ent.isFile()) {
        const ext = extname(ent.name).toLowerCase();
        if (!IMAGE_EXTS.has(ext)) continue;
        const rel = relative(root, full).split(sep).join("/");
        if (q && !rel.toLowerCase().includes(q)) continue;
        const st = await stat(full).catch(() => null);
        if (!st || st.size > 25 * 1024 * 1024) continue;
        const folder = dirname(rel) === "." ? "" : dirname(rel);
        results.push({
          path: rel,
          name: ent.name,
          folder,
          ext: ext.slice(1),
          sizeBytes: st.size,
        });
      }
    }
  }

  await walk(root, 0);
  results.sort((a, b) => a.path.localeCompare(b.path));
  return results.slice(0, 80);
}

/** Remap page keys in sidecar `.figedit.json` after a page reorder/insert/duplicate/delete so edits follow their pages! */
export function remapPageOperationsMap(
  pages: Record<string, EditOperation[]>,
  pageIndex: number,
  action: PageOpAction,
): Record<string, EditOperation[]> {
  const out: Record<string, EditOperation[]> = {};
  for (const [k, ops] of Object.entries(pages)) {
    const idx = Number(k);
    if (!Number.isInteger(idx) || !ops || ops.length === 0) continue;
    if (action === "delete") {
      if (idx === pageIndex) continue;
      out[String(idx > pageIndex ? idx - 1 : idx)] = ops;
    } else if (action === "insert_blank") {
      out[String(idx > pageIndex ? idx + 1 : idx)] = ops;
    } else if (action === "duplicate") {
      if (idx === pageIndex) {
        out[String(pageIndex)] = ops;
        // Also copy edits onto the duplicated page so backup+sidecar replay matches the duplicated PDF page!
        out[String(pageIndex + 1)] = ops.map((op) =>
          op.kind === "add_text" || op.kind === "comment" || op.kind === "add_shape" || op.kind === "add_image"
            ? { ...op, id: `${op.id}_dup` }
            : { ...op },
        );
      } else {
        out[String(idx > pageIndex ? idx + 1 : idx)] = ops;
      }
    } else if (action === "move_up" && pageIndex > 0) {
      if (idx === pageIndex) out[String(pageIndex - 1)] = ops;
      else if (idx === pageIndex - 1) out[String(pageIndex)] = ops;
      else out[String(idx)] = ops;
    } else if (action === "move_down") {
      if (idx === pageIndex) out[String(pageIndex + 1)] = ops;
      else if (idx === pageIndex + 1) out[String(pageIndex)] = ops;
      else out[String(idx)] = ops;
    } else {
      // rotate_cw / rotate_ccw: edits stay on same index (clear rotated page's coordinate-bound edits)
      if (idx === pageIndex && (action === "rotate_cw" || action === "rotate_ccw")) continue;
      out[String(idx)] = ops;
    }
  }
  return out;
}
