import { existsSync } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  findSourcesRpc,
  inspectFigureRpc,
  listFiguresRpc,
  listImagesRpc,
  pageOpRpc,
  previewFigureRpc,
  readHtmlRpc,
  revertFigureRpc,
  saveFigureRpc,
  savePreviewPngRpc,
  searchFigureAttachmentsRpc,
  thumbnailsRpc,
  type EditOperation,
  type PageThumbnail,
  type RegionCandidate,
  type TextElement,
} from "./shared/contracts";
import { backupPathFor, editedCopyPathFor, resolveWorkspaceFile, sidecarPathFor, workspaceRoot } from "./server/paths";
import { bundleHtmlForLivePreview } from "./server/html-bundle";
import { FigureWorkerClient } from "./server/worker-client";
import {
  findLikelySourceScripts,
  listWorkspaceFigures,
  listWorkspaceImages,
  readAllSidecarPages,
  readSidecarState,
  remapPageOperationsMap,
  revertFigureBackup,
  writeSidecarOperations,
} from "./server/workspace";

interface WorkerInspectResult {
  pageCount: number;
  pageIndex: number;
  widthPt: number;
  heightPt: number;
  imageWidth: number;
  imageHeight: number;
  imageDataUri: string;
  texts: TextElement[];
  regions: RegionCandidate[];
}

interface WorkerPreviewResult {
  imageWidth: number;
  imageHeight: number;
  imageDataUri: string;
  imageBase64: string;
}

interface WorkerSaveResult {
  savedPath: string;
  backupPath: string | null;
  createdBackup: boolean;
}

interface WorkerThumbnailsResult {
  pageCount: number;
  thumbnails: PageThumbnail[];
}

interface WorkerPageOpResult {
  pageCount: number;
  newPageIndex: number;
  createdBackup: boolean;
}

/** Securely resolve any workspace-relative image paths inside `add_image` operations before passing to Python. */
async function enrichOperationsWithAbsImages(
  root: string,
  ops: readonly EditOperation[],
): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  for (const op of ops) {
    if (op.kind === "add_image") {
      const resolved = await resolveWorkspaceFile(root, op.imagePath);
      out.push({ ...op, absImagePath: resolved.absPath });
    } else {
      out.push(op as unknown as Record<string, unknown>);
    }
  }
  return out;
}

export default function contribute(server: PluginServerContext) {
  const worker = new FigureWorkerClient();

  server.handle(listFiguresRpc, async ({ workspaceId, query }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    return listWorkspaceFigures(root, query);
  });

  server.handle(inspectFigureRpc, async ({ workspaceId, path, pageIndex, dpi }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const { absPath, relPath } = await resolveWorkspaceFile(root, path);
    const backup = backupPathFor(absPath);
    const hasBackup = existsSync(backup);
    const allSidecar = await readAllSidecarPages(absPath);
    // Use original backup only when our sidecar matches the current file (not regenerated externally by an agent)
    const useBackup = hasBackup && allSidecar.isFresh;
    const sourceFile = useBackup ? backup : absPath;
    if (!existsSync(sourceFile)) {
      throw new Error(`File not found: ${relPath}`);
    }
    const srcStat = await stat(sourceFile).catch(() => null);
    const inspected = await worker.call<WorkerInspectResult>("inspect", {
      filePath: sourceFile,
      pageIndex,
      dpi,
    });
    const rawSaved = allSidecar.isFresh ? (allSidecar.pages[String(inspected.pageIndex)] ?? []) : [];
    // Prune any stale text operations whose original text no longer exists at that id/bbox
    const textMap = new Map(inspected.texts.map((t) => [t.id, t]));
    const savedOperations = rawSaved.filter((op) => {
      if (op.kind === "delete_text") {
        const cur = textMap.get(op.id);
        return Boolean(cur && cur.text === op.text);
      }
      if (op.kind === "edit_text") {
        const cur = textMap.get(op.id);
        return Boolean(cur && cur.text === op.originalText);
      }
      return true;
    });
    const allPagesOperations: Record<string, typeof savedOperations> = allSidecar.isFresh ? { ...allSidecar.pages } : {};
    if (savedOperations.length > 0) {
      allPagesOperations[String(inspected.pageIndex)] = savedOperations;
    } else {
      delete allPagesOperations[String(inspected.pageIndex)];
    }
    const sidecarRel = relative(root, sidecarPathFor(absPath)).split(sep).join("/");
    return {
      path: relPath,
      ...inspected,
      savedOperations,
      allPagesOperations,
      hasBackup: useBackup,
      sidecarPath: sidecarRel,
      sourceMtimeMs: Math.round(srcStat?.mtimeMs ?? Date.now()),
    };
  });

  server.handle(previewFigureRpc, async ({ workspaceId, path, pageIndex, dpi, operations, showCommentPins }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const { absPath } = await resolveWorkspaceFile(root, path);
    const backup = backupPathFor(absPath);
    const sidecar = await readSidecarState(absPath, pageIndex);
    const sourceFile = existsSync(backup) && sidecar.isFresh ? backup : absPath;
    const enrichedOps = await enrichOperationsWithAbsImages(root, operations);
    return worker.call<WorkerPreviewResult>("preview", {
      filePath: sourceFile,
      pageIndex,
      dpi,
      operations: enrichedOps,
      showCommentPins: Boolean(showCommentPins),
    });
  });

  server.handle(saveFigureRpc, async ({ workspaceId, path, pageIndex, mode, customOutputPath, operations, pagesOperations }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const { absPath, relPath } = await resolveWorkspaceFile(root, path);
    const backup = backupPathFor(absPath);
    const allSidecar = await readAllSidecarPages(absPath);
    const hasFreshBackup = existsSync(backup) && allSidecar.isFresh;
    const sourceFile = hasFreshBackup ? backup : absPath;
    const isNonPdfSource = !absPath.toLowerCase().endsWith(".pdf");

    let targetAbs: string;
    let isOverwrite = false;
    if (customOutputPath && customOutputPath.trim()) {
      let cleaned = customOutputPath.trim();
      if (!cleaned.toLowerCase().endsWith(".pdf")) cleaned += ".pdf";
      if (cleaned.toLowerCase().endsWith(".orig.pdf")) {
        throw new Error("Cannot Save As over a reserved .orig.pdf backup file.");
      }
      const resolved = await resolveWorkspaceFile(root, cleaned);
      await mkdir(dirname(resolved.absPath), { recursive: true });
      targetAbs = resolved.absPath;
      isOverwrite = targetAbs === absPath && !isNonPdfSource;
    } else {
      targetAbs = mode === "copy" || isNonPdfSource ? editedCopyPathFor(absPath) : absPath;
      isOverwrite = mode === "overwrite" && !isNonPdfSource;
    }

    if (!existsSync(sourceFile)) {
      throw new Error(`Source file not found: ${relPath}`);
    }

    // Merge all pages' saved edits with the client's multi-page map and current page's edits
    const mergedPages: Record<string, typeof operations> = allSidecar.isFresh ? { ...allSidecar.pages } : {};
    if (pagesOperations) {
      for (const [k, list] of Object.entries(pagesOperations)) {
        if (list.length > 0) mergedPages[k] = list;
        else delete mergedPages[k];
      }
    }
    if (operations.length > 0) {
      mergedPages[String(pageIndex)] = operations;
    } else {
      delete mergedPages[String(pageIndex)];
    }

    const enrichedCurrent = await enrichOperationsWithAbsImages(root, operations);
    const enrichedPages: Record<string, Array<Record<string, unknown>>> = {};
    for (const [k, list] of Object.entries(mergedPages)) {
      enrichedPages[k] = await enrichOperationsWithAbsImages(root, list);
    }

    const saved = await worker.call<WorkerSaveResult>("save", {
      filePath: sourceFile,
      outputPath: targetAbs,
      backupPath: isOverwrite ? backup : null,
      refreshBackup: isOverwrite && !hasFreshBackup,
      pageIndex,
      operations: enrichedCurrent,
      pagesOperations: enrichedPages,
    });

    const sidecarAbs = await writeSidecarOperations(absPath, relPath, pageIndex, operations, mergedPages);
    return {
      savedPath: relative(root, saved.savedPath).split(sep).join("/"),
      backupPath: saved.backupPath ? relative(root, saved.backupPath).split(sep).join("/") : null,
      sidecarPath: relative(root, sidecarAbs).split(sep).join("/"),
      createdBackup: saved.createdBackup,
    };
  });

  server.handle(revertFigureRpc, async ({ workspaceId, path }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const { absPath, relPath } = await resolveWorkspaceFile(root, path);
    const reverted = await revertFigureBackup(absPath);
    return { reverted, path: relPath };
  });

  server.handle(findSourcesRpc, async ({ workspaceId, path, searchTerms }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const { relPath } = await resolveWorkspaceFile(root, path);
    const matches = await findLikelySourceScripts(root, relPath, searchTerms);
    return { matches };
  });

  server.handle(savePreviewPngRpc, async ({ workspaceId, path, imageBase64, pageNumber }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const { absPath } = await resolveWorkspaceFile(root, path);
    const previewDir = join(dirname(absPath), ".figedit");
    await mkdir(previewDir, { recursive: true });
    const stem = basename(absPath).replace(/\.(pdf|svg|html|htm|md|tex)$/i, "");
    const suffix = pageNumber ? `_p${pageNumber}_target_preview.png` : "_target_preview.png";
    const outAbs = join(previewDir, `${stem}${suffix}`);
    await writeFile(outAbs, Buffer.from(imageBase64, "base64"));
    return { previewPath: relative(root, outAbs).split(sep).join("/") };
  });

  server.handle(thumbnailsRpc, async ({ workspaceId, path, maxPages }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const { absPath, relPath } = await resolveWorkspaceFile(root, path);
    if (!existsSync(absPath)) {
      throw new Error(`File not found: ${relPath}`);
    }
    return worker.call<WorkerThumbnailsResult>("thumbnails", {
      filePath: absPath,
      maxPages,
    });
  });

  server.handle(pageOpRpc, async ({ workspaceId, path, pageIndex, action, pagesOperations }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const { absPath, relPath } = await resolveWorkspaceFile(root, path);
    if (!existsSync(absPath)) {
      throw new Error(`File not found: ${relPath}`);
    }
    if (!absPath.toLowerCase().endsWith(".pdf")) {
      throw new Error("Page operations are only supported for PDF files (save/export as PDF first).");
    }
    const backup = backupPathFor(absPath);
    const allSidecar = await readAllSidecarPages(absPath);
    const hasFreshBackup = existsSync(backup) && allSidecar.isFresh;

    // Merge any unsaved in-memory client edits with existing sidecar edits BEFORE remapping so page ops never lose edits!
    const combinedPages: Record<string, EditOperation[]> = allSidecar.isFresh ? { ...allSidecar.pages } : {};
    if (pagesOperations) {
      for (const [k, list] of Object.entries(pagesOperations)) {
        if (list.length > 0) combinedPages[k] = list;
        else delete combinedPages[k];
      }
    }

    // Apply page operation to the live PDF (creating backup on first edit if needed)
    const res = await worker.call<WorkerPageOpResult>("page_op", {
      filePath: absPath,
      outputPath: absPath,
      backupPath: backup,
      pageIndex,
      action,
    });

    // If a fresh backup exists (meaning future edits replay from backup), keep backup's page order in sync!
    if (hasFreshBackup) {
      await worker.call<WorkerPageOpResult>("page_op", {
        filePath: backup,
        outputPath: backup,
        backupPath: null,
        pageIndex,
        action,
      });
    }

    // Remap sidecar page indices so existing + unsaved edits follow moved/inserted/duplicated/deleted pages!
    if (Object.keys(combinedPages).length > 0) {
      const remapped = remapPageOperationsMap(combinedPages, pageIndex, action);
      await writeSidecarOperations(absPath, relPath, res.newPageIndex, remapped[String(res.newPageIndex)] ?? [], remapped);
    }

    return res;
  });

  server.handle(listImagesRpc, async ({ workspaceId, query }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const images = await listWorkspaceImages(root, query);
    return { images };
  });

  server.handle(readHtmlRpc, async ({ workspaceId, path }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const { absPath, relPath } = await resolveWorkspaceFile(root, path);
    if (!existsSync(absPath)) {
      throw new Error(`File not found: ${relPath}`);
    }
    const bundled = await bundleHtmlForLivePreview(root, absPath);
    return {
      path: relPath,
      ...bundled,
    };
  });

  server.handle(searchFigureAttachmentsRpc, async () => {
    return { items: [] };
  });

  return () => {
    worker.dispose();
  };
}
