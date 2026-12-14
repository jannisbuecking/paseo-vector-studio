import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";

const WORKSPACE_PAGE_SIZE = 200;
const MAX_WORKSPACE_PAGES = 50;

export async function workspaceRoot(paseo: PluginHandlerContext["paseo"], workspaceId: string): Promise<string> {
  let cursor: string | undefined;
  for (let page = 0; page < MAX_WORKSPACE_PAGES; page++) {
    const result = await paseo.workspaces.list({
      filter: { query: workspaceId },
      page: { limit: WORKSPACE_PAGE_SIZE, ...(cursor ? { cursor } : {}) },
    });
    const workspace = result.entries.find((entry) => entry.id === workspaceId);
    if (workspace) {
      const directory = workspace.workspaceDirectory || workspace.projectRootPath;
      if (!directory) throw new Error(`Workspace ${workspaceId} has no directory.`);
      return realpath(directory);
    }
    const next = result.pageInfo?.nextCursor ?? undefined;
    if (!result.pageInfo?.hasMore || !next || next === cursor) break;
    cursor = next;
  }
  throw new Error(`Workspace not found: ${workspaceId}`);
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function resolveRealOrNearestAncestor(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch {
    const parts: string[] = [];
    let cur = target;
    while (true) {
      const parent = dirname(cur);
      if (parent === cur) return target;
      parts.unshift(basename(cur));
      cur = parent;
      try {
        const realParent = await realpath(cur);
        return resolve(realParent, ...parts);
      } catch {
        // Keep walking up until an existing ancestor is found
      }
    }
  }
}

export async function resolveWorkspaceFile(root: string, relOrAbsPath: string): Promise<{ absPath: string; relPath: string }> {
  const normalizedRoot = await realpath(root);
  const candidate = isAbsolute(relOrAbsPath) ? resolve(relOrAbsPath) : resolve(normalizedRoot, relOrAbsPath);
  const realTarget = await resolveRealOrNearestAncestor(candidate);
  if (!isInside(normalizedRoot, realTarget)) {
    throw new Error(`Path is outside workspace: ${relOrAbsPath}`);
  }
  const relPath = relative(normalizedRoot, realTarget).split(sep).join("/");
  return { absPath: realTarget, relPath };
}

export function backupPathFor(absPath: string): string {
  const dir = dirname(absPath);
  const base = basename(absPath);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return resolve(dir, `${base}.orig.pdf`);
  return resolve(dir, `${base.slice(0, dot)}.orig.pdf`);
}

export function editedCopyPathFor(absPath: string): string {
  const dir = dirname(absPath);
  const base = basename(absPath);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return resolve(dir, `${base}_edited.pdf`);
  return resolve(dir, `${base.slice(0, dot)}_edited.pdf`);
}

export function sidecarPathFor(absPath: string): string {
  const dir = dirname(absPath);
  const base = basename(absPath);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return resolve(dir, `${base}.figedit.json`);
  return resolve(dir, `${base.slice(0, dot)}.figedit.json`);
}
