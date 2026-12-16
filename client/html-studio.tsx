import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, PanResponder, Pressable, Text, View, useWindowDimensions } from "react-native";
import type { PluginHostProps, PluginTab } from "@getpaseo/plugin/client";
import { useComposers, usePaseo, useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { readHtmlRpc } from "../shared/contracts";
import {
  agentStatusLabel,
  pickDefaultRecipient,
  sendEditsToAgent,
  workspaceRecipients,
  type WorkspaceAgentInfo,
} from "./agent-sync";
import { ColorPickerRow } from "./color-picker";
import { setWebCursor } from "./web-gestures";

// Minimal structural DOM typings (tsconfig uses ES2023 without lib.dom)
interface DomRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

interface DomStyleLike {
  [key: string]: string;
}

interface DomElLike {
  tagName?: string;
  id?: string;
  className?: string | { baseVal?: string };
  textContent?: string | null;
  innerText?: string;
  value?: string;
  style: DomStyleLike;
  dataset: Record<string, string | undefined>;
  parentElement?: DomElLike | null;
  children?: { length: number; [idx: number]: DomElLike };
  contentEditable?: string;
  scrollWidth?: number;
  scrollHeight?: number;
  clientWidth?: number;
  clientHeight?: number;
  getBoundingClientRect: () => DomRectLike;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, val: string) => void;
  removeAttribute: (name: string) => void;
  appendChild: (child: DomElLike) => DomElLike;
  remove: () => void;
  focus?: () => void;
  blur?: () => void;
  closest?: (sel: string) => DomElLike | null;
  querySelector?: (sel: string) => DomElLike | null;
  querySelectorAll?: (sel: string) => { length: number; [idx: number]: DomElLike };
  addEventListener: (type: string, fn: (ev: DomEventLike) => void, capture?: boolean) => void;
  removeEventListener: (type: string, fn: (ev: DomEventLike) => void, capture?: boolean) => void;
}

interface DomEventLike {
  target?: unknown;
  clientX?: number;
  clientY?: number;
  deltaX?: number;
  deltaY?: number;
  button?: number;
  key?: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
  stopImmediatePropagation?: () => void;
}

interface DomDocLike {
  title?: string;
  body?: DomElLike | null;
  head?: DomElLike | null;
  documentElement?: DomElLike | null;
  defaultView?: {
    scrollX?: number;
    scrollY?: number;
    innerWidth?: number;
    innerHeight?: number;
    scrollBy?: (x: number, y: number) => void;
    getComputedStyle?: (el: DomElLike) => DomStyleLike;
  } | null;
  createElement: (tag: string) => DomElLike;
  querySelector: (sel: string) => DomElLike | null;
  querySelectorAll: (sel: string) => { length: number; [idx: number]: DomElLike };
  elementFromPoint?: (x: number, y: number) => DomElLike | null;
  addEventListener: (type: string, fn: (ev: DomEventLike) => void, options?: boolean | { capture?: boolean; passive?: boolean }) => void;
  removeEventListener: (type: string, fn: (ev: DomEventLike) => void, options?: boolean | { capture?: boolean; passive?: boolean }) => void;
}

interface DomIframeLike extends DomElLike {
  srcdoc: string;
  sandbox: { value: string };
  contentDocument?: DomDocLike | null;
  contentWindow?: DomDocLike["defaultView"];
}

export type HtmlStudioMode = "browse" | "edit" | "comment";

interface HtmlElementSnapshot {
  text: string;
  isLeaf: boolean;
  textMutated: boolean;
  color: string;
  backgroundColor: string;
  fontSize: string;
  fontWeight: string;
  fontStyle: string;
  textDecoration: string;
  verticalAlign: string;
  display: string;
  computedDisplay: string;
  transform: string;
  transition: string;
}

interface HtmlDomEdit {
  id: string;
  kind: "dom_edit";
  selector: string;
  tag: string;
  originalText: string;
  newText?: string;
  dx: number;
  dy: number;
  color?: string;
  backgroundColor?: string;
  fontSizePx?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  script?: "normal" | "super" | "sub";
  deleted?: boolean;
  viewContext: string;
  original: HtmlElementSnapshot;
}

interface HtmlCommentPin {
  id: string;
  kind: "comment";
  selector: string;
  tag: string;
  targetSnippet: string;
  text: string;
  pageX: number;
  pageY: number;
  viewContext: string;
}

type HtmlStudioChange = HtmlDomEdit | HtmlCommentPin;

interface SelectedDomInfo {
  selector: string;
  tag: string;
  text: string;
  computedColor: string;
  computedBg: string;
  computedFontSizePx: number;
  computedBold: boolean;
  computedItalic: boolean;
  isLeafText: boolean;
}

export interface HtmlStudioViewProps {
  workspaceId: string;
  path: string;
  theme: PluginHostProps["theme"];
  layout: PluginHostProps["layout"];
  revision?: number;
  tab?: PluginTab;
  attachmentSourceId: string;
  onBack?: () => void;
}

function normalizeHex6(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  return null;
}

function extractHtmlColors(html: string | null | undefined): string[] {
  if (!html) return [];
  const counts = new Map<string, number>();
  // Focus on <style> blocks and inline style="" attributes so we capture the page's actual CSS palette
  const cssSources: string[] = [];
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    cssSources.push(m[1]);
  }
  for (const m of html.matchAll(/\bstyle=["']([^"']+)["']/gi)) {
    cssSources.push(m[1]);
  }
  const blob = cssSources.join("\n");
  for (const m of blob.matchAll(/#[0-9a-fA-F]{3,6}\b/g)) {
    const hex = normalizeHex6(m[0]);
    if (hex) counts.set(hex, (counts.get(hex) ?? 0) + 1);
  }
  for (const m of blob.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/gi)) {
    const hex = rgbCssToHex(m[0]);
    counts.set(hex, (counts.get(hex) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([hex]) => hex)
    .slice(0, 18);
}

function basenameOf(p: string): string {
  const parts = p.split("/");
  return parts[parts.length - 1] || p;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function rgbCssToHex(css: string | undefined): string {
  if (!css) return "#111111";
  const s = css.trim();
  if (s.startsWith("#")) return s.toLowerCase();
  const m = s.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!m) return "#111111";
  const toH = (v: string) => Math.max(0, Math.min(255, Number(v))).toString(16).padStart(2, "0");
  return `#${toH(m[1])}${toH(m[2])}${toH(m[3])}`;
}

function classListOf(el: DomElLike): string[] {
  const raw = typeof el.className === "string" ? el.className : el.className?.baseVal ?? "";
  return raw
    .split(/\s+/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0 && !c.startsWith("vs-"));
}

function cssEscapeIdent(ident: string): string {
  return ident.replace(/([^a-zA-Z0-9_-])/g, "\\$1");
}

function buildCssSelector(el: DomElLike, doc: DomDocLike): string {
  const parts: string[] = [];
  let cur: DomElLike | null | undefined = el;
  let depth = 0;
  while (cur && depth < 6) {
    const tag = (cur.tagName || "").toLowerCase();
    if (!tag || tag === "html" || tag === "body") break;
    if (cur.id && /^[a-zA-Z][\w:-]*$/.test(cur.id)) {
      parts.unshift(`#${cssEscapeIdent(cur.id)}`);
      break;
    }
    const classes = classListOf(cur).slice(0, 2);
    let seg = tag;
    if (classes.length > 0) {
      seg += "." + classes.map(cssEscapeIdent).join(".");
    }
    // Disambiguate among same-tag siblings if needed
    const parent: DomElLike | null | undefined = cur.parentElement;
    if (parent && parent.children) {
      let sameTagCount = 0;
      let indexAmongSame = 1;
      for (let i = 0; i < parent.children.length; i++) {
        const sib = parent.children[i];
        if ((sib.tagName || "").toLowerCase() === tag) {
          sameTagCount++;
          if (sib === cur) indexAmongSame = sameTagCount;
        }
      }
      if (sameTagCount > 1) {
        seg += `:nth-of-type(${indexAmongSame})`;
      }
    }
    parts.unshift(seg);
    const candidate = parts.join(" > ");
    try {
      const matched = doc.querySelectorAll(candidate);
      if (matched.length === 1) return candidate;
    } catch {
      // Keep climbing
    }
    cur = parent;
    depth++;
  }
  return parts.join(" > ") || (el.tagName || "div").toLowerCase();
}

function isOverlayNode(el: DomElLike | null | undefined): boolean {
  let cur = el;
  while (cur) {
    if (cur.getAttribute?.("data-vs-overlay") === "1") return true;
    cur = cur.parentElement;
  }
  return false;
}

function getActiveViewContext(doc: DomDocLike | null | undefined): string {
  if (!doc) return "";
  const bits: string[] = [];
  try {
    const activeTabs = doc.querySelectorAll('[aria-selected="true"], .tab.active, .nav-tab.active, .nav-btn.active, button.active');
    const labels: string[] = [];
    for (let i = 0; i < Math.min(activeTabs.length, 3); i++) {
      const txt = (activeTabs[i].textContent || "").replace(/\s+/g, " ").trim();
      if (txt && txt.length <= 48 && !labels.includes(txt)) labels.push(txt);
    }
    if (labels.length > 0) bits.push(`Active tab/view: ${labels.join(" / ")}`);
    const searchInput = doc.querySelector('input[type="search"], input[type="text"]');
    if (searchInput && searchInput.value && searchInput.value.trim()) {
      bits.push(`Search input: "${searchInput.value.trim().slice(0, 40)}"`);
    }
  } catch {
    // Ignore selector errors
  }
  return bits.join(" · ");
}

function buildHtmlAgentPrompt(
  filePath: string,
  linkedFiles: readonly string[],
  changes: readonly HtmlStudioChange[],
  viewport: { width: number; height: number },
  extraNote: string,
): string {
  const comments = changes.filter((c): c is HtmlCommentPin => c.kind === "comment");
  const domEdits = changes.filter((c): c is HtmlDomEdit => c.kind === "dom_edit");

  const lines: string[] = [];
  lines.push(`Please update \`${filePath}\` (and any linked CSS/JS files if applicable) to implement these interactive visual edits and comments made in Paseo Vector Studio:`);
  lines.push("");
  lines.push(`- **HTML file:** \`${filePath}\``);
  if (linkedFiles.length > 0) {
    lines.push(`- **Linked assets loaded:** ${linkedFiles.map((f) => `\`${f}\``).join(", ")}`);
  }
  lines.push(`- **Browser viewport:** ${Math.round(viewport.width)} × ${Math.round(viewport.height)} px`);
  lines.push("");

  if (comments.length > 0) {
    lines.push("### Visual Instructions / Comments");
    lines.push("");
    comments.forEach((c, idx) => {
      const ctx = c.viewContext ? ` (${c.viewContext})` : "";
      lines.push(`${idx + 1}. **[Pin #${idx + 1}]**: ${c.text.trim() || "(inspect this element)"}`);
      lines.push(`   - Target element: \`${c.selector}\` (\`<${c.tag}>\`)${ctx}`);
      if (c.targetSnippet) {
        lines.push(`   - Element text: \`${c.targetSnippet.slice(0, 90)}\``);
      }
      lines.push(`   - Page position: (${Math.round(c.pageX)}, ${Math.round(c.pageY)}) px`);
    });
    lines.push("");
  }

  if (domEdits.length > 0) {
    lines.push("### Direct DOM & Style Edits");
    lines.push("");
    domEdits.forEach((ed, idx) => {
      const parts: string[] = [];
      if (ed.deleted) {
        parts.push("remove / hide element");
      } else {
        if (ed.newText !== undefined && ed.newText !== ed.originalText) {
          parts.push(`change text \`${ed.originalText.slice(0, 80)}\` → \`${ed.newText.slice(0, 120)}\``);
        }
        if (Math.abs(ed.dx) >= 1 || Math.abs(ed.dy) >= 1) {
          parts.push(`move by dx=${ed.dx >= 0 ? "+" : ""}${Math.round(ed.dx)}px, dy=${ed.dy >= 0 ? "+" : ""}${Math.round(ed.dy)}px`);
        }
        if (ed.color) parts.push(`text color → \`${ed.color}\``);
        if (ed.backgroundColor) parts.push(`background → \`${ed.backgroundColor}\``);
        if (ed.fontSizePx !== undefined) parts.push(`font-size → \`${ed.fontSizePx}px\``);
        if (ed.bold !== undefined) parts.push(`font-weight → \`${ed.bold ? "700" : "400"}\``);
        if (ed.italic !== undefined) parts.push(`font-style → \`${ed.italic ? "italic" : "normal"}\``);
        if (ed.underline !== undefined) parts.push(`text-decoration → \`${ed.underline ? "underline" : "none"}\``);
        if (ed.script && ed.script !== "normal") parts.push(`vertical-align → \`${ed.script}\` (${ed.script === "super" ? "superscript" : "subscript"})`);
      }
      const ctx = ed.viewContext ? ` · ${ed.viewContext}` : "";
      lines.push(`${idx + 1}. **\`${ed.selector}\`** (\`<${ed.tag}>\`): ${parts.join("; ") || "inspect element"}${ctx}`);
      if (!ed.deleted && ed.newText === undefined && ed.originalText) {
        lines.push(`   - Element text: \`${ed.originalText.slice(0, 80)}\``);
      }
    });
    lines.push("");
  }

  if (extraNote.trim()) {
    lines.push("### Additional Notes");
    lines.push(extraNote.trim());
    lines.push("");
  }

  lines.push(`Please apply these edits cleanly directly in \`${filePath}\`${linkedFiles.length > 0 ? " (or its linked CSS/JS files)" : ""}.`);
  return lines.join("\n");
}

function applyEditToElement(el: DomElLike, ed: HtmlDomEdit): void {
  if (ed.deleted) {
    el.style.display = "none";
    return;
  }
  const hasMove = Math.abs(ed.dx) >= 0.5 || Math.abs(ed.dy) >= 0.5;
  // CSS ignores transform on display:inline elements (like <span> / <a>); promote to inline-block when moved!
  if (hasMove && ed.original.computedDisplay === "inline") {
    el.style.display = "inline-block";
  } else {
    el.style.display = ed.original.display;
  }
  // NEVER overwrite textContent on container elements that have child tags (preserves pill badges, icons & formatting!)
  if (ed.newText !== undefined && ed.original.isLeaf && (!el.children || el.children.length === 0)) {
    ed.original.textMutated = true;
    el.textContent = ed.newText;
  }
  if (hasMove) {
    const baseT = ed.original.transform && ed.original.transform !== "none" ? `${ed.original.transform} ` : "";
    el.style.transform = `${baseT}translate(${Math.round(ed.dx)}px, ${Math.round(ed.dy)}px)`;
  } else {
    el.style.transform = ed.original.transform;
  }
  el.style.transition = ed.original.transition;
  el.style.color = ed.color ?? ed.original.color;
  el.style.backgroundColor = ed.backgroundColor ?? ed.original.backgroundColor;
  el.style.fontSize = ed.fontSizePx !== undefined ? `${ed.fontSizePx}px` : ed.original.fontSize;
  if (ed.bold !== undefined) {
    el.style.fontWeight = ed.bold ? "700" : "400";
  } else {
    el.style.fontWeight = ed.original.fontWeight;
  }
  if (ed.italic !== undefined) {
    el.style.fontStyle = ed.italic ? "italic" : "normal";
  } else {
    el.style.fontStyle = ed.original.fontStyle;
  }
  if (ed.underline !== undefined) {
    el.style.textDecoration = ed.underline ? "underline" : "none";
  } else {
    el.style.textDecoration = ed.original.textDecoration;
  }
  if (ed.script === "super" || ed.script === "sub") {
    el.style.verticalAlign = ed.script;
    if (ed.fontSizePx === undefined) el.style.fontSize = "0.72em";
  } else {
    el.style.verticalAlign = ed.original.verticalAlign;
  }
}

function restoreElementSnapshot(el: DomElLike, snap: HtmlElementSnapshot): void {
  // ONLY restore textContent on leaf text elements whose text we actually mutated (NEVER destroy child DOM nodes!)
  if (snap.isLeaf && snap.textMutated && (!el.children || el.children.length === 0)) {
    el.textContent = snap.text;
  }
  el.style.color = snap.color;
  el.style.backgroundColor = snap.backgroundColor;
  el.style.fontSize = snap.fontSize;
  el.style.fontWeight = snap.fontWeight;
  el.style.fontStyle = snap.fontStyle;
  el.style.textDecoration = snap.textDecoration;
  el.style.verticalAlign = snap.verticalAlign;
  el.style.display = snap.display;
  el.style.transform = snap.transform;
  el.style.transition = snap.transition;
}

function computeAutoTextareaHeight(
  text: string,
  containerWidth: number,
  fontSize = 12,
  minHeight = 40,
  maxHeight = 240,
): number {
  const innerWidth = Math.max(120, containerWidth - 38);
  const charsPerLine = Math.max(16, Math.floor(innerWidth / (fontSize * 0.56)));
  const rawLines = (text || "").split(/\r?\n/);
  let visualLines = 0;
  for (const line of rawLines) {
    visualLines += Math.max(1, Math.ceil(line.length / charsPerLine));
  }
  const lineHeight = Math.round(fontSize * 1.48);
  return Math.max(minHeight, Math.min(maxHeight, visualLines * lineHeight + 18));
}

export function HtmlStudioView({
  workspaceId,
  path,
  theme,
  layout,
  revision,
  tab,
  attachmentSourceId,
  onBack,
}: HtmlStudioViewProps) {
  const toast = useToast();
  const paseo = usePaseo();
  const { width: winWidth } = useWindowDimensions();
  const isCompact = layout.compact || winWidth < 680;

  const readHtml = useRpc(readHtmlRpc);

  const [mode, setMode] = useState<HtmlStudioMode>("browse");
  const modeRef = useRef<HtmlStudioMode>(mode);
  modeRef.current = mode;

  const [zoom, setZoom] = useState(1.0);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const [sidebarOpen, setSidebarOpen] = useState(() => !layout.compact && winWidth >= 900);
  const [sidebarWidth, setSidebarWidth] = useState(210);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<"selected" | "edits">("selected");
  const [customColors, setCustomColors] = useState<string[]>([]);
  const addCustomColor = useCallback((hex: string) => {
    const norm = hex.trim().toLowerCase();
    setCustomColors((prev) => (prev.includes(norm) ? prev : [...prev.slice(-11), norm]));
  }, []);
  const removeCustomColor = useCallback((hex: string) => {
    const norm = hex.trim().toLowerCase();
    setCustomColors((prev) => prev.filter((c) => c !== norm));
  }, []);
  const clearCustomColors = useCallback(() => {
    setCustomColors([]);
  }, []);

  const [history, setHistory] = useState<{
    past: HtmlStudioChange[][];
    present: HtmlStudioChange[];
    future: HtmlStudioChange[][];
  }>({ past: [], present: [], future: [] });
  const changes = history.present;
  const changesRef = useRef(changes);
  changesRef.current = changes;

  const [selectedDom, setSelectedDom] = useState<SelectedDomInfo | null>(null);
  const [selectedCommentId, setSelectedCommentId] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [syncOpen, setSyncOpen] = useState(false);
  const [extraNote, setExtraNote] = useState("");
  const [pickedAgentId, setPickedAgentId] = useState<string | null>(null);
  const [sendingToAgent, setSendingToAgent] = useState(false);
  const [attachingDraft, setAttachingDraft] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const seqRef = useRef(0);

  const iframeHostRef = useRef<unknown>(null);
  const iframeRef = useRef<DomIframeLike | null>(null);
  const selectedElRef = useRef<DomElLike | null>(null);
  const snapshotsBySelectorRef = useRef<Map<string, HtmlElementSnapshot>>(new Map());

  const sidebarResizeStartRef = useRef(210);
  const sidebarWidthRef = useRef(sidebarWidth);
  sidebarWidthRef.current = sidebarWidth;

  const sidebarResizePan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          sidebarResizeStartRef.current = sidebarWidthRef.current;
          // Disable iframe pointer-events synchronously so the iframe never steals mousemove/mouseup while dragging!
          if (iframeRef.current) iframeRef.current.style.pointerEvents = "none";
          setResizingSidebar(true);
        },
        onPanResponderMove: (_, gs) => {
          const next = Math.max(210, Math.min(560, Math.round(sidebarResizeStartRef.current - gs.dx)));
          setSidebarWidth(next);
        },
        onPanResponderRelease: () => {
          if (iframeRef.current) iframeRef.current.style.pointerEvents = "auto";
          setResizingSidebar(false);
        },
        onPanResponderTerminate: () => {
          if (iframeRef.current) iframeRef.current.style.pointerEvents = "auto";
          setResizingSidebar(false);
        },
      }),
    [],
  );

  // Safety net: keep iframe pointer-events synchronized with resizingSidebar state
  useEffect(() => {
    if (iframeRef.current) {
      iframeRef.current.style.pointerEvents = resizingSidebar ? "none" : "auto";
    }
  }, [resizingSidebar]);

  const htmlQuery = useQuery({
    queryKey: ["fig-editor.html", workspaceId, path, revision ?? 0, reloadNonce],
    queryFn: () => readHtml({ workspaceId, path }),
    staleTime: 1_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });

  // When the HTML file changes on disk (e.g. after your agent applies synced edits) or switches file,
  // clear stale in-memory DOM edits & comment pins so Sync to Agent resets cleanly to 0.
  const loadedFileRef = useRef<{ path: string; mtimeMs: number } | null>(null);
  const currentMtimeMs = htmlQuery.data?.mtimeMs ?? null;
  useEffect(() => {
    if (currentMtimeMs === null) return;
    const prev = loadedFileRef.current;
    if (prev && (prev.path !== path || prev.mtimeMs !== currentMtimeMs)) {
      const hadChanges = changesRef.current.length > 0;
      setHistory({ past: [], present: [], future: [] });
      setSelectedDom(null);
      setSelectedCommentId(null);
      setExtraNote("");
      setSyncOpen(false);
      if (prev.path === path && hadChanges) {
        toast.show("HTML updated on disk — cleared previous edits.", { variant: "info" });
      }
    }
    loadedFileRef.current = { path, mtimeMs: currentMtimeMs };
  }, [path, currentMtimeMs, toast]);

  // Update tab dirty indicator
  useEffect(() => {
    tab?.setModified(changes.length > 0);
  }, [tab, changes.length]);

  const commitChanges = useCallback((updater: (prev: HtmlStudioChange[]) => HtmlStudioChange[]) => {
    setHistory((h) => {
      const next = updater(h.present);
      if (next === h.present) return h;
      return { past: [...h.past.slice(-39), h.present], present: next, future: [] };
    });
  }, []);

  const syncDomFromChanges = useCallback((nextChanges: readonly HtmlStudioChange[]) => {
    const doc = iframeRef.current?.contentDocument;
    if (!doc) return;
    // Restore any previously modified elements to clean snapshots first
    for (const [sel, snap] of snapshotsBySelectorRef.current.entries()) {
      try {
        const el = doc.querySelector(sel);
        if (el) restoreElementSnapshot(el, snap);
      } catch {
        // Ignore invalid selector
      }
    }
    // Re-apply active DOM edits
    for (const ch of nextChanges) {
      if (ch.kind !== "dom_edit") continue;
      try {
        const el = doc.querySelector(ch.selector);
        if (el) applyEditToElement(el, ch);
      } catch {
        // Ignore
      }
    }
    // Re-render comment pins overlay inside iframe body
    renderPinsOverlay(doc, nextChanges);
  }, []);

  const renderPinsOverlay = (doc: DomDocLike, list: readonly HtmlStudioChange[]) => {
    const body = doc.body;
    if (!body) return;
    let layer = doc.querySelector("#vs-pins-layer");
    if (!layer) {
      layer = doc.createElement("div");
      layer.id = "vs-pins-layer";
      layer.setAttribute("data-vs-overlay", "1");
      layer.style.position = "absolute";
      layer.style.left = "0";
      layer.style.top = "0";
      layer.style.width = "100%";
      layer.style.height = "0";
      layer.style.pointerEvents = "none";
      layer.style.zIndex = "2147483645";
      body.appendChild(layer);
    }
    // Clear existing pins
    while (layer.children && layer.children.length > 0) {
      layer.children[0].remove();
    }
    const pins = list.filter((c): c is HtmlCommentPin => c.kind === "comment");
    pins.forEach((pin, idx) => {
      const badge = doc.createElement("div");
      badge.setAttribute("data-vs-overlay", "1");
      badge.setAttribute("data-vs-pin-id", pin.id);
      badge.textContent = String(idx + 1);
      badge.style.position = "absolute";
      badge.style.left = `${Math.max(4, pin.pageX - 13)}px`;
      badge.style.top = `${Math.max(4, pin.pageY - 13)}px`;
      badge.style.width = "26px";
      badge.style.height = "26px";
      badge.style.borderRadius = "13px";
      badge.style.backgroundColor = "#f59e0b";
      badge.style.color = "#ffffff";
      badge.style.border = "2px solid #ffffff";
      badge.style.boxShadow = "0 2px 6px rgba(0,0,0,0.35)";
      badge.style.display = "flex";
      badge.style.alignItems = "center";
      badge.style.justifyContent = "center";
      badge.style.fontFamily = "system-ui, -apple-system, sans-serif";
      badge.style.fontSize = "12px";
      badge.style.fontWeight = "800";
      badge.style.pointerEvents = "auto";
      badge.style.cursor = "pointer";
      badge.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        setSelectedDom(null);
        setSelectedCommentId(pin.id);
        setInspectorTab("selected");
        setSidebarOpen(true);
      });
      layer.appendChild(badge);
    });
  };

  useEffect(() => {
    syncDomFromChanges(changes);
  }, [changes, syncDomFromChanges]);

  const handleUndo = useCallback(() => {
    setHistory((h) => {
      if (h.past.length === 0) return h;
      const previous = h.past[h.past.length - 1];
      return { past: h.past.slice(0, -1), present: previous, future: [h.present, ...h.future] };
    });
  }, []);

  const handleRedo = useCallback(() => {
    setHistory((h) => {
      if (h.future.length === 0) return h;
      const next = h.future[0];
      return { past: [...h.past, h.present], present: next, future: h.future.slice(1) };
    });
  }, []);

  const ensureSnapshotFor = useCallback((el: DomElLike, selector: string): HtmlElementSnapshot => {
    const existing = snapshotsBySelectorRef.current.get(selector);
    if (existing) return existing;
    const isLeaf = !el.children || el.children.length === 0;
    const cs = iframeRef.current?.contentDocument?.defaultView?.getComputedStyle?.(el);
    const snap: HtmlElementSnapshot = {
      text: el.textContent ?? "",
      isLeaf,
      textMutated: false,
      color: el.style.color || "",
      backgroundColor: el.style.backgroundColor || "",
      fontSize: el.style.fontSize || "",
      fontWeight: el.style.fontWeight || "",
      fontStyle: el.style.fontStyle || "",
      textDecoration: el.style.textDecoration || "",
      verticalAlign: el.style.verticalAlign || "",
      display: el.style.display || "",
      computedDisplay: (cs?.display || "").trim(),
      transform: el.style.transform || "",
      transition: el.style.transition || "",
    };
    snapshotsBySelectorRef.current.set(selector, snap);
    return snap;
  }, []);

  const upsertDomEdit = useCallback(
    (patch: Partial<Omit<HtmlDomEdit, "id" | "kind" | "selector" | "tag" | "originalText" | "original">>) => {
      const doc = iframeRef.current?.contentDocument;
      const info = selectedDom;
      if (!doc || !info) return;
      const el = selectedElRef.current ?? doc.querySelector(info.selector);
      if (!el) return;
      const snap = ensureSnapshotFor(el, info.selector);
      const viewCtx = getActiveViewContext(doc);

      commitChanges((prev) => {
        const idx = prev.findIndex((c) => c.kind === "dom_edit" && c.selector === info.selector);
        if (idx >= 0) {
          const cur = prev[idx] as HtmlDomEdit;
          const next: HtmlDomEdit = { ...cur, ...patch, viewContext: viewCtx || cur.viewContext };
          const copy = [...prev];
          copy[idx] = next;
          return copy;
        }
        const created: HtmlDomEdit = {
          id: `dom_${++seqRef.current}`,
          kind: "dom_edit",
          selector: info.selector,
          tag: info.tag,
          originalText: snap.text.replace(/\s+/g, " ").trim(),
          dx: 0,
          dy: 0,
          viewContext: viewCtx,
          original: snap,
          ...patch,
        };
        return [...prev, created];
      });
    },
    [selectedDom, ensureSnapshotFor, commitChanges],
  );

  // Mount live HTML iframe cleanly without re-creating it when switching Browse/Edit/Comment modes!
  const htmlContent = htmlQuery.data?.html ?? null;
  const htmlColors = useMemo(() => extractHtmlColors(htmlContent), [htmlContent]);
  useEffect(() => {
    const g = globalThis as unknown as { document?: DomDocLike };
    const host = iframeHostRef.current as DomElLike | null;
    if (!g.document || !host || htmlContent === null) return;

    while (host.children && host.children.length > 0) {
      host.children[0].remove();
    }
    snapshotsBySelectorRef.current.clear();
    selectedElRef.current = null;
    setSelectedDom(null);
    setSelectedCommentId(null);

    const iframe = g.document.createElement("iframe") as DomIframeLike;
    const z0 = zoomRef.current;
    iframe.style.position = "absolute";
    iframe.style.top = "0";
    iframe.style.left = "0";
    iframe.style.width = `${100 / z0}%`;
    iframe.style.height = `${100 / z0}%`;
    iframe.style.transform = z0 === 1 ? "none" : `scale(${z0})`;
    iframe.style.transformOrigin = "0 0";
    iframe.style.border = "0";
    iframe.style.display = "block";
    iframe.style.backgroundColor = "#ffffff";
    iframe.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-modals allow-popups");
    iframe.srcdoc = htmlContent;
    host.appendChild(iframe);
    iframeRef.current = iframe;

    let cleanupInner = () => {};

    const attachInnerHandlers = () => {
      cleanupInner();
      const doc = iframe.contentDocument;
      if (!doc || !doc.body) return;

      // Hover & selection box overlays inside iframe (scroll smoothly with page)
      const hoverBox = doc.createElement("div");
      hoverBox.setAttribute("data-vs-overlay", "1");
      hoverBox.style.position = "fixed";
      hoverBox.style.pointerEvents = "none";
      hoverBox.style.border = "2px dashed #2563eb";
      hoverBox.style.backgroundColor = "rgba(37, 99, 235, 0.08)";
      hoverBox.style.borderRadius = "3px";
      hoverBox.style.zIndex = "2147483644";
      hoverBox.style.display = "none";
      doc.body.appendChild(hoverBox);

      const selectBox = doc.createElement("div");
      selectBox.setAttribute("data-vs-overlay", "1");
      selectBox.style.position = "fixed";
      selectBox.style.pointerEvents = "none";
      selectBox.style.border = "2px solid #2563eb";
      selectBox.style.backgroundColor = "rgba(37, 99, 235, 0.06)";
      selectBox.style.borderRadius = "3px";
      selectBox.style.zIndex = "2147483644";
      selectBox.style.display = "none";
      doc.body.appendChild(selectBox);

      const hoverLabel = doc.createElement("div");
      hoverLabel.setAttribute("data-vs-overlay", "1");
      hoverLabel.style.position = "fixed";
      hoverLabel.style.pointerEvents = "none";
      hoverLabel.style.backgroundColor = "#2563eb";
      hoverLabel.style.color = "#ffffff";
      hoverLabel.style.fontFamily = "system-ui, -apple-system, sans-serif";
      hoverLabel.style.fontSize = "10px";
      hoverLabel.style.fontWeight = "700";
      hoverLabel.style.padding = "2px 6px";
      hoverLabel.style.borderRadius = "3px";
      hoverLabel.style.zIndex = "2147483646";
      hoverLabel.style.display = "none";
      doc.body.appendChild(hoverLabel);

      const placeBox = (box: DomElLike, el: DomElLike | null) => {
        if (!el) {
          box.style.display = "none";
          return;
        }
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) {
          box.style.display = "none";
          return;
        }
        box.style.display = "block";
        box.style.left = `${r.left}px`;
        box.style.top = `${r.top}px`;
        box.style.width = `${r.width}px`;
        box.style.height = `${r.height}px`;
      };

      let dragState: {
        el: DomElLike;
        selector: string;
        startX: number;
        startY: number;
        baseDx: number;
        baseDy: number;
        moved: boolean;
      } | null = null;

      let activeInlineEl: DomElLike | null = null;

      const onMouseMove = (ev: DomEventLike) => {
        const m = modeRef.current;
        if (dragState && m === "edit") {
          const dx = (ev.clientX ?? 0) - dragState.startX;
          const dy = (ev.clientY ?? 0) - dragState.startY;
          if (!dragState.moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
            dragState.moved = true;
            const snap = ensureSnapshotFor(dragState.el, dragState.selector);
            // Disable CSS transitions while dragging so logos/buttons track cursor at instant 60 FPS!
            dragState.el.style.transition = "none";
            if (snap.computedDisplay === "inline") {
              dragState.el.style.display = "inline-block";
            }
            hoverBox.style.display = "none";
            hoverLabel.style.display = "none";
          }
          if (dragState.moved) {
            const totalDx = dragState.baseDx + dx;
            const totalDy = dragState.baseDy + dy;
            const snap = snapshotsBySelectorRef.current.get(dragState.selector);
            const baseT = snap?.transform && snap.transform !== "none" ? `${snap.transform} ` : "";
            dragState.el.style.transform = `${baseT}translate(${Math.round(totalDx)}px, ${Math.round(totalDy)}px)`;
            placeBox(selectBox, dragState.el);
          }
          return;
        }
        if (m === "browse") {
          hoverBox.style.display = "none";
          hoverLabel.style.display = "none";
          selectBox.style.display = "none";
          return;
        }
        const target = ev.target as DomElLike | null;
        if (!target || isOverlayNode(target) || target === doc.body || target === doc.documentElement) {
          hoverBox.style.display = "none";
          hoverLabel.style.display = "none";
          return;
        }
        hoverBox.style.borderColor = m === "comment" ? "#f59e0b" : "#2563eb";
        hoverBox.style.backgroundColor = m === "comment" ? "rgba(245, 158, 11, 0.10)" : "rgba(37, 99, 235, 0.08)";
        placeBox(hoverBox, target);
        const r = target.getBoundingClientRect();
        const tag = (target.tagName || "").toLowerCase();
        const cls = classListOf(target)[0];
        hoverLabel.style.backgroundColor = m === "comment" ? "#d97706" : "#2563eb";
        hoverLabel.textContent = m === "comment" ? `Click to pin comment on <${tag}>` : `${tag}${cls ? `.${cls}` : ""}`;
        hoverLabel.style.left = `${Math.max(4, r.left)}px`;
        hoverLabel.style.top = `${Math.max(4, r.top - 20)}px`;
        hoverLabel.style.display = "block";
      };

      const onMouseDown = (ev: DomEventLike) => {
        if (modeRef.current !== "edit" || ev.button !== 0) return;
        const target = ev.target as DomElLike | null;
        if (!target || isOverlayNode(target) || target === doc.body || target === doc.documentElement) return;
        if (activeInlineEl === target) return;
        // Block native browser HTML5 image/link ghost-dragging & accidental text selection while dragging!
        ev.preventDefault();
        const selector = buildCssSelector(target, doc);
        const existing = changesRef.current.find((c): c is HtmlDomEdit => c.kind === "dom_edit" && c.selector === selector);
        dragState = {
          el: target,
          selector,
          startX: ev.clientX ?? 0,
          startY: ev.clientY ?? 0,
          baseDx: existing?.dx ?? 0,
          baseDy: existing?.dy ?? 0,
          moved: false,
        };
      };

      const onDragStart = (ev: DomEventLike) => {
        if (modeRef.current !== "browse") {
          ev.preventDefault();
          ev.stopPropagation();
        }
      };

      const onMouseUp = (ev: DomEventLike) => {
        if (!dragState) return;
        const d = dragState;
        dragState = null;
        if (d.moved) {
          const totalDx = Math.round(d.baseDx + ((ev.clientX ?? 0) - d.startX));
          const totalDy = Math.round(d.baseDy + ((ev.clientY ?? 0) - d.startY));
          const snap = ensureSnapshotFor(d.el, d.selector);
          const tag = (d.el.tagName || "div").toLowerCase();
          const viewCtx = getActiveViewContext(doc);
          commitChanges((prev) => {
            const idx = prev.findIndex((c) => c.kind === "dom_edit" && c.selector === d.selector);
            if (idx >= 0) {
              const cur = prev[idx] as HtmlDomEdit;
              const copy = [...prev];
              copy[idx] = { ...cur, dx: totalDx, dy: totalDy, viewContext: viewCtx || cur.viewContext };
              return copy;
            }
            return [
              ...prev,
              {
                id: `dom_${++seqRef.current}`,
                kind: "dom_edit",
                selector: d.selector,
                tag,
                originalText: snap.text.replace(/\s+/g, " ").trim(),
                dx: totalDx,
                dy: totalDy,
                viewContext: viewCtx,
                original: snap,
              },
            ];
          });
        }
      };

      const onClickCapture = (ev: DomEventLike) => {
        const m = modeRef.current;
        if (m === "browse") return;
        const target = ev.target as DomElLike | null;
        if (!target || isOverlayNode(target)) return;
        if (activeInlineEl === target) return;

        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation?.();

        if (m === "comment") {
          const selector = buildCssSelector(target, doc);
          const tag = (target.tagName || "div").toLowerCase();
          const snippet = (target.textContent || "").replace(/\s+/g, " ").trim().slice(0, 90);
          const scrollX = doc.defaultView?.scrollX ?? 0;
          const scrollY = doc.defaultView?.scrollY ?? 0;
          const pageX = Math.round((ev.clientX ?? 0) + scrollX);
          const pageY = Math.round((ev.clientY ?? 0) + scrollY);
          const newPin: HtmlCommentPin = {
            id: `hcmt_${++seqRef.current}`,
            kind: "comment",
            selector,
            tag,
            targetSnippet: snippet,
            text: "",
            pageX,
            pageY,
            viewContext: getActiveViewContext(doc),
          };
          commitChanges((prev) => [...prev, newPin]);
          setSelectedDom(null);
          setSelectedCommentId(newPin.id);
          setInspectorTab("selected");
          setSidebarOpen(true);
          return;
        }

        // Edit mode: select element
        const selector = buildCssSelector(target, doc);
        const tag = (target.tagName || "div").toLowerCase();
        const cs = doc.defaultView?.getComputedStyle?.(target);
        const fw = cs?.fontWeight || "";
        const isBold = fw === "bold" || Number(fw) >= 600;
        const isItalic = (cs?.fontStyle || "").includes("italic");
        const fsPx = Math.max(8, Math.round(parseFloat(cs?.fontSize || "14") || 14));
        const isLeafText = !target.children || target.children.length === 0;

        selectedElRef.current = target;
        setSelectedCommentId(null);
        setSelectedDom({
          selector,
          tag,
          text: (target.textContent || "").replace(/\s+/g, " ").trim(),
          computedColor: rgbCssToHex(cs?.color),
          computedBg: rgbCssToHex(cs?.backgroundColor),
          computedFontSizePx: fsPx,
          computedBold: isBold,
          computedItalic: isItalic,
          isLeafText,
        });
        setInspectorTab("selected");
        setSidebarOpen(true);
        placeBox(selectBox, target);
      };

      const onDblClickCapture = (ev: DomEventLike) => {
        if (modeRef.current !== "edit") return;
        const target = ev.target as DomElLike | null;
        if (!target || isOverlayNode(target)) return;
        if (target.children && target.children.length > 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation?.();

        const selector = buildCssSelector(target, doc);
        const snap = ensureSnapshotFor(target, selector);
        const tag = (target.tagName || "div").toLowerCase();
        activeInlineEl = target;
        target.contentEditable = "true";
        target.style.outline = "2px solid #2563eb";
        target.focus?.();

        const finishInline = () => {
          target.removeEventListener("blur", finishInline);
          target.removeEventListener("keydown", onInlineKey);
          target.contentEditable = "inherit";
          target.style.outline = "";
          activeInlineEl = null;
          const nextText = (target.textContent ?? "").trim();
          const viewCtx = getActiveViewContext(doc);
          if (nextText !== snap.text.trim()) {
            snap.textMutated = true;
            commitChanges((prev) => {
              const idx = prev.findIndex((c) => c.kind === "dom_edit" && c.selector === selector);
              if (idx >= 0) {
                const cur = prev[idx] as HtmlDomEdit;
                const copy = [...prev];
                copy[idx] = { ...cur, newText: nextText, viewContext: viewCtx || cur.viewContext };
                return copy;
              }
              return [
                ...prev,
                {
                  id: `dom_${++seqRef.current}`,
                  kind: "dom_edit",
                  selector,
                  tag,
                  originalText: snap.text.replace(/\s+/g, " ").trim(),
                  newText: nextText,
                  dx: 0,
                  dy: 0,
                  viewContext: viewCtx,
                  original: snap,
                },
              ];
            });
          }
          setSelectedDom((cur) => (cur && cur.selector === selector ? { ...cur, text: nextText } : cur));
        };

        const onInlineKey = (kev: DomEventLike) => {
          if (kev.key === "Enter" && !kev.shiftKey) {
            kev.preventDefault();
            target.blur?.();
          } else if (kev.key === "Escape") {
            kev.preventDefault();
            target.textContent = snap.text;
            target.blur?.();
          }
        };

        target.addEventListener("blur", finishInline);
        target.addEventListener("keydown", onInlineKey);
      };

      const onScroll = () => {
        if (selectedElRef.current && modeRef.current === "edit") {
          placeBox(selectBox, selectedElRef.current);
        }
      };

      // Support macOS trackpad pinch-to-zoom (ctrl+wheel) inside iframe while keeping native 2D scrolling untouched!
      const onWheel = (ev: DomEventLike) => {
        if (ev.ctrlKey || ev.metaKey) {
          ev.preventDefault();
          const dy = ev.deltaY ?? 0;
          if (Math.abs(dy) < 0.01) return;
          const factor = Math.exp(-dy * 0.008);
          setZoom((prev) => {
            const next = Math.max(0.5, Math.min(2.5, prev * factor));
            return Math.round(next * 100) / 100;
          });
        }
      };

      // Ensure iframe root & body are smoothly scrollable in both axes (overrides body { overflow-x: hidden } when zoomed/narrow)
      if (doc.documentElement) {
        doc.documentElement.style.overflowX = "auto";
        doc.documentElement.style.overflowY = "auto";
      }
      if (doc.body) {
        doc.body.style.overflowX = "auto";
        doc.body.style.overflowY = "auto";
      }

      const onKeyDown = (kev: DomEventLike) => {
        if (!(kev.metaKey || kev.ctrlKey)) return;
        const k = (kev.key || "").toLowerCase();
        if (k === "=" || k === "+") {
          kev.preventDefault();
          setZoom((z) => Math.min(2.5, Math.round((z + 0.15) * 100) / 100));
        } else if (k === "-") {
          kev.preventDefault();
          setZoom((z) => Math.max(0.5, Math.round((z - 0.15) * 100) / 100));
        } else if (k === "0") {
          kev.preventDefault();
          setZoom(1.0);
        } else if (k === "z" && !activeInlineEl) {
          kev.preventDefault();
          if (kev.shiftKey) handleRedo();
          else handleUndo();
        }
      };

      doc.addEventListener("mousemove", onMouseMove, true);
      doc.addEventListener("mousedown", onMouseDown, true);
      doc.addEventListener("mouseup", onMouseUp, true);
      doc.addEventListener("dragstart", onDragStart, true);
      doc.addEventListener("click", onClickCapture, true);
      doc.addEventListener("dblclick", onDblClickCapture, true);
      doc.addEventListener("scroll", onScroll, true);
      doc.addEventListener("wheel", onWheel, { capture: true, passive: false });
      doc.addEventListener("keydown", onKeyDown, true);

      renderPinsOverlay(doc, changesRef.current);

      cleanupInner = () => {
        doc.removeEventListener("mousemove", onMouseMove, true);
        doc.removeEventListener("mousedown", onMouseDown, true);
        doc.removeEventListener("mouseup", onMouseUp, true);
        doc.removeEventListener("dragstart", onDragStart, true);
        doc.removeEventListener("click", onClickCapture, true);
        doc.removeEventListener("dblclick", onDblClickCapture, true);
        doc.removeEventListener("scroll", onScroll, true);
        doc.removeEventListener("wheel", onWheel, true);
        doc.removeEventListener("keydown", onKeyDown, true);
      };
    };

    iframe.addEventListener("load", attachInnerHandlers);
    return () => {
      iframe.removeEventListener("load", attachInnerHandlers);
      cleanupInner();
      iframeRef.current = null;
    };
  }, [htmlContent, commitChanges, ensureSnapshotFor]);

  // Apply crisp transform-based zoom on the iframe itself (keeps all inner coordinates, scrollbars, hover boxes & pins 100% exact!)
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    iframe.style.width = `${100 / zoom}%`;
    iframe.style.height = `${100 / zoom}%`;
    iframe.style.transform = zoom === 1 ? "none" : `scale(${zoom})`;
    iframe.style.transformOrigin = "0 0";
  }, [zoom]);

  // Agent recipients for Sync to Agent
  const agentsQuery = useQuery({
    queryKey: ["fig-editor.agents", workspaceId, syncOpen],
    queryFn: async () => {
      const res = await paseo.agents.list({ page: { limit: 100 } });
      return res.entries.map((e) => e.agent as unknown as WorkspaceAgentInfo);
    },
    enabled: syncOpen,
    staleTime: 3_000,
  });

  const recipients = useMemo(
    () => workspaceRecipients(agentsQuery.data ?? [], workspaceId),
    [agentsQuery.data, workspaceId],
  );

  const selectedAgent = useMemo(() => {
    if (pickedAgentId) {
      const found = recipients.find((r) => r.id === pickedAgentId);
      if (found) return found;
    }
    return pickDefaultRecipient(recipients) ?? recipients[0];
  }, [pickedAgentId, recipients]);

  const focusedComposers = useComposers({ focused: true });
  const selectedAgentComposers = useComposers(
    selectedAgent ? { agentId: selectedAgent.id } : { focused: true },
  );
  const targetComposer = selectedAgentComposers[0] ?? focusedComposers[0] ?? null;

  const getViewportDims = () => {
    const win = iframeRef.current?.contentWindow;
    return {
      width: win?.innerWidth ?? 1200,
      height: win?.innerHeight ?? 800,
    };
  };

  const builtPrompt = useMemo(
    () =>
      buildHtmlAgentPrompt(
        path,
        htmlQuery.data?.linkedFiles ?? [],
        changes,
        getViewportDims(),
        extraNote,
      ),
    [path, htmlQuery.data?.linkedFiles, changes, extraNote],
  );

  const handleAttachToDraft = async (attachMode: "attachment" | "insert_text") => {
    if (attachingDraft) return;
    if (!targetComposer) {
      toast.error("No active chat composer found. Open an agent chat first or use Copy.");
      return;
    }
    setAttachingDraft(true);
    try {
      const fileName = basenameOf(path);
      if (attachMode === "attachment") {
        targetComposer.addAttachment({
          sourceId: attachmentSourceId,
          item: {
            id: `htmledit:${path}:${Date.now()}`,
            identifier: `${fileName} (${changes.length} items)`,
            title: `HTML Visual Edits: ${fileName}`,
            subtitle: `${changes.length} edit${changes.length === 1 ? "" : "s"} / comment${changes.length === 1 ? "" : "s"}`,
            url: `https://paseo.local/vector-studio/${encodeURIComponent(path)}`,
            text: builtPrompt,
            resourceType: "figure_edits",
          },
        });
        toast.show("Attached HTML edits to your current message (not sent yet).", { variant: "success" });
      } else {
        const prefix = targetComposer.prompt.trim().length > 0 ? "\n\n" : "";
        targetComposer.insertText(prefix + builtPrompt);
        toast.show("Inserted HTML edits into your draft message (not sent yet).", { variant: "success" });
      }
      setSyncOpen(false);
      void targetComposer.focus().catch(() => {});
    } catch (err) {
      toast.error(`Could not attach to draft: ${errorMessage(err)}`);
    } finally {
      setAttachingDraft(false);
    }
  };

  const handleSendToAgent = async () => {
    if (!selectedAgent || sendingToAgent) return;
    setSendingToAgent(true);
    try {
      const outcome = await sendEditsToAgent(paseo.agents as never, selectedAgent.id, builtPrompt);
      if (outcome.status === "sent") {
        toast.show(`Sent ${changes.length} visual edits to ${selectedAgent.title || selectedAgent.provider}.`, { variant: "success" });
        setSyncOpen(false);
      } else if (outcome.status === "busy") {
        toast.error(`Agent is currently ${outcome.label.toLowerCase()}. Attach to draft instead or wait.`);
      } else {
        toast.error("Selected agent is no longer available.");
      }
    } catch (err) {
      toast.error(`Send failed: ${errorMessage(err)}`);
    } finally {
      setSendingToAgent(false);
    }
  };

  const selectedDomEdit = useMemo(
    () => (selectedDom ? changes.find((c): c is HtmlDomEdit => c.kind === "dom_edit" && c.selector === selectedDom.selector) ?? null : null),
    [selectedDom, changes],
  );

  const selectedComment = useMemo(
    () => (selectedCommentId ? changes.find((c): c is HtmlCommentPin => c.kind === "comment" && c.id === selectedCommentId) ?? null : null),
    [selectedCommentId, changes],
  );

  const pill = (active: boolean, variant?: "danger" | "success" | "amber") => ({
    paddingHorizontal: isCompact ? 7 : 9,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
    borderColor:
      variant === "danger"
        ? "#dc2626"
        : variant === "success"
          ? "#059669"
          : variant === "amber"
            ? "#f59e0b"
            : active
              ? theme.colors.accent
              : theme.colors.border,
    backgroundColor:
      variant === "danger"
        ? "rgba(220, 38, 38, 0.10)"
        : variant === "success"
          ? "rgba(5, 150, 105, 0.12)"
          : variant === "amber"
            ? "rgba(245, 158, 11, 0.16)"
            : active
              ? theme.colors.accent
              : theme.colors.surface1,
  });

  const pillText = (active: boolean, variant?: "danger" | "success" | "amber") => ({
    fontSize: 12,
    fontWeight: "600" as const,
    color:
      variant === "danger"
        ? "#dc2626"
        : variant === "success"
          ? "#059669"
          : variant === "amber"
            ? "#d97706"
            : active
              ? theme.colors.accentForeground
              : theme.colors.foreground,
  });

  if (htmlQuery.isPending && !htmlQuery.data) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.surface0, gap: 10 }}>
        <ActivityIndicator color={theme.colors.accent} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>Loading live HTML…</Text>
      </View>
    );
  }

  if (htmlQuery.isError) {
    return (
      <View style={{ flex: 1, padding: 20, backgroundColor: theme.colors.surface0, gap: 10 }}>
        <Text style={{ color: "#dc2626", fontSize: 14, fontWeight: "700" }}>Could not load HTML file</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{errorMessage(htmlQuery.error)}</Text>
        <View style={{ flexDirection: "row", gap: 8 }}>
          {onBack && (
            <Pressable style={pill(false)} onPress={onBack}>
              <Text style={pillText(false)}>← Files</Text>
            </Pressable>
          )}
          <Pressable style={pill(true)} onPress={() => void htmlQuery.refetch()}>
            <Text style={pillText(true)}>Retry</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const effectiveSidebarWidth = Math.min(sidebarWidth, Math.max(210, Math.round(winWidth * 0.45)));

  return (
    <View style={{ flex: 1, minHeight: 0, flexDirection: "row", backgroundColor: theme.colors.surface0, overflow: "hidden" }}>
      {/* Left main column: Toolbar + Live Interactive Browser Iframe */}
      <View style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden" }}>
        {/* Top Toolbar */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            paddingHorizontal: isCompact ? 8 : 12,
            paddingVertical: 8,
            gap: 8,
            borderBottomWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: isCompact ? 5 : 8 }}>
            {onBack && (
              <Pressable style={pill(false)} onPress={onBack}>
                <Text style={pillText(false)}>{isCompact ? "←" : "← Files"}</Text>
              </Pressable>
            )}
            <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700", maxWidth: isCompact ? 120 : 200 }}>
              {basenameOf(path)}
            </Text>

            {/* Mode Switcher: Browse (live interactive) | Edit (DOM click/drag/inline) | Comment (amber pins) */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Pressable
                style={pill(mode === "browse")}
                onPress={() => setMode("browse")}
              >
                <Text style={pillText(mode === "browse")}>Browse</Text>
              </Pressable>
              <Pressable
                style={pill(mode === "edit")}
                onPress={() => setMode("edit")}
              >
                <Text style={pillText(mode === "edit")}>Edit</Text>
              </Pressable>
              <Pressable
                style={pill(mode === "comment")}
                onPress={() => setMode("comment")}
              >
                <Text style={pillText(mode === "comment")}>Comment</Text>
              </Pressable>
            </View>

            {/* Zoom controls (matches PDF mode; pinch-to-zoom also works on trackpad!) */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Pressable
                style={pill(false)}
                onPress={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.15) * 100) / 100))}
              >
                <Text style={pillText(false)}>−</Text>
              </Pressable>
              <Pressable style={pill(false)} onPress={() => setZoom(1.0)}>
                <Text style={pillText(false)}>{Math.round(zoom * 100)}%</Text>
              </Pressable>
              <Pressable
                style={pill(false)}
                onPress={() => setZoom((z) => Math.min(2.5, Math.round((z + 0.15) * 100) / 100))}
              >
                <Text style={pillText(false)}>+</Text>
              </Pressable>
            </View>

            {/* Undo / Redo / Reload / Sync to Agent / Help */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Pressable
                disabled={history.past.length === 0}
                style={[pill(false), { paddingHorizontal: 7, opacity: history.past.length ? 1 : 0.35 }]}
                onPress={handleUndo}
              >
                <Icon name="Undo2" size={14} color={theme.colors.foreground} />
              </Pressable>
              <Pressable
                disabled={history.future.length === 0}
                style={[pill(false), { paddingHorizontal: 7, opacity: history.future.length ? 1 : 0.35 }]}
                onPress={handleRedo}
              >
                <Icon name="Redo2" size={14} color={theme.colors.foreground} />
              </Pressable>
              <Pressable
                style={[pill(false), { paddingHorizontal: 7 }]}
                onPress={() => {
                  setHistory({ past: [], present: [], future: [] });
                  setSelectedDom(null);
                  setSelectedCommentId(null);
                  setExtraNote("");
                  setReloadNonce((n) => n + 1);
                }}
              >
                <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
              </Pressable>
              <Pressable
                style={[pill(true), { opacity: changes.length > 0 ? 1 : 0.45 }]}
                disabled={changes.length === 0}
                onPress={() => setSyncOpen(true)}
              >
                <Text style={pillText(true)}>
                  {isCompact ? `Sync (${changes.length})` : `Sync to Agent (${changes.length})`}
                </Text>
              </Pressable>
            </View>
          </View>

          {/* Right-pinned Inspector toggle + Help button right below it */}
          <View style={{ flexShrink: 0, flexDirection: "column", alignItems: "center", gap: 4 }}>
            <Pressable
              style={[pill(false), { paddingHorizontal: 7 }]}
              onPress={() => setSidebarOpen((v) => !v)}
            >
              <Icon name="PanelRight" size={15} color={sidebarOpen ? theme.colors.foreground : theme.colors.foregroundMuted} />
            </Pressable>
            <Pressable
              style={[pill(helpOpen), { paddingHorizontal: 8, paddingVertical: 3 }]}
              onPress={() => setHelpOpen(true)}
            >
              <Text style={pillText(helpOpen)}>?</Text>
            </Pressable>
          </View>
        </View>

        {/* Live Interactive Browser Iframe Host */}
        <View
          ref={iframeHostRef as never}
          style={{ flex: 1, minHeight: 0, position: "relative", width: "100%", overflow: "hidden", backgroundColor: "#ffffff" }}
        />
      </View>

      {/* Draggable Sidebar Resize Handle (identical to PDF mode) */}
      {sidebarOpen && !isCompact && (
        <View
          ref={(node) => setWebCursor(node, "col-resize")}
          {...sidebarResizePan.panHandlers}
          accessibilityLabel="Resize sidebar"
          style={{
            width: 7,
            backgroundColor: resizingSidebar ? theme.colors.accent : theme.colors.surface0,
            borderLeftWidth: 1,
            borderRightWidth: 1,
            borderColor: resizingSidebar ? theme.colors.accent : theme.colors.border,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <View
            style={{
              width: 2,
              height: 28,
              borderRadius: 1,
              backgroundColor: resizingSidebar ? theme.colors.accentForeground : theme.colors.foregroundMuted,
              opacity: 0.45,
            }}
          />
        </View>
      )}

      {/* Inspector Sidebar */}
      {sidebarOpen && (
        <View
          style={{
            width: isCompact ? 240 : effectiveSidebarWidth,
            borderLeftWidth: isCompact ? 1 : 0,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              gap: 4,
              paddingHorizontal: 6,
              paddingVertical: 7,
              borderBottomWidth: 1,
              borderColor: theme.colors.border,
            }}
          >
            <Pressable style={pill(inspectorTab === "selected")} onPress={() => setInspectorTab("selected")}>
              <Text style={pillText(inspectorTab === "selected")}>Inspector</Text>
            </Pressable>
            <Pressable style={pill(inspectorTab === "edits")} onPress={() => setInspectorTab("edits")}>
              <Text style={pillText(inspectorTab === "edits")}>Edits ({changes.length})</Text>
            </Pressable>
          </View>

          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 10, gap: 10 }}>
            {inspectorTab === "selected" ? (
              selectedComment ? (
                <View style={{ gap: 8 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                    <Text style={{ color: "#d97706", fontSize: 12, fontWeight: "700" }}>
                      Comment Pin
                    </Text>
                    <Pressable
                      style={pill(false, "danger")}
                      onPress={() => {
                        commitChanges((prev) => prev.filter((c) => c.id !== selectedComment.id));
                        setSelectedCommentId(null);
                      }}
                    >
                      <Text style={pillText(false, "danger")}>Delete</Text>
                    </Pressable>
                  </View>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, fontFamily: "monospace" }}>
                    {selectedComment.selector}
                  </Text>
                  <TextInput
                    multiline
                    autoFocus
                    placeholder="Tell the agent what to change here…"
                    placeholderTextColor={theme.colors.foregroundMuted}
                    value={selectedComment.text}
                    onChangeText={(txt) =>
                      commitChanges((prev) =>
                        prev.map((c) => (c.kind === "comment" && c.id === selectedComment.id ? { ...c, text: txt } : c)),
                      )
                    }
                    style={{
                      color: theme.colors.foreground,
                      backgroundColor: theme.colors.surface0,
                      borderWidth: 1,
                      borderColor: "#f59e0b",
                      borderRadius: 6,
                      padding: 8,
                      height: computeAutoTextareaHeight(selectedComment.text, effectiveSidebarWidth, 12, 76, 220),
                      lineHeight: 18,
                      fontSize: 12,
                      textAlignVertical: "top",
                    }}
                  />
                </View>
              ) : selectedDom ? (
                <View style={{ gap: 10 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                    <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "700", flex: 1 }}>
                      &lt;{selectedDom.tag}&gt;
                    </Text>
                    <Pressable
                      style={pill(false, selectedDomEdit?.deleted ? "success" : "danger")}
                      onPress={() => upsertDomEdit({ deleted: !selectedDomEdit?.deleted })}
                    >
                      <Text style={pillText(false, selectedDomEdit?.deleted ? "success" : "danger")}>
                        {selectedDomEdit?.deleted ? "Restore" : "Hide"}
                      </Text>
                    </Pressable>
                  </View>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, fontFamily: "monospace" }}>
                    {selectedDom.selector}
                  </Text>

                  {selectedDom.isLeafText && !selectedDomEdit?.deleted && (
                    <View style={{ gap: 4 }}>
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Text</Text>
                      <TextInput
                        multiline
                        value={selectedDomEdit?.newText ?? selectedDom.text}
                        onChangeText={(txt) => upsertDomEdit({ newText: txt })}
                        style={{
                          color: theme.colors.foreground,
                          backgroundColor: theme.colors.surface0,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          borderRadius: 6,
                          padding: 8,
                          height: computeAutoTextareaHeight(
                            selectedDomEdit?.newText ?? selectedDom.text,
                            effectiveSidebarWidth,
                            12,
                            40,
                            240,
                          ),
                          lineHeight: 18,
                          fontSize: 12,
                          textAlignVertical: "top",
                        }}
                      />
                    </View>
                  )}

                  {!selectedDomEdit?.deleted && (
                    <>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Size:</Text>
                        <Pressable
                          style={pill(false)}
                          onPress={() =>
                            upsertDomEdit({ fontSizePx: Math.max(8, (selectedDomEdit?.fontSizePx ?? selectedDom.computedFontSizePx) - 1) })
                          }
                        >
                          <Text style={pillText(false)}>−</Text>
                        </Pressable>
                        <Text style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "600" }}>
                          {selectedDomEdit?.fontSizePx ?? selectedDom.computedFontSizePx}px
                        </Text>
                        <Pressable
                          style={pill(false)}
                          onPress={() =>
                            upsertDomEdit({ fontSizePx: Math.min(96, (selectedDomEdit?.fontSizePx ?? selectedDom.computedFontSizePx) + 1) })
                          }
                        >
                          <Text style={pillText(false)}>+</Text>
                        </Pressable>
                        <Pressable
                          style={pill(selectedDomEdit?.bold ?? selectedDom.computedBold)}
                          onPress={() => upsertDomEdit({ bold: !(selectedDomEdit?.bold ?? selectedDom.computedBold) })}
                        >
                          <Text style={pillText(selectedDomEdit?.bold ?? selectedDom.computedBold)}>B</Text>
                        </Pressable>
                        <Pressable
                          style={pill(selectedDomEdit?.italic ?? selectedDom.computedItalic)}
                          onPress={() => upsertDomEdit({ italic: !(selectedDomEdit?.italic ?? selectedDom.computedItalic) })}
                        >
                          <Text style={[pillText(selectedDomEdit?.italic ?? selectedDom.computedItalic), { fontStyle: "italic" }]}>I</Text>
                        </Pressable>
                        <Pressable
                          style={pill(Boolean(selectedDomEdit?.underline))}
                          onPress={() => upsertDomEdit({ underline: !selectedDomEdit?.underline })}
                        >
                          <Text style={[pillText(Boolean(selectedDomEdit?.underline)), { textDecorationLine: "underline" }]}>U</Text>
                        </Pressable>
                        <Pressable
                          style={pill(selectedDomEdit?.script === "super")}
                          onPress={() => upsertDomEdit({ script: selectedDomEdit?.script === "super" ? "normal" : "super" })}
                        >
                          <Text style={pillText(selectedDomEdit?.script === "super")}>x²</Text>
                        </Pressable>
                        <Pressable
                          style={pill(selectedDomEdit?.script === "sub")}
                          onPress={() => upsertDomEdit({ script: selectedDomEdit?.script === "sub" ? "normal" : "sub" })}
                        >
                          <Text style={pillText(selectedDomEdit?.script === "sub")}>x₂</Text>
                        </Pressable>
                      </View>

                      <View style={{ gap: 4 }}>
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Text color</Text>
                        <ColorPickerRow
                          activeColor={selectedDomEdit?.color ?? selectedDom.computedColor}
                          documentColors={htmlColors}
                          documentColorsLabel="HTML colors"
                          customColors={customColors}
                          onAddCustomColor={addCustomColor}
                          onRemoveCustomColor={removeCustomColor}
                          onClearCustomColors={clearCustomColors}
                          theme={theme}
                          onSelect={(hex) => upsertDomEdit({ color: hex })}
                        />
                      </View>

                      <View style={{ gap: 4 }}>
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                          Move ({Math.round(selectedDomEdit?.dx ?? 0)}, {Math.round(selectedDomEdit?.dy ?? 0)} px)
                        </Text>
                        <View style={{ flexDirection: "row", gap: 4 }}>
                          <Pressable style={pill(false)} onPress={() => upsertDomEdit({ dx: (selectedDomEdit?.dx ?? 0) - 8 })}>
                            <Text style={pillText(false)}>←</Text>
                          </Pressable>
                          <Pressable style={pill(false)} onPress={() => upsertDomEdit({ dy: (selectedDomEdit?.dy ?? 0) - 8 })}>
                            <Text style={pillText(false)}>↑</Text>
                          </Pressable>
                          <Pressable style={pill(false)} onPress={() => upsertDomEdit({ dy: (selectedDomEdit?.dy ?? 0) + 8 })}>
                            <Text style={pillText(false)}>↓</Text>
                          </Pressable>
                          <Pressable style={pill(false)} onPress={() => upsertDomEdit({ dx: (selectedDomEdit?.dx ?? 0) + 8 })}>
                            <Text style={pillText(false)}>→</Text>
                          </Pressable>
                        </View>
                      </View>
                    </>
                  )}

                  {selectedDomEdit && (
                    <Pressable
                      style={pill(false)}
                      onPress={() => commitChanges((prev) => prev.filter((c) => c.id !== selectedDomEdit.id))}
                    >
                      <Text style={pillText(false)}>Reset element</Text>
                    </Pressable>
                  )}
                </View>
              ) : (
                <View style={{ gap: 8 }}>
                  <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "700" }}>Live HTML Studio</Text>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 17 }}>
                    • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Browse:</Text> interact normally with tabs, search bars, buttons, and charts.{"\n"}
                    • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Edit:</Text> click any live element to restyle, drag to move, or double-click text to edit inline.{"\n"}
                    • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Comment:</Text> drop numbered amber pins anywhere on the live page for your agent.{"\n"}
                    • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Sync to Agent:</Text> sends exact CSS selectors and changes back to your source HTML/CSS/JS.
                  </Text>
                </View>
              )
            ) : (
              <View style={{ gap: 6 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "700" }}>
                    Changes ({changes.length})
                  </Text>
                  {changes.length > 0 && (
                    <Pressable style={pill(false, "danger")} onPress={() => commitChanges(() => [])}>
                      <Text style={pillText(false, "danger")}>Clear</Text>
                    </Pressable>
                  )}
                </View>
                {changes.length === 0 ? (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                    No edits or comments yet. Switch to Edit or Comment in the toolbar.
                  </Text>
                ) : (
                  changes.map((ch) => (
                    <View
                      key={ch.id}
                      style={{
                        padding: 7,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: ch.kind === "comment" ? "#f59e0b" : theme.colors.border,
                        backgroundColor: theme.colors.surface0,
                        gap: 3,
                      }}
                    >
                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "700", flex: 1 }}>
                          {ch.kind === "comment" ? `Pin: ${ch.text || "(empty)"}` : `<${ch.tag}> ${ch.deleted ? "Hide" : "Edit"}`}
                        </Text>
                        <Pressable onPress={() => commitChanges((prev) => prev.filter((x) => x.id !== ch.id))}>
                          <Text style={{ color: "#dc2626", fontSize: 12, fontWeight: "700", paddingHorizontal: 4 }}>×</Text>
                        </Pressable>
                      </View>
                      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 10, fontFamily: "monospace" }}>
                        {ch.selector}
                      </Text>
                    </View>
                  ))
                )}
              </View>
            )}
          </ScrollView>
        </View>
      )}

      {/* Sync to Agent Modal */}
      <Modal open={syncOpen} onOpenChange={setSyncOpen} title="Sync HTML Edits to Agent">
        <Modal.Content>
        <View style={{ gap: 10, maxHeight: 520 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            Attach these DOM edits &amp; comment pins to your current draft message or send directly to an agent.
          </Text>

          <TextInput
            multiline
            placeholder="Optional extra instructions for the agent…"
            placeholderTextColor={theme.colors.foregroundMuted}
            value={extraNote}
            onChangeText={setExtraNote}
            style={{
              color: theme.colors.foreground,
              backgroundColor: theme.colors.surface0,
              borderWidth: 1,
              borderColor: theme.colors.border,
              borderRadius: 6,
              padding: 8,
              minHeight: 48,
              fontSize: 12,
            }}
          />

          <ScrollView
            style={{
              maxHeight: 160,
              backgroundColor: theme.colors.surface0,
              borderWidth: 1,
              borderColor: theme.colors.border,
              borderRadius: 6,
              padding: 8,
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontFamily: "monospace" }}>
              {builtPrompt}
            </Text>
          </ScrollView>

          {recipients.length > 0 && (
            <View style={{ gap: 4 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Target agent:</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {recipients.slice(0, 5).map((r) => (
                  <Pressable
                    key={r.id}
                    style={pill(selectedAgent?.id === r.id)}
                    onPress={() => setPickedAgentId(r.id)}
                  >
                    <Text style={pillText(selectedAgent?.id === r.id)}>
                      {r.title || r.provider} ({agentStatusLabel(r)})
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          )}

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "flex-end" }}>
            <Pressable
              style={pill(false)}
              onPress={() => {
                copyText(builtPrompt);
                toast.show("Copied HTML edit prompt to clipboard.", { variant: "success" });
              }}
            >
              <Text style={pillText(false)}>Copy</Text>
            </Pressable>
            <Pressable
              disabled={attachingDraft}
              style={pill(true)}
              onPress={() => void handleAttachToDraft("attachment")}
            >
              <Text style={pillText(true)}>{attachingDraft ? "Attaching…" : "Attach to Message"}</Text>
            </Pressable>
            {selectedAgent && (
              <Pressable
                disabled={sendingToAgent}
                style={pill(false, "success")}
                onPress={() => void handleSendToAgent()}
              >
                <Text style={pillText(false, "success")}>{sendingToAgent ? "Sending…" : "Send Directly"}</Text>
              </Pressable>
            )}
          </View>
        </View>
        </Modal.Content>
      </Modal>

      {/* Help Modal */}
      <Modal open={helpOpen} onOpenChange={setHelpOpen} title="Live HTML Studio Guide">
        <Modal.Content>
        <View style={{ gap: 8 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 19 }}>
            • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Browse Mode:</Text> Full live browser preview — click tabs, use search bars, toggle themes, and explore interactive widgets normally.{"\n"}
            • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Edit Mode:</Text> Click any live DOM element in your current view to inspect its CSS selector, double-click text to edit inline, drag to nudge its offset, or change size/color/visibility.{"\n"}
            • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Comment Mode:</Text> Click anywhere on the page to drop numbered amber pins anchored to the exact DOM element.{"\n"}
            • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Sync to Agent:</Text> Sends exact CSS selectors, element text, active tab context, and all edits/comments straight to your Paseo agent.
          </Text>
        </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}
