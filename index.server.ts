import { existsSync } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  findSourcesRpc,
  inspectFigureRpc,
  listFiguresRpc,
  previewFigureRpc,
  revertFigureRpc,
  saveFigureRpc,
  savePreviewPngRpc,
  searchFigureAttachmentsRpc,
  type RegionCandidate,
  type TextElement,
} from "./shared/contracts";
import { backupPathFor, editedCopyPathFor, resolveWorkspaceFile, sidecarPathFor, workspaceRoot } from "./server/paths";
import { FigureWorkerClient } from "./server/worker-client";
import {
  findLikelySourceScripts,
  listWorkspaceFigures,
  readAllSidecarPages,
  readSidecarState,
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
    return worker.call<WorkerPreviewResult>("preview", {
      filePath: sourceFile,
      pageIndex,
      dpi,
      operations,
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
    const isSvg = absPath.toLowerCase().endsWith(".svg");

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
      isOverwrite = targetAbs === absPath && !isSvg;
    } else {
      targetAbs = mode === "copy" || isSvg ? editedCopyPathFor(absPath) : absPath;
      isOverwrite = mode === "overwrite" && !isSvg;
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

    const saved = await worker.call<WorkerSaveResult>("save", {
      filePath: sourceFile,
      outputPath: targetAbs,
      backupPath: isOverwrite ? backup : null,
      refreshBackup: isOverwrite && !hasFreshBackup,
      pageIndex,
      operations,
      pagesOperations: mergedPages,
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

  server.handle(savePreviewPngRpc, async ({ workspaceId, path, imageBase64 }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const { absPath } = await resolveWorkspaceFile(root, path);
    const previewDir = join(dirname(absPath), ".figedit");
    await mkdir(previewDir, { recursive: true });
    const stem = basename(absPath).replace(/\.(pdf|svg)$/i, "");
    const outAbs = join(previewDir, `${stem}_target_preview.png`);
    await writeFile(outAbs, Buffer.from(imageBase64, "base64"));
    return { previewPath: relative(root, outAbs).split(sep).join("/") };
  });

  server.handle(searchFigureAttachmentsRpc, async () => {
    return { items: [] };
  });

  return () => {
    worker.dispose();
  };
}
