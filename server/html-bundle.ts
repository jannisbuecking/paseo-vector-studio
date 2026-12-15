import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { resolveWorkspaceFile } from "./paths";

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

function isLocalRelativeUrl(url: string): boolean {
  const u = url.trim();
  if (!u || u.startsWith("#") || u.startsWith("data:") || u.startsWith("blob:") || u.startsWith("mailto:") || u.startsWith("javascript:")) {
    return false;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(u) || u.startsWith("//")) return false;
  return true;
}

/**
 * Read an HTML file and inline any sibling workspace CSS, JS, and image assets
 * so multi-file HTML prototypes render 100% live inside a sandboxed iframe srcdoc.
 */
export async function bundleHtmlForLivePreview(
  workspaceRootDir: string,
  absHtmlPath: string,
): Promise<{ html: string; linkedFiles: string[]; mtimeMs: number }> {
  const st = await stat(absHtmlPath);
  let html = await readFile(absHtmlPath, "utf8");
  const baseDir = dirname(absHtmlPath);
  const linkedFiles = new Set<string>();

  async function resolveLocal(rawRef: string): Promise<{ absPath: string; relPath: string } | null> {
    const cleanRef = rawRef.split("?")[0].split("#")[0].trim();
    if (!isLocalRelativeUrl(cleanRef)) return null;
    try {
      const candidate = resolve(baseDir, cleanRef);
      const res = await resolveWorkspaceFile(workspaceRootDir, candidate);
      if (!existsSync(res.absPath)) return null;
      return res;
    } catch {
      return null;
    }
  }

  // 1. Inline <link rel="stylesheet" href="...">
  const linkMatches = [...html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi)];
  for (const m of linkMatches) {
    const tag = m[0];
    const hrefM = tag.match(/\bhref=["']([^"']+)["']/i);
    if (!hrefM) continue;
    const target = await resolveLocal(hrefM[1]);
    if (!target) continue;
    try {
      const css = await readFile(target.absPath, "utf8");
      linkedFiles.add(target.relPath);
      html = html.replace(tag, `<style data-inlined-from="${target.relPath}">\n${css}\n</style>`);
    } catch {
      // Leave tag untouched if unreadable
    }
  }

  // 2. Inline <script src="..."></script>
  const scriptMatches = [...html.matchAll(/<script\b([^>]*)\bsrc=["']([^"']+)["']([^>]*)>\s*<\/script>/gi)];
  for (const m of scriptMatches) {
    const [full, before, src, after] = m;
    const target = await resolveLocal(src);
    if (!target) continue;
    try {
      const js = await readFile(target.absPath, "utf8");
      linkedFiles.add(target.relPath);
      // Escape literal </script> inside JS string literals so HTML parser doesn't close early
      const safeJs = js.replace(/<\/script>/gi, "<\\/script>");
      html = html.replace(full, `<script${before}${after} data-inlined-from="${target.relPath}">\n${safeJs}\n</script>`);
    } catch {
      // Leave tag untouched
    }
  }

  // 3. Inline local <img src="..."> as data URIs (capped at 5MB per image)
  const imgMatches = [...html.matchAll(/(<img\b[^>]*\bsrc=)(["'])([^"']+)\2/gi)];
  for (const m of imgMatches) {
    const [full, prefix, quote, src] = m;
    const target = await resolveLocal(src);
    if (!target) continue;
    try {
      const ist = await stat(target.absPath);
      if (ist.size > 5 * 1024 * 1024) continue;
      const mime = MIME_BY_EXT[extname(target.absPath).toLowerCase()];
      if (!mime) continue;
      const b64 = (await readFile(target.absPath)).toString("base64");
      html = html.replace(full, `${prefix}${quote}data:${mime};base64,${b64}${quote}`);
    } catch {
      // Ignore unreadable image
    }
  }

  return {
    html,
    linkedFiles: [...linkedFiles],
    mtimeMs: Math.round(st.mtimeMs),
  };
}
