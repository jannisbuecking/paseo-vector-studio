import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, PanResponder, Platform, Pressable, Text, View, useWindowDimensions } from "react-native";
import type { PluginHostProps, PluginTab } from "@getpaseo/plugin/client";
import { useComposers, usePaseo, useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import {
  findSourcesRpc,
  inspectFigureRpc,
  listImagesRpc,
  pageOpRpc,
  previewFigureRpc,
  revertFigureRpc,
  saveFigureRpc,
  savePreviewPngRpc,
  thumbnailsRpc,
  type BBox,
  type EditOperation,
  type PageOpAction,
  type RegionCandidate,
  type SourceMatch,
  type TextAlign,
  type TextElement,
} from "../shared/contracts";
import { buildAgentSyncPrompt, summarizeOperation, type PageEditsBundle } from "../shared/prompt-builder";
import {
  agentStatusLabel,
  pickDefaultRecipient,
  sendEditsToAgent,
  workspaceRecipients,
  type SyncAgentsApi,
  type WorkspaceAgentInfo,
} from "./agent-sync";
import { FigureCanvas, selectionKey, type DrawToolKind, type SelectionItem } from "./canvas";
import { HtmlStudioView } from "./html-studio";
import { PageStrip } from "./page-strip";
import {
  attachKeyboardShortcuts,
  attachTrackpadGestures,
  attachWebHover,
  formatShortcutLabel,
  getPlatformInfo,
  markWebToolbar,
  setWebCursor,
  setWebScrollLocked,
  setWebTitle,
  shouldTooltipAlignLeft,
  styleWebTooltip,
} from "./web-gestures";
import {
  applyGroupDelete,
  applyItemDeltas,
  computeAlignDeltas,
  computeDistributeDeltas,
  currentBBoxOf,
  describeSelectionItem,
  type GroupAlignMode,
  type GroupContext,
  type GroupDistributeAxis,
} from "./group-ops";

export const FIGURE_ATTACHMENT_SOURCE_ID = "figure-edits";

const STANDARD_COLOR_SWATCHES = [
  "#000000",
  "#4b5563",
  "#9ca3af",
  "#ffffff",
  "#dc2626",
  "#ea580c",
  "#e69f00",
  "#16a34a",
  "#00a087",
  "#2563eb",
  "#3c5488",
  "#7c3aed",
] as const;

const EXTENDED_PALETTE_SWATCHES = [
  "#111827", "#374151", "#6b7280", "#d1d5db", "#f3f4f6", "#7f1d1d",
  "#b91c1c", "#ef4444", "#f87171", "#fca5a5", "#7c2d12", "#c2410c",
  "#f97316", "#fb923c", "#f59e0b", "#eab308", "#facc15", "#fde047",
  "#14532d", "#15803d", "#22c55e", "#4ade80", "#115e59", "#0d9488",
  "#14b8a6", "#2dd4bf", "#0c4a6e", "#0284c7", "#38bdf8", "#1e3a8a",
  "#1d4ed8", "#60a5fa", "#4c1d95", "#6d28d9", "#a855f7", "#db2777",
] as const;

function ColorPickerRow({
  activeColor,
  documentColors,
  customColors,
  onAddCustomColor,
  onRemoveCustomColor,
  onClearCustomColors,
  theme,
  onSelect,
}: {
  activeColor: string;
  documentColors: readonly string[];
  customColors: readonly string[];
  onAddCustomColor: (hex: string) => void;
  onRemoveCustomColor: (hex: string) => void;
  onClearCustomColors: () => void;
  theme: PluginHostProps["theme"];
  onSelect: (hex: string) => void;
}) {
  const [hexDraft, setHexDraft] = useState(activeColor || "#000000");
  const [focused, setFocused] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    if (!focused) setHexDraft(activeColor || "#000000");
  }, [activeColor, focused]);

  const commitHex = () => {
    setFocused(false);
    const raw = hexDraft.trim();
    const cleaned = raw.startsWith("#") ? raw : `#${raw}`;
    if (/^#[0-9a-fA-F]{6}$/.test(cleaned)) {
      const norm = cleaned.toLowerCase();
      onAddCustomColor(norm);
      onSelect(norm);
    } else {
      setHexDraft(activeColor || "#000000");
    }
  };

  const normActive = activeColor.toLowerCase();
  const extraCustomColors = customColors.filter(
    (c) => !(STANDARD_COLOR_SWATCHES as readonly string[]).includes(c),
  );

  const renderSwatch = (hex: string, keyPrefix: string) => (
    <Pressable
      key={`${keyPrefix}_${hex}`}
      accessibilityLabel={`Color ${hex}`}
      onPress={() => onSelect(hex)}
      style={{
        width: 20,
        height: 20,
        borderRadius: 10,
        backgroundColor: hex,
        borderWidth: normActive === hex ? 2 : 1,
        borderColor: normActive === hex ? theme.colors.accent : theme.colors.border,
      }}
    />
  );

  const renderRemovableCustomSwatch = (hex: string) => (
    <View key={`cust_${hex}`} style={{ position: "relative", width: 22, height: 22, justifyContent: "center", alignItems: "center" }}>
      <Pressable
        accessibilityLabel={`Custom color ${hex}`}
        onPress={() => onSelect(hex)}
        style={{
          width: 20,
          height: 20,
          borderRadius: 10,
          backgroundColor: hex,
          borderWidth: normActive === hex ? 2 : 1,
          borderColor: normActive === hex ? theme.colors.accent : theme.colors.border,
        }}
      />
      <Pressable
        accessibilityLabel={`Remove custom color ${hex}`}
        onPress={(e) => {
          e?.stopPropagation?.();
          onRemoveCustomColor(hex);
        }}
        hitSlop={4}
        style={{
          position: "absolute",
          top: -3,
          right: -3,
          width: 12,
          height: 12,
          borderRadius: 6,
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Text style={{ color: theme.colors.foreground, fontSize: 8, fontWeight: "800", lineHeight: 9 }}>×</Text>
      </Pressable>
    </View>
  );

  return (
    <View style={{ gap: 8 }}>
      {/* Section 1: All colors extracted from the current document */}
      {documentColors.length > 0 && (
        <View style={{ gap: 4 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
            Document colors ({documentColors.length})
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {documentColors.map((hex) => renderSwatch(hex, "pdf"))}
          </View>
        </View>
      )}

      {/* Section 2: 12 Standard colors + removable custom colors + Palette + #hex input */}
      <View style={{ gap: 5 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
            Standard colors
          </Text>
          {extraCustomColors.length > 0 && (
            <Pressable onPress={onClearCustomColors} hitSlop={4}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, textDecorationLine: "underline" }}>
                Clear custom
              </Text>
            </Pressable>
          )}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {STANDARD_COLOR_SWATCHES.map((hex) => renderSwatch(hex, "std"))}
          {extraCustomColors.map((hex) => renderRemovableCustomSwatch(hex))}
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: 2 }}>
          <Pressable
            onPress={() => setPaletteOpen((v) => !v)}
            style={{
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 5,
              borderWidth: 1,
              borderColor: paletteOpen ? theme.colors.accent : theme.colors.border,
              backgroundColor: paletteOpen ? theme.colors.accent : theme.colors.surface0,
            }}
          >
            <Text
              style={{
                fontSize: 11,
                fontWeight: "600",
                color: paletteOpen ? theme.colors.accentForeground : theme.colors.foreground,
              }}
            >
              {paletteOpen ? "Hide Palette" : "+ Palette"}
            </Text>
          </Pressable>

          <TextInput
            value={hexDraft}
            onFocus={() => setFocused(true)}
            onChangeText={setHexDraft}
            onBlur={commitHex}
            onSubmitEditing={commitHex}
            placeholder="#000000"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              width: 74,
              color: theme.colors.foreground,
              backgroundColor: theme.colors.surface0,
              borderWidth: 1,
              borderColor: focused ? theme.colors.accent : theme.colors.border,
              borderRadius: 5,
              paddingHorizontal: 6,
              paddingVertical: 3,
              fontSize: 11,
              fontFamily: "monospace",
            }}
          />
          <Pressable
            onPress={commitHex}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 4,
              borderRadius: 5,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
            }}
          >
            <Text style={{ fontSize: 11, fontWeight: "600", color: theme.colors.foreground }}>Apply</Text>
          </Pressable>
        </View>

        {paletteOpen && (
          <View
            style={{
              padding: 8,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
              flexDirection: "row",
              flexWrap: "wrap",
              gap: 5,
            }}
          >
            {EXTENDED_PALETTE_SWATCHES.map((hex) => (
              <Pressable
                key={`ext_${hex}`}
                accessibilityLabel={`Pick ${hex}`}
                onPress={() => {
                  onAddCustomColor(hex);
                  onSelect(hex);
                }}
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 4,
                  backgroundColor: hex,
                  borderWidth: normActive === hex ? 2 : 1,
                  borderColor: normActive === hex ? theme.colors.accent : theme.colors.border,
                }}
              />
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

export interface FigureEditorViewProps {
  workspaceId: string;
  path: string;
  theme: PluginHostProps["theme"];
  layout: PluginHostProps["layout"];
  revision?: number;
  tab?: PluginTab;
  onBack?: () => void;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err ?? "Unknown error");
}

function basenameOf(p: string): string {
  const parts = p.split("/");
  return parts[parts.length - 1] || p;
}

function elementTypeTitle(t: RegionCandidate["elementType"]): string {
  switch (t) {
    case "legend":
      return "Legend / Box";
    case "bar":
      return "Bar";
    case "shape":
      return "Shape / Box";
    case "bracket":
      return "Bracket / Line";
    case "error_bar":
      return "Error Bar";
    case "curve":
      return "Data Series Curve";
    case "axis":
      return "Axis Line";
    case "image":
      return "Embedded Image";
    default:
      return "Selected Region";
  }
}

function NumericBox({
  value,
  min,
  max,
  decimals = 1,
  unit,
  theme,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  decimals?: number;
  unit: string;
  theme: PluginHostProps["theme"];
  onCommit: (next: number) => void;
}) {
  const formatted = decimals === 0 ? String(Math.round(value)) : value.toFixed(decimals);
  const [draft, setDraft] = useState(formatted);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(formatted);
  }, [formatted, focused]);

  const commit = () => {
    setFocused(false);
    const parsed = Number.parseFloat(draft.replace(",", "."));
    if (!Number.isFinite(parsed)) {
      setDraft(formatted);
      return;
    }
    const clamped = Math.max(min, Math.min(max, parsed));
    const factor = Math.pow(10, decimals);
    const rounded = Math.round(clamped * factor) / factor;
    setDraft(decimals === 0 ? String(Math.round(rounded)) : rounded.toFixed(decimals));
    if (Math.abs(rounded - value) >= 0.01) {
      onCommit(rounded);
    }
  };

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      <TextInput
        value={draft}
        onFocus={() => setFocused(true)}
        onChangeText={setDraft}
        onBlur={commit}
        onSubmitEditing={commit}
        keyboardType="numeric"
        selectTextOnFocus
        style={{
          width: 48,
          textAlign: "center",
          color: theme.colors.foreground,
          backgroundColor: theme.colors.surface0,
          borderWidth: 1,
          borderColor: focused ? theme.colors.accent : theme.colors.border,
          borderRadius: 5,
          paddingHorizontal: 4,
          paddingVertical: 3,
          fontSize: 12,
          fontWeight: "600",
        }}
      />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{unit}</Text>
    </View>
  );
}

function ToolbarIconBtn({
  tooltip,
  disabled,
  style,
  theme,
  onPress,
  children,
}: {
  tooltip: string;
  disabled?: boolean;
  style: object | object[];
  theme: PluginHostProps["theme"];
  onPress: () => void;
  children: React.ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const [alignLeft, setAlignLeft] = useState(false);
  const [hostNode, setHostNode] = useState<unknown>(null);

  useEffect(() => {
    if (!hostNode) return;
    setWebTitle(hostNode, tooltip);
    return attachWebHover(hostNode, (isOver) => {
      if (isOver) setAlignLeft(shouldTooltipAlignLeft(hostNode));
      setHovered(isOver);
    });
  }, [hostNode, tooltip]);

  return (
    <View
      ref={setHostNode}
      style={{ position: "relative", zIndex: hovered ? 200 : 1 }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tooltip}
        disabled={disabled}
        onPress={() => {
          setHovered(false);
          onPress();
        }}
        style={style}
      >
        {children}
      </Pressable>
      {hovered && (
        <View
          ref={styleWebTooltip}
          pointerEvents="none"
          style={{
            position: "absolute",
            top: "100%",
            ...(alignLeft ? { left: 0 } : { right: 0 }),
            marginTop: 5,
            backgroundColor: theme.colors.surface2 ?? "#1e293b",
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderRadius: 5,
            paddingHorizontal: 8,
            paddingVertical: 4,
            zIndex: 300,
          }}
        >
          <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "600" }}>
            {tooltip}
          </Text>
        </View>
      )}
    </View>
  );
}

export function FigureEditorView(props: FigureEditorViewProps) {
  const lower = props.path.toLowerCase();
  if (Platform.OS === "web" && (lower.endsWith(".html") || lower.endsWith(".htm"))) {
    return (
      <HtmlStudioView
        workspaceId={props.workspaceId}
        path={props.path}
        theme={props.theme}
        layout={props.layout}
        revision={props.revision}
        tab={props.tab}
        attachmentSourceId={FIGURE_ATTACHMENT_SOURCE_ID}
        onBack={props.onBack}
      />
    );
  }
  return <VectorDocumentEditorView {...props} />;
}

function VectorDocumentEditorView({
  workspaceId,
  path,
  theme,
  layout,
  revision,
  tab,
  onBack,
}: FigureEditorViewProps) {
  const toast = useToast();
  const paseo = usePaseo();
  const { width: winWidth, height: winHeight } = useWindowDimensions();

  const inspectRpc = useRpc(inspectFigureRpc);
  const previewRpc = useRpc(previewFigureRpc);
  const saveRpc = useRpc(saveFigureRpc);
  const revertRpc = useRpc(revertFigureRpc);
  const findSources = useRpc(findSourcesRpc);
  const savePreviewPng = useRpc(savePreviewPngRpc);
  const fetchThumbnails = useRpc(thumbnailsRpc);
  const runPageOp = useRpc(pageOpRpc);
  const fetchWorkspaceImages = useRpc(listImagesRpc);

  const [pageIndex, setPageIndex] = useState(0);
  const [zoom, setZoom] = useState(1.0);
  const [nudgeStep, setNudgeStep] = useState<number>(4);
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
  const platformInfo = useMemo(() => getPlatformInfo(), []);
  const [canvasViewportNode, setCanvasViewportNode] = useState<unknown>(null);
  const [sidebarOpen, setSidebarOpen] = useState(() => !layout.compact && winWidth >= 900);
  const [sidebarWidth, setSidebarWidth] = useState(210);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [pagesOpen, setPagesOpen] = useState(false);
  const [pageOpBusy, setPageOpBusy] = useState(false);
  const [drawTool, setDrawTool] = useState<DrawToolKind | null>(null);
  const [compareMode, setCompareMode] = useState(false);
  const [insertModalOpen, setInsertModalOpen] = useState(false);
  const [imageSearch, setImageSearch] = useState("");
  const [helpOpen, setHelpOpen] = useState(false);
  const addSeqRef = useRef(0);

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
          setResizingSidebar(true);
        },
        onPanResponderMove: (_, gs) => {
          // Dragging divider left (negative dx) makes the right sidebar wider; dragging right makes it narrower
          const next = Math.max(210, Math.min(560, Math.round(sidebarResizeStartRef.current - gs.dx)));
          setSidebarWidth(next);
        },
        onPanResponderRelease: () => setResizingSidebar(false),
        onPanResponderTerminate: () => setResizingSidebar(false),
      }),
    [],
  );

  // macOS trackpad pinch-to-zoom & simultaneous 2D horizontal/vertical touchpad scrolling
  useEffect(() => {
    if (!canvasViewportNode) return;
    return attachTrackpadGestures(canvasViewportNode, (factor) => {
      setZoom((prev) => {
        const next = Math.max(0.4, Math.min(3.5, prev * factor));
        return Math.round(next * 100) / 100;
      });
    });
  }, [canvasViewportNode]);

  // Bucketed high-DPI render target so zoomed-in vector figures stay razor-sharp (up to 600 DPI!)
  const renderDpi = useMemo(() => {
    const raw = Math.round((220 * Math.max(1, zoom)) / 60) * 60;
    return Math.max(220, Math.min(600, raw));
  }, [zoom]);

  // Atomic edit operations + undo/redo history (avoids nested setState in React 19 StrictMode)
  const [history, setHistory] = useState<{
    past: EditOperation[][];
    present: EditOperation[];
    future: EditOperation[][];
  }>({ past: [], present: [], future: [] });
  const operations = history.present;
  const undoStack = history.past;
  const redoStack = history.future;
  const [customRegions, setCustomRegions] = useState<RegionCandidate[]>([]);
  const [dirty, setDirty] = useState(false);

  const [selections, setSelections] = useState<SelectionItem[]>([]);
  const [inlineEditTarget, setInlineEditTarget] = useState<{ kind: "text" | "added" | "comment"; id: string } | null>(null);
  const [commentMode, setCommentMode] = useState(false);
  const [pageEditsMap, setPageEditsMap] = useState<Record<number, EditOperation[]>>({});
  const [pageDimsMap, setPageDimsMap] = useState<Record<number, { widthPt: number; heightPt: number }>>({});
  const [lastMarqueeBbox, setLastMarqueeBbox] = useState<BBox | null>(null);
  const selection = selections.length === 1 ? selections[0] : null;
  const selectedKeySet = useMemo(() => new Set(selections.map(selectionKey)), [selections]);
  const [elementSearch, setElementSearch] = useState("");
  const [inspectorTab, setInspectorTab] = useState<"selected" | "edits" | "elements">("selected");
  const [canvasDragging, setCanvasDragging] = useState(false);

  // Live vector preview state (tracks exact renderedOps atomically with imageUri so optimistic drag/edit overlays swap with 0 flicker!)
  const [previewState, setPreviewState] = useState<{
    uri: string;
    base64: string;
    renderedOps: EditOperation[];
  } | null>(null);
  const previewUri = previewState?.uri ?? null;
  const previewBase64 = previewState?.base64 ?? null;
  const [previewPending, setPreviewPending] = useState(false);
  const previewSeqRef = useRef(0);

  // Saving / Save As / reverting
  const [saving, setSaving] = useState(false);
  const [reverting, setReverting] = useState(false);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saveAsPath, setSaveAsPath] = useState("");

  // Sync to Code modal state
  const [syncOpen, setSyncOpen] = useState(false);
  const [extraNote, setExtraNote] = useState("");
  const [attachImage, setAttachImage] = useState(true);
  const [pickedAgentId, setPickedAgentId] = useState<string | null>(null);
  const [sendingToAgent, setSendingToAgent] = useState(false);
  const [attachingDraft, setAttachingDraft] = useState(false);
  const [detectedSources, setDetectedSources] = useState<SourceMatch[]>([]);
  const [findingSources, setFindingSources] = useState(false);

  // Inspect figure page at crisp 220 DPI base (refetches when file changes on disk or tab revision bumps)
  const inspectQuery = useQuery({
    queryKey: ["fig-editor.inspect", workspaceId, path, pageIndex, revision ?? 0],
    queryFn: () => inspectRpc({ workspaceId, path, pageIndex, dpi: 220 }),
    staleTime: 2_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });

  const fig = inspectQuery.data;
  const isNonPdfSource = !path.toLowerCase().endsWith(".pdf");

  const thumbnailsQuery = useQuery({
    queryKey: ["fig-editor.thumbs", workspaceId, path, fig?.sourceMtimeMs ?? 0, fig?.pageCount ?? 0],
    queryFn: () => fetchThumbnails({ workspaceId, path, maxPages: 40 }),
    enabled: pagesOpen && Boolean(fig),
    staleTime: 5_000,
  });

  const imagesQuery = useQuery({
    queryKey: ["fig-editor.images", workspaceId, imageSearch],
    queryFn: () => fetchWorkspaceImages({ workspaceId, query: imageSearch }),
    enabled: insertModalOpen,
    staleTime: 5_000,
  });

  const allPagesBundlesRef = useRef<PageEditsBundle[]>([]);

  const handlePageOp = useCallback(
    async (targetPageIdx: number, action: PageOpAction) => {
      if (pageOpBusy) return;
      setPageOpBusy(true);
      try {
        const livePagesPayload: Record<string, EditOperation[]> = {};
        for (const b of allPagesBundlesRef.current) {
          if (b.operations.length > 0) livePagesPayload[String(b.pageIndex)] = [...b.operations];
        }
        const res = await runPageOp({
          workspaceId,
          path,
          pageIndex: targetPageIdx,
          action,
          ...(Object.keys(livePagesPayload).length > 0 ? { pagesOperations: livePagesPayload } : {}),
        });
        loadedKeyRef.current = "";
        loadedFileKeyRef.current = "";
        setPageIndex(res.newPageIndex);
        toast.show(`Page updated (${res.pageCount} page${res.pageCount === 1 ? "" : "s"}).`, { variant: "success" });
        await inspectQuery.refetch();
        void thumbnailsQuery.refetch();
      } catch (err) {
        toast.error(`Page action failed: ${errorMessage(err)}`);
      } finally {
        setPageOpBusy(false);
      }
    },
    [pageOpBusy, runPageOp, workspaceId, path, toast, inspectQuery, thumbnailsQuery],
  );

  // Reset operations when switching file or when PDF regenerates on disk; preserve unsaved edits across pages!
  const loadedKeyRef = useRef<string>("");
  const loadedFileKeyRef = useRef<string>("");
  const pageEditsMapRef = useRef<Record<number, EditOperation[]>>({});
  pageEditsMapRef.current = pageEditsMap;

  useEffect(() => {
    if (!fig) return;
    const fileKey = `${workspaceId}:${path}:${fig.sourceMtimeMs}`;
    const pageKey = `${fileKey}:${fig.pageIndex}`;
    if (loadedKeyRef.current === pageKey) return;

    const isNewFileOrRegen = loadedFileKeyRef.current !== fileKey;
    const wasSamePathRegen =
      isNewFileOrRegen && loadedFileKeyRef.current.startsWith(`${workspaceId}:${path}:`);
    loadedKeyRef.current = pageKey;
    loadedFileKeyRef.current = fileKey;

    setPageDimsMap((prev) => ({ ...prev, [fig.pageIndex]: { widthPt: fig.widthPt, heightPt: fig.heightPt } }));

    if (isNewFileOrRegen) {
      const seeded: Record<number, EditOperation[]> = {};
      if (fig.allPagesOperations) {
        for (const [k, list] of Object.entries(fig.allPagesOperations)) {
          const idx = Number(k);
          if (Number.isInteger(idx) && list.length > 0) seeded[idx] = list;
        }
      }
      if (fig.savedOperations && fig.savedOperations.length > 0) {
        seeded[fig.pageIndex] = fig.savedOperations;
      }
      setPageEditsMap(seeded);
      setHistory({ past: [], present: fig.savedOperations ?? [], future: [] });
      setDirty(false);
    } else {
      // Switching pages inside the same PDF: restore any unsaved in-memory edits for this page!
      const cachedPageOps = pageEditsMapRef.current[fig.pageIndex];
      setHistory({ past: [], present: cachedPageOps ?? fig.savedOperations ?? [], future: [] });
    }

    setCustomRegions([]);
    setSelections([]);
    setInlineEditTarget(null);
    setCommentMode(false);
    setLastMarqueeBbox(null);
    setPreviewState(null);
    if (wasSamePathRegen) {
      toast.show("PDF updated on disk — loaded fresh version.", { variant: "info" });
    }
  }, [fig, workspaceId, path, toast]);

  // Keep multi-page edits map in sync with current page's operations
  useEffect(() => {
    if (!fig) return;
    setPageEditsMap((prev) => {
      const existing = prev[fig.pageIndex];
      if (existing === operations) return prev;
      const next = { ...prev };
      if (operations.length > 0) next[fig.pageIndex] = operations;
      else delete next[fig.pageIndex];
      return next;
    });
  }, [fig, operations]);

  // Aggregate edits across ALL pages of this PDF for Save & Sync to Agent
  const allPagesBundles = useMemo<PageEditsBundle[]>(() => {
    if (!fig) return [];
    const byPage = new Map<number, EditOperation[]>();
    for (const [k, list] of Object.entries(pageEditsMap)) {
      const idx = Number(k);
      if (Number.isInteger(idx) && list.length > 0) byPage.set(idx, list);
    }
    if (operations.length > 0) byPage.set(fig.pageIndex, operations);
    else byPage.delete(fig.pageIndex);

    return [...byPage.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([pIdx, ops]) => {
        const dims = pageDimsMap[pIdx] ?? { widthPt: fig.widthPt, heightPt: fig.heightPt };
        return { pageIndex: pIdx, widthPt: dims.widthPt, heightPt: dims.heightPt, operations: ops };
      });
  }, [fig, pageEditsMap, pageDimsMap, operations]);

  const totalEditCount = useMemo(
    () => allPagesBundles.reduce((sum, p) => sum + p.operations.length, 0),
    [allPagesBundles],
  );
  allPagesBundlesRef.current = allPagesBundles;

  // Exclude comment pins from live canvas preview triggers (comments render directly on canvas!)
  const visualOperations = useMemo(() => operations.filter((op) => op.kind !== "comment"), [operations]);
  const visualOpsKey = useMemo(() => JSON.stringify(visualOperations), [visualOperations]);
  const hasVisualEdits = visualOperations.length > 0;

  useEffect(() => {
    tab?.setModified(dirty);
  }, [dirty, tab]);

  useEffect(() => {
    setWebScrollLocked(canvasViewportNode, canvasDragging);
  }, [canvasViewportNode, canvasDragging]);

  // Fast debounced live vector preview via PyMuPDF (cached doc+fonts; 45ms edit debounce + 0ms optimistic canvas layer!)
  useEffect(() => {
    if (!fig) return;
    if (visualOperations.length === 0 && renderDpi <= 220) {
      previewSeqRef.current++;
      setPreviewState(null);
      setPreviewPending(false);
      return;
    }
    const seq = ++previewSeqRef.current;
    const opsSnapshot = visualOperations;
    setPreviewPending(true);
    const delay = visualOperations.length === 0 ? 140 : 45;
    const timer = setTimeout(() => {
      void previewRpc({ workspaceId, path, pageIndex: fig.pageIndex, dpi: renderDpi, operations: opsSnapshot })
        .then((res) => {
          if (previewSeqRef.current !== seq) return;
          setPreviewState({ uri: res.imageDataUri, base64: res.imageBase64, renderedOps: opsSnapshot });
          setPreviewPending(false);
        })
        .catch((err) => {
          if (previewSeqRef.current !== seq) return;
          setPreviewPending(false);
          toast.error(`Preview failed: ${errorMessage(err)}`);
        });
    }, delay);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visualOpsKey, renderDpi, fig, workspaceId, path, previewRpc, toast]);

  const commitOps = useCallback((updater: (prev: EditOperation[]) => EditOperation[]) => {
    setHistory((h) => {
      const next = updater(h.present);
      if (next === h.present) return h;
      return {
        past: [...h.past.slice(-39), h.present],
        present: next,
        future: [],
      };
    });
    setDirty(true);
  }, []);

  const handleUndo = useCallback(() => {
    setHistory((h) => {
      if (h.past.length === 0) return h;
      const previous = h.past[h.past.length - 1];
      return {
        past: h.past.slice(0, -1),
        present: previous,
        future: [...h.future.slice(-39), h.present],
      };
    });
    setDirty(true);
  }, []);

  const handleRedo = useCallback(() => {
    setHistory((h) => {
      if (h.future.length === 0) return h;
      const next = h.future[h.future.length - 1];
      return {
        past: [...h.past.slice(-39), h.present],
        present: next,
        future: h.future.slice(0, -1),
      };
    });
    setDirty(true);
  }, []);

  const handleClearAll = useCallback(() => {
    if (operations.length === 0 && customRegions.length === 0) return;
    if (operations.length > 0) commitOps(() => []);
    setCustomRegions([]);
    setSelections([]);
    setLastMarqueeBbox(null);
  }, [operations.length, customRegions.length, commitOps]);

  const removeOpById = useCallback(
    (id: string) => {
      commitOps((prev) => prev.filter((op) => op.id !== id));
    },
    [commitOps],
  );

  // Only default a heading to centered alignment if it is horizontally centered on the page
  const defaultAlignFor = useCallback(
    (textEl: TextElement): TextAlign => {
      if (!fig || textEl.role !== "heading") return "left";
      const boxCenter = (textEl.bbox[0] + textEl.bbox[2]) * 0.5;
      return Math.abs(boxCenter - fig.widthPt * 0.5) <= fig.widthPt * 0.06 ? "center" : "left";
    },
    [fig],
  );

  // Upsert a text edit (rename, move, align, style)
  const upsertTextEdit = useCallback(
    (
      textEl: TextElement,
      patch: Partial<{
        newText: string;
        dx: number;
        dy: number;
        fontSize: number;
        bold: boolean;
        italic: boolean;
        color: string;
        align: TextAlign;
      }>,
    ) => {
      const defAlign = defaultAlignFor(textEl);
      commitOps((prev) => {
        const existing = prev.find((op) => op.id === textEl.id);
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
        const updated = { ...base, ...patch };
        const unchanged =
          updated.newText === textEl.text &&
          Math.abs(updated.dx) < 0.1 &&
          Math.abs(updated.dy) < 0.1 &&
          Math.abs(updated.fontSize - textEl.fontSize) < 0.1 &&
          updated.bold === textEl.bold &&
          updated.italic === textEl.italic &&
          updated.color === textEl.color &&
          (updated.align ?? "left") === defAlign;
        const filtered = prev.filter((op) => op.id !== textEl.id);
        return unchanged ? filtered : [...filtered, updated];
      });
    },
    [commitOps, defaultAlignFor],
  );

  const toggleDeleteText = useCallback(
    (textEl: TextElement) => {
      commitOps((prev) => {
        const existing = prev.find((op) => op.id === textEl.id);
        const filtered = prev.filter((op) => op.id !== textEl.id);
        if (existing?.kind === "delete_text") return filtered;
        return [
          ...filtered,
          {
            kind: "delete_text",
            id: textEl.id,
            text: textEl.text,
            bbox: textEl.bbox,
            bgColor: textEl.bgColor,
          },
        ];
      });
    },
    [commitOps],
  );

  const handleMoveText = useCallback(
    (id: string, dxDelta: number, dyDelta: number) => {
      if (!fig) return;
      commitOps((prev) =>
        applyItemDeltas(prev, [{ item: { kind: "text", id }, dx: dxDelta, dy: dyDelta }], {
          texts: fig.texts,
          regions: [],
          defaultAlignFor,
        }),
      );
    },
    [fig, defaultAlignFor, commitOps],
  );

  const handleMoveAddedText = useCallback(
    (id: string, dxDelta: number, dyDelta: number) => {
      commitOps((prev) =>
        prev.map((op) =>
          op.kind === "add_text" && op.id === id
            ? {
                ...op,
                x: Math.round((op.x + dxDelta) * 10) / 10,
                y: Math.round((op.y + dyDelta) * 10) / 10,
              }
            : op,
        ),
      );
    },
    [commitOps],
  );

  const handleAddTextAt = useCallback(
    (xPt: number, yPt: number) => {
      const id = `add_${Date.now().toString(36)}_${++addSeqRef.current}`;
      commitOps((prev) => [
        ...prev,
        {
          kind: "add_text",
          id,
          text: "New label",
          x: xPt,
          y: yPt,
          fontSize: 9,
          bold: false,
          italic: false,
          color: "#111111",
          angle: 0,
          align: "left",
        },
      ]);
      setSelections([{ kind: "added", id }]);
      setInlineEditTarget({ kind: "added", id });
      setInspectorTab("selected");
    },
    [commitOps],
  );

  // Upsert a graphic/region edit (move, scale, recolor)
  const upsertRegionEdit = useCallback(
    (
      reg: RegionCandidate,
      patch: Partial<{
        dx: number;
        dy: number;
        scale: number;
        recolorHex: string | null;
      }>,
    ) => {
      commitOps((prev) => {
        const existing = prev.find((op) => op.id === reg.id);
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
        const updated = { ...base, ...patch };
        const unchanged =
          Math.abs(updated.dx) < 0.1 &&
          Math.abs(updated.dy) < 0.1 &&
          Math.abs((updated.scale ?? 1) - 1) < 0.01 &&
          !updated.recolorHex;
        const filtered = prev.filter((op) => op.id !== reg.id);
        return unchanged ? filtered : [...filtered, updated];
      });
    },
    [commitOps],
  );

  const handleMoveRegion = useCallback(
    (reg: RegionCandidate, dxDelta: number, dyDelta: number) => {
      if (!fig) return;
      commitOps((prev) =>
        applyItemDeltas(prev, [{ item: { kind: "region", id: reg.id }, dx: dxDelta, dy: dyDelta }], {
          texts: fig.texts,
          regions: [reg],
          defaultAlignFor,
        }),
      );
    },
    [fig, defaultAlignFor, commitOps],
  );

  const toggleDeleteRegion = useCallback(
    (reg: RegionCandidate) => {
      commitOps((prev) => {
        const existing = prev.find((op) => op.id === reg.id);
        const filtered = prev.filter((op) => op.id !== reg.id);
        if (existing?.kind === "delete_region") return filtered;
        return [
          ...filtered,
          {
            kind: "delete_region",
            id: reg.id,
            elementType: reg.elementType,
            label: reg.label,
            bbox: reg.bbox,
            bgColor: reg.bgColor,
            containedTexts: reg.containedTexts,
          },
        ];
      });
    },
    [commitOps],
  );

  const handleCreateCustomRegion = useCallback(
    (bbox: BBox) => {
      const contained = (fig?.texts ?? [])
        .filter((t) => {
          const cx = (t.bbox[0] + t.bbox[2]) * 0.5;
          const cy = (t.bbox[1] + t.bbox[3]) * 0.5;
          return cx >= bbox[0] && cx <= bbox[2] && cy >= bbox[1] && cy <= bbox[3];
        })
        .map((t) => t.text);
      const id = `custom_${Date.now().toString(36)}`;
      const label =
        contained.length > 0
          ? `Region: ${contained.slice(0, 2).join(" / ")}${contained.length > 2 ? ` (+${contained.length - 2})` : ""}`
          : `Region [${bbox[0].toFixed(0)}, ${bbox[1].toFixed(0)}]`;
      // Store as a selectable region without recording a no-op edit until the user actually moves/scales/deletes it!
      setCustomRegions((prev) => [
        ...prev,
        {
          id,
          elementType: "region",
          label,
          bbox,
          bgColor: "#ffffff",
          fillColor: null,
          strokeColor: null,
          containedTexts: contained.slice(0, 12),
        },
      ]);
      setSelections([{ kind: "region", id }]);
      setLastMarqueeBbox(null);
      setInspectorTab("selected");
      toast.show("Region selected — drag, nudge, scale, or delete it.", { variant: "info" });
    },
    [fig, toast],
  );

  // Instant vector PDF Save (overwrite or custom Save As path)
  const handleSave = async (customPath?: string) => {
    if (!fig || saving) return;
    setSaving(true);
    try {
      const pagesPayload: Record<string, EditOperation[]> = {};
      for (const b of allPagesBundles) {
        if (b.operations.length > 0) pagesPayload[String(b.pageIndex)] = [...b.operations];
      }
      const res = await saveRpc({
        workspaceId,
        path,
        pageIndex: fig.pageIndex,
        mode: customPath ? "copy" : "overwrite",
        ...(customPath ? { customOutputPath: customPath } : {}),
        operations,
        pagesOperations: pagesPayload,
      });
      setDirty(false);
      setSaveAsOpen(false);
      toast.show(
        res.createdBackup
          ? `Saved ${res.savedPath} (original backed up to ${res.backupPath})`
          : `Saved ${res.savedPath}`,
        { variant: "success" },
      );
      void inspectQuery.refetch();
    } catch (err) {
      toast.error(`Save failed: ${errorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const openSaveAsModal = useCallback(() => {
    const dot = path.lastIndexOf(".");
    const suggested = dot > 0 ? `${path.slice(0, dot)}_edited.pdf` : `${path}_edited.pdf`;
    setSaveAsPath(suggested);
    setSaveAsOpen(true);
  }, [path]);

  // Revert to original backup
  const handleRevert = async () => {
    if (!fig || reverting) return;
    setReverting(true);
    try {
      const res = await revertRpc({ workspaceId, path });
      if (res.reverted) {
        loadedKeyRef.current = "";
        loadedFileKeyRef.current = "";
        setPageEditsMap({});
        setHistory({ past: [], present: [], future: [] });
        setCustomRegions([]);
        setDirty(false);
        setSelections([]);
        setLastMarqueeBbox(null);
        toast.show("Reverted to original PDF.", { variant: "success" });
        void inspectQuery.refetch();
      } else {
        toast.show("No original backup found.", { variant: "warning" });
      }
    } catch (err) {
      toast.error(`Revert failed: ${errorMessage(err)}`);
    } finally {
      setReverting(false);
    }
  };

  // Agent listing & live composers for attaching to current message without sending!
  const agentsQuery = useQuery({
    queryKey: ["fig-editor.agents", workspaceId, syncOpen],
    queryFn: async () => {
      const res = await paseo.agents.list({ page: { limit: 100 } });
      return res.entries.map((e) => e.agent as unknown as WorkspaceAgentInfo);
    },
    enabled: syncOpen,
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

  // Open Sync modal & auto-detect matching source scripts/documents across all edited pages
  const openSyncModal = () => {
    setSyncOpen(true);
    setFindingSources(true);
    const terms: string[] = [];
    for (const bundle of allPagesBundles) {
      for (const op of bundle.operations) {
        if (op.kind === "delete_text") terms.push(op.text);
        else if (op.kind === "edit_text") terms.push(op.originalText);
        else if (op.kind === "move_region" || op.kind === "delete_region") terms.push(...op.containedTexts.slice(0, 3));
        else if (op.kind === "comment" && op.targetLabel) terms.push(op.targetLabel);
      }
    }
    void findSources({ workspaceId, path, searchTerms: terms })
      .then((res) => setDetectedSources(res.matches))
      .catch(() => setDetectedSources([]))
      .finally(() => setFindingSources(false));
  };

  const syncPromptText = useMemo(() => {
    if (!fig) return "";
    return buildAgentSyncPrompt({
      figurePath: path,
      pageIndex: fig.pageIndex,
      pageCount: fig.pageCount,
      widthPt: fig.widthPt,
      heightPt: fig.heightPt,
      operations,
      pages: allPagesBundles,
      sources: detectedSources,
      extraNote,
    });
  }, [fig, path, operations, allPagesBundles, detectedSources, extraNote]);

  // Render target preview PNG(s) for ALL edited pages (burns numbered amber comment pins when present!)
  const renderMultiPageAgentPreviews = async (): Promise<{
    bundlesWithPreviews: PageEditsBundle[];
    primaryPreviewPath?: string;
    imagesBase64: string[];
  }> => {
    if (!fig) return { bundlesWithPreviews: allPagesBundles, imagesBase64: [] };
    if (!attachImage) return { bundlesWithPreviews: allPagesBundles, imagesBase64: [] };

    const isMulti = allPagesBundles.length > 1;
    const bundlesWithPreviews: PageEditsBundle[] = [];
    const imagesBase64: string[] = [];
    let primaryPreviewPath: string | undefined;

    for (let i = 0; i < allPagesBundles.length; i++) {
      const b = allPagesBundles[i];
      if (i >= 6) {
        bundlesWithPreviews.push(b);
        continue;
      }
      const hasComments = b.operations.some((op) => op.kind === "comment");
      let imgB64: string | undefined;
      if (b.pageIndex === fig.pageIndex && !hasComments && previewBase64) {
        imgB64 = previewBase64;
      } else {
        const res = await previewRpc({
          workspaceId,
          path,
          pageIndex: b.pageIndex,
          dpi: isMulti ? 135 : 160,
          operations: [...b.operations],
          showCommentPins: hasComments,
        });
        imgB64 = res.imageBase64;
      }

      if (imgB64) {
        imagesBase64.push(imgB64);
        const savedPrev = await savePreviewPng({
          workspaceId,
          path,
          imageBase64: imgB64,
          ...(isMulti ? { pageNumber: b.pageIndex + 1 } : {}),
        });
        if (!primaryPreviewPath) primaryPreviewPath = savedPrev.previewPath;
        bundlesWithPreviews.push({ ...b, previewImagePath: savedPrev.previewPath });
      } else {
        bundlesWithPreviews.push(b);
      }
    }

    return {
      bundlesWithPreviews,
      primaryPreviewPath: isMulti ? undefined : primaryPreviewPath,
      imagesBase64,
    };
  };

  // Attach edits to the currently open chat draft WITHOUT sending!
  const handleAttachToDraft = async (mode: "attachment" | "insert_text") => {
    if (!fig || attachingDraft) return;
    if (!targetComposer) {
      toast.error("No active chat composer found. Open an agent chat first or use Copy.");
      return;
    }
    setAttachingDraft(true);
    try {
      const { bundlesWithPreviews, primaryPreviewPath, imagesBase64 } = await renderMultiPageAgentPreviews();

      const fullPrompt = buildAgentSyncPrompt({
        figurePath: path,
        pageIndex: fig.pageIndex,
        pageCount: fig.pageCount,
        widthPt: fig.widthPt,
        heightPt: fig.heightPt,
        operations,
        pages: bundlesWithPreviews,
        sources: detectedSources,
        extraNote,
        previewImagePath: primaryPreviewPath,
      });

      if (mode === "attachment") {
        const fileName = basenameOf(path);
        const itemId = `figedit:${path}:${Date.now()}`;
        const pageSuffix = bundlesWithPreviews.length > 1 ? ` across ${bundlesWithPreviews.length} pages` : "";
        const pngSuffix = imagesBase64.length > 1 ? ` + ${imagesBase64.length} preview PNGs` : imagesBase64.length === 1 ? " + preview PNG" : "";
        targetComposer.addAttachment({
          sourceId: FIGURE_ATTACHMENT_SOURCE_ID,
          item: {
            id: itemId,
            identifier: `${fileName} (${totalEditCount} items)`,
            title: `Visual Edits: ${fileName}`,
            subtitle: `${totalEditCount} edit${totalEditCount === 1 ? "" : "s"}${pageSuffix}${pngSuffix}`,
            url: `https://paseo.local/vector-studio/${encodeURIComponent(path)}`,
            text: fullPrompt,
            resourceType: "figure_edits",
          },
        });
        toast.show("Attached PDF edits to your current message (not sent yet).", { variant: "success" });
      } else {
        const prefix = targetComposer.prompt.trim().length > 0 ? "\n\n" : "";
        targetComposer.insertText(prefix + fullPrompt);
        toast.show("Inserted PDF edits into your draft message (not sent yet).", { variant: "success" });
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
    if (!selectedAgent || !fig || sendingToAgent) return;
    setSendingToAgent(true);
    try {
      const { bundlesWithPreviews, primaryPreviewPath, imagesBase64 } = await renderMultiPageAgentPreviews();
      const fullPrompt = buildAgentSyncPrompt({
        figurePath: path,
        pageIndex: fig.pageIndex,
        pageCount: fig.pageCount,
        widthPt: fig.widthPt,
        heightPt: fig.heightPt,
        operations,
        pages: bundlesWithPreviews,
        sources: detectedSources,
        extraNote,
        previewImagePath: primaryPreviewPath,
      });
      const outcome = await sendEditsToAgent(
        paseo.agents as unknown as SyncAgentsApi,
        selectedAgent.id,
        fullPrompt,
        imagesBase64,
      );
      if (outcome.status === "sent") {
        toast.show(`Sent ${totalEditCount} PDF edit/comment item(s) to ${selectedAgent.title || selectedAgent.provider}.`, {
          variant: "success",
        });
        setSyncOpen(false);
      } else if (outcome.status === "busy") {
        toast.error(`Agent is currently ${outcome.label}. Use "Attach to Message" instead!`);
        void agentsQuery.refetch();
      } else {
        toast.error("Selected agent is no longer available.");
        void agentsQuery.refetch();
      }
    } catch (err) {
      toast.error(`Failed to send to agent: ${errorMessage(err)}`);
    } finally {
      setSendingToAgent(false);
    }
  };

  const handleCopyPrompt = async () => {
    try {
      await copyText(syncPromptText);
      toast.show("Copied structured edit prompt.", { variant: "success" });
    } catch {
      toast.error("Could not copy to clipboard.");
    }
  };

  // Selected element resolution
  const selectedText = useMemo(
    () => (selection?.kind === "text" ? fig?.texts.find((t) => t.id === selection.id) ?? null : null),
    [selection, fig],
  );
  const selectedTextOp = useMemo(
    () => (selectedText ? operations.find((op) => op.id === selectedText.id) ?? null : null),
    [selectedText, operations],
  );

  const allRegions = useMemo(() => {
    const list: RegionCandidate[] = [...(fig?.regions ?? []), ...customRegions];
    const seen = new Set(list.map((r) => r.id));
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
    return list;
  }, [fig, customRegions, operations]);

  const selectedRegion = useMemo(
    () => (selection?.kind === "region" ? allRegions.find((r) => r.id === selection.id) ?? null : null),
    [selection, allRegions],
  );
  const selectedRegionOp = useMemo(
    () => (selectedRegion ? operations.find((op) => op.id === selectedRegion.id) ?? null : null),
    [selectedRegion, operations],
  );

  const selectedAddedOp = useMemo(
    () =>
      selection?.kind === "added"
        ? operations.find((op): op is Extract<EditOperation, { kind: "add_text" }> => op.kind === "add_text" && op.id === selection.id) ??
          null
        : null,
    [selection, operations],
  );

  const selectedCommentOp = useMemo(
    () =>
      selection?.kind === "comment"
        ? operations.find((op): op is Extract<EditOperation, { kind: "comment" }> => op.kind === "comment" && op.id === selection.id) ??
          null
        : null,
    [selection, operations],
  );

  const selectedShapeOp = useMemo(
    () =>
      selection?.kind === "shape"
        ? operations.find((op): op is Extract<EditOperation, { kind: "add_shape" }> => op.kind === "add_shape" && op.id === selection.id) ??
          null
        : null,
    [selection, operations],
  );

  const selectedImageOp = useMemo(
    () =>
      selection?.kind === "image"
        ? operations.find((op): op is Extract<EditOperation, { kind: "add_image" }> => op.kind === "add_image" && op.id === selection.id) ??
          null
        : null,
    [selection, operations],
  );

  const handleAddShape = useCallback(
    (shapeType: DrawToolKind, x0Pt: number, y0Pt: number, x1Pt: number, y1Pt: number) => {
      const id = `shp_${Date.now().toString(36)}_${++addSeqRef.current}`;
      commitOps((prev) => [
        ...prev,
        {
          kind: "add_shape",
          id,
          shapeType,
          x0: x0Pt,
          y0: y0Pt,
          x1: x1Pt,
          y1: y1Pt,
          strokeColor: "#2563eb",
          fillColor: shapeType === "rect" ? null : null,
          strokeWidth: 1.8,
        },
      ]);
      setDrawTool(null);
      setSelections([{ kind: "shape", id }]);
      setInspectorTab("selected");
    },
    [commitOps],
  );

  const handleInsertWorkspaceImage = useCallback(
    (imagePath: string) => {
      if (!fig) return;
      const id = `img_${Date.now().toString(36)}_${++addSeqRef.current}`;
      const w = Math.round(Math.min(180, fig.widthPt * 0.34));
      const h = Math.round(Math.min(140, fig.heightPt * 0.34));
      const x = Math.round((fig.widthPt - w) * 0.5);
      const y = Math.round((fig.heightPt - h) * 0.5);
      commitOps((prev) => [
        ...prev,
        {
          kind: "add_image",
          id,
          imagePath,
          x,
          y,
          width: w,
          height: h,
        },
      ]);
      setInsertModalOpen(false);
      setSelections([{ kind: "image", id }]);
      setInspectorTab("selected");
      toast.show(`Inserted ${basenameOf(imagePath)} — drag to position or scale in Inspector.`, { variant: "success" });
    },
    [fig, commitOps, toast],
  );

  // Drop a numbered Agent Comment pin at (xPt, yPt), auto-detecting any element under the pin
  const handleAddCommentAt = useCallback(
    (xPt: number, yPt: number, explicitBbox?: BBox, explicitTargetLabel?: string) => {
      if (!fig) return;
      let bbox = explicitBbox;
      let targetLabel = explicitTargetLabel;
      if (!bbox) {
        const hitText = fig.texts.find(
          (t) => xPt >= t.bbox[0] - 2 && xPt <= t.bbox[2] + 2 && yPt >= t.bbox[1] - 2 && yPt <= t.bbox[3] + 2,
        );
        if (hitText) {
          bbox = hitText.bbox;
          targetLabel = `"${hitText.text.slice(0, 36)}"`;
        } else {
          const hitReg = [...allRegions]
            .reverse()
            .find((r) => xPt >= r.bbox[0] - 2 && xPt <= r.bbox[2] + 2 && yPt >= r.bbox[1] - 2 && yPt <= r.bbox[3] + 2);
          if (hitReg) {
            bbox = hitReg.bbox;
            targetLabel = hitReg.label;
          }
        }
      }
      const id = `cmt_${Date.now().toString(36)}_${++addSeqRef.current}`;
      commitOps((prev) => [
        ...prev,
        {
          kind: "comment",
          id,
          text: "",
          x: xPt,
          y: yPt,
          ...(bbox ? { bbox } : {}),
          ...(targetLabel ? { targetLabel } : {}),
        },
      ]);
      setCommentMode(false);
      setSelections([{ kind: "comment", id }]);
      setInlineEditTarget({ kind: "comment", id });
      setInspectorTab("selected");
    },
    [fig, allRegions, commitOps],
  );

  // Multi-selection & group operation helpers
  const groupCtx = useMemo<GroupContext>(
    () => ({
      texts: fig?.texts ?? [],
      regions: allRegions,
      operations,
      pageWidthPt: fig?.widthPt ?? 500,
      defaultAlignFor,
    }),
    [fig, allRegions, operations, defaultAlignFor],
  );

  const handleAddCommentOnSelection = useCallback(() => {
    if (!fig || selections.length === 0) {
      setCommentMode((v) => !v);
      return;
    }
    const boxes = selections.map((s) => currentBBoxOf(s, groupCtx)).filter((b): b is BBox => b !== null);
    if (boxes.length === 0) {
      setCommentMode((v) => !v);
      return;
    }
    const minX = Math.min(...boxes.map((b) => b[0]));
    const minY = Math.min(...boxes.map((b) => b[1]));
    const maxX = Math.max(...boxes.map((b) => b[2]));
    const maxY = Math.max(...boxes.map((b) => b[3]));
    const unionBox: BBox = [minX, minY, maxX, maxY];
    const label =
      selections.length === 1
        ? describeSelectionItem(selections[0], groupCtx)
        : `${selections.length} selected items`;
    const pinX = Math.min(fig.widthPt - 10, Math.max(10, maxX + 4));
    const pinY = Math.min(fig.heightPt - 10, Math.max(10, minY));
    handleAddCommentAt(Math.round(pinX * 10) / 10, Math.round(pinY * 10) / 10, unionBox, label);
  }, [fig, selections, groupCtx, handleAddCommentAt]);

  const handleToggleCommentMode = useCallback(() => {
    if (commentMode) {
      setCommentMode(false);
      return;
    }
    if (selections.length > 0 && selections[0].kind !== "comment") {
      handleAddCommentOnSelection();
    } else {
      setCommentMode(true);
    }
  }, [commentMode, selections, handleAddCommentOnSelection]);

  const handleSelectItem = useCallback(
    (item: SelectionItem, additive: boolean) => {
      setInlineEditTarget(null);
      setLastMarqueeBbox(null);
      setSelections((prev) => {
        const key = selectionKey(item);
        const exists = prev.some((s) => selectionKey(s) === key);
        if (additive) {
          return exists ? prev.filter((s) => selectionKey(s) !== key) : [...prev, item];
        }
        return [item];
      });
      setInspectorTab("selected");
    },
    [],
  );

  const handleStartInlineEdit = useCallback((target: { kind: "text" | "added" | "comment"; id: string }) => {
    setSelections([target]);
    setInlineEditTarget(target);
    setInspectorTab("selected");
  }, []);

  const handleInlineTextChange = useCallback(
    (target: { kind: "text" | "added" | "comment"; id: string }, text: string) => {
      if (target.kind === "text") {
        const textEl = fig?.texts.find((t) => t.id === target.id);
        if (textEl) upsertTextEdit(textEl, { newText: text });
      } else if (target.kind === "comment") {
        commitOps((prev) =>
          prev.map((op) => (op.kind === "comment" && op.id === target.id ? { ...op, text } : op)),
        );
      } else {
        commitOps((prev) =>
          prev.map((op) => (op.kind === "add_text" && op.id === target.id ? { ...op, text } : op)),
        );
      }
    },
    [fig, upsertTextEdit, commitOps],
  );

  const handleMoveItemOrGroup = useCallback(
    (item: SelectionItem, dxDeltaPt: number, dyDeltaPt: number) => {
      const key = selectionKey(item);
      const isInGroup = selections.length > 1 && selections.some((s) => selectionKey(s) === key);
      const targets = isInGroup ? selections : [item];
      if (!isInGroup) {
        setSelections([item]);
        setInspectorTab("selected");
      }
      commitOps((prev) =>
        applyItemDeltas(
          prev,
          targets.map((t) => ({ item: t, dx: dxDeltaPt, dy: dyDeltaPt })),
          groupCtx,
        ),
      );
    },
    [selections, commitOps, groupCtx],
  );

  const handleMarqueeSelect = useCallback(
    (bbox: BBox) => {
      if (!fig) return;
      const hits: SelectionItem[] = [];
      const [x0, y0, x1, y1] = bbox;
      const intersects = (b: BBox) => b[0] < x1 && b[2] > x0 && b[1] < y1 && b[3] > y0;

      for (const t of fig.texts) {
        const item: SelectionItem = { kind: "text", id: t.id };
        const cur = currentBBoxOf(item, groupCtx);
        if (cur && intersects(cur)) hits.push(item);
      }
      for (const op of operations) {
        if (op.kind === "add_text") {
          const item: SelectionItem = { kind: "added", id: op.id };
          const cur = currentBBoxOf(item, groupCtx);
          if (cur && intersects(cur)) hits.push(item);
        } else if (op.kind === "add_shape") {
          const item: SelectionItem = { kind: "shape", id: op.id };
          const cur = currentBBoxOf(item, groupCtx);
          if (cur && intersects(cur)) hits.push(item);
        } else if (op.kind === "add_image") {
          const item: SelectionItem = { kind: "image", id: op.id };
          const cur = currentBBoxOf(item, groupCtx);
          if (cur && intersects(cur)) hits.push(item);
        }
      }
      for (const r of allRegions) {
        if (r.elementType === "curve" || r.elementType === "axis") continue;
        const item: SelectionItem = { kind: "region", id: r.id };
        const cur = currentBBoxOf(item, groupCtx);
        if (cur && intersects(cur)) hits.push(item);
      }

      if (hits.length >= 2) {
        setSelections(hits);
        setLastMarqueeBbox(bbox);
        setInspectorTab("selected");
        toast.show(`Selected ${hits.length} elements — drag together or align in Inspector.`, { variant: "info" });
      } else if (hits.length === 1) {
        setSelections(hits);
        setLastMarqueeBbox(bbox);
        setInspectorTab("selected");
      } else {
        handleCreateCustomRegion(bbox);
      }
    },
    [fig, groupCtx, operations, allRegions, toast, handleCreateCustomRegion],
  );

  const handleGroupNudge = useCallback(
    (dx: number, dy: number) => {
      if (selections.length === 0) return;
      commitOps((prev) =>
        applyItemDeltas(
          prev,
          selections.map((item) => ({ item, dx, dy })),
          groupCtx,
        ),
      );
    },
    [selections, commitOps, groupCtx],
  );

  const handleGroupAlign = useCallback(
    (mode: GroupAlignMode) => {
      const deltas = computeAlignDeltas(selections, mode, groupCtx);
      if (deltas.length === 0) return;
      commitOps((prev) => applyItemDeltas(prev, deltas, groupCtx));
    },
    [selections, commitOps, groupCtx],
  );

  const handleGroupDistribute = useCallback(
    (axis: GroupDistributeAxis) => {
      const deltas = computeDistributeDeltas(selections, axis, groupCtx);
      if (deltas.length === 0) return;
      commitOps((prev) => applyItemDeltas(prev, deltas, groupCtx));
    },
    [selections, commitOps, groupCtx],
  );

  const handleGroupDelete = useCallback(() => {
    if (selections.length === 0) return;
    commitOps((prev) => applyGroupDelete(prev, selections, groupCtx));
    setSelections([]);
    setLastMarqueeBbox(null);
  }, [selections, commitOps, groupCtx]);

  // Mac keyboard shortcuts: Cmd+Z (Undo), Shift+Cmd+Z / Cmd+Y (Redo), Cmd+S (Save), Shift+Cmd+S (Save As),
  // Cmd+=/- /0 (Zoom), Arrow keys (2 pt, Shift+Arrow = 10 pt), Delete/Backspace, Escape
  const anyModalOpen = syncOpen || saveAsOpen || insertModalOpen || helpOpen;
  const kbRef = useRef({
    selections,
    inlineEditTarget,
    anyModalOpen,
    commentMode,
    drawTool,
    compareMode,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    handleUndo,
    handleRedo,
    handleSave,
    openSaveAsModal,
    handleToggleCommentMode,
    handleGroupNudge,
    handleGroupDelete,
  });
  kbRef.current = {
    selections,
    inlineEditTarget,
    anyModalOpen,
    commentMode,
    drawTool,
    compareMode,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    handleUndo,
    handleRedo,
    handleSave,
    openSaveAsModal,
    handleToggleCommentMode,
    handleGroupNudge,
    handleGroupDelete,
  };

  useEffect(() => {
    return attachKeyboardShortcuts({
      hasSelection: () => kbRef.current.selections.length > 0,
      isInlineEditing: () => kbRef.current.inlineEditTarget !== null || kbRef.current.anyModalOpen,
      isCommentMode: () => kbRef.current.commentMode || Boolean(kbRef.current.drawTool) || kbRef.current.compareMode,
      canUndo: () => kbRef.current.canUndo,
      canRedo: () => kbRef.current.canRedo,
      onUndo: () => kbRef.current.handleUndo(),
      onRedo: () => kbRef.current.handleRedo(),
      onSave: () => void kbRef.current.handleSave(),
      onSaveAs: () => kbRef.current.openSaveAsModal(),
      onZoomIn: () => setZoom((z) => Math.min(3.5, Math.round((z + 0.25) * 100) / 100)),
      onZoomOut: () => setZoom((z) => Math.max(0.4, Math.round((z - 0.25) * 100) / 100)),
      onZoomReset: () => setZoom(1.0),
      onToggleComment: () => {
        setDrawTool(null);
        setCompareMode(false);
        kbRef.current.handleToggleCommentMode();
      },
      onNudge: (dx, dy) => kbRef.current.handleGroupNudge(dx, dy),
      onDelete: () => kbRef.current.handleGroupDelete(),
      onEscape: () => {
        setCommentMode(false);
        setDrawTool(null);
        setCompareMode(false);
        setInlineEditTarget(null);
        setSelections([]);
        setLastMarqueeBbox(null);
      },
    });
  }, []);

  const filteredTexts = useMemo(() => {
    const all = fig?.texts ?? [];
    const q = elementSearch.trim().toLowerCase();
    if (!q) return all.slice(0, 50);
    return all.filter((t) => t.text.toLowerCase().includes(q)).slice(0, 50);
  }, [fig, elementSearch]);

  const filteredShapes = useMemo(() => {
    const q = elementSearch.trim().toLowerCase();
    if (!q) return allRegions.slice(0, 40);
    return allRegions
      .filter(
        (r) =>
          r.label.toLowerCase().includes(q) ||
          r.elementType.toLowerCase().includes(q) ||
          r.containedTexts.some((t) => t.toLowerCase().includes(q)),
      )
      .slice(0, 40);
  }, [allRegions, elementSearch]);

  // Extract ALL distinct colors already used in the current PDF
  const documentColors = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (c?: string | null) => {
      if (!c) return;
      const norm = c.trim().toLowerCase();
      if (!/^#[0-9a-f]{6}$/.test(norm) || seen.has(norm)) return;
      seen.add(norm);
      out.push(norm);
    };
    for (const r of fig?.regions ?? []) {
      add(r.fillColor);
      add(r.strokeColor);
    }
    for (const t of fig?.texts ?? []) {
      add(t.color);
    }
    return out;
  }, [fig]);

  const isWide = !layout.compact && winWidth >= 900;
  const isCompact = layout.compact || winWidth < 600;
  const isTouch = platformInfo.isTouchDevice || isCompact;
  const pagesReserve = pagesOpen ? 148 : 0;
  const sidebarReserve = (isWide && sidebarOpen ? sidebarWidth + 90 : 60) + pagesReserve;
  const baseCanvasWidth = isWide
    ? Math.min(960, Math.max(320, winWidth - sidebarReserve))
    : Math.max(220, winWidth - 28 - pagesReserve);
  const displayWidth = Math.round(baseCanvasWidth * zoom);
  const displayHeight = fig ? Math.round(displayWidth * (fig.heightPt / Math.max(1, fig.widthPt))) : 400;

  const handleZoomFactor = useCallback((factor: number) => {
    setZoom((prev) => {
      const next = Math.max(0.4, Math.min(3.5, prev * factor));
      return Math.round(next * 100) / 100;
    });
  }, []);

  const pill = (active: boolean, tone?: "accent" | "danger" | "success") => ({
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
    borderColor:
      tone === "danger"
        ? "#dc2626"
        : tone === "success"
          ? "#059669"
          : active
            ? theme.colors.accent
            : theme.colors.border,
    backgroundColor:
      tone === "danger"
        ? "rgba(220, 38, 38, 0.12)"
        : tone === "success"
          ? "rgba(5, 150, 105, 0.12)"
          : active
            ? theme.colors.accent
            : theme.colors.surface1,
  });

  const pillText = (active: boolean, tone?: "accent" | "danger" | "success") => ({
    fontSize: 12,
    fontWeight: "600" as const,
    color:
      tone === "danger"
        ? "#dc2626"
        : tone === "success"
          ? "#059669"
          : active
            ? theme.colors.accentForeground
            : theme.colors.foreground,
  });

  if (inspectQuery.isPending) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.surface0, gap: 10 }}>
        <ActivityIndicator color={theme.colors.accent} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>Inspecting vector elements in {basenameOf(path)}…</Text>
      </View>
    );
  }

  if (inspectQuery.isError || !fig) {
    return (
      <View style={{ flex: 1, padding: 20, backgroundColor: theme.colors.surface0, gap: 12 }}>
        <Text style={{ color: "#dc2626", fontSize: 14, fontWeight: "600" }}>Could not open figure</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{errorMessage(inspectQuery.error)}</Text>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Pressable style={pill(true)} onPress={() => void inspectQuery.refetch()}>
            <Text style={pillText(true)}>Retry</Text>
          </Pressable>
          {onBack && (
            <Pressable style={pill(false)} onPress={onBack}>
              <Text style={pillText(false)}>Back</Text>
            </Pressable>
          )}
        </View>
      </View>
    );
  }

  const activeImageUri = previewUri ?? fig.imageDataUri;
  const renderedOperations = previewState ? previewState.renderedOps : [];
  const activeTextAlign: TextAlign =
    selectedTextOp?.kind === "edit_text"
      ? (selectedTextOp.align ?? (selectedText ? defaultAlignFor(selectedText) : "left"))
      : (selectedText ? defaultAlignFor(selectedText) : "left");

  return (
    <View style={{ flex: 1, flexDirection: isWide ? "row" : "column", backgroundColor: theme.colors.surface0 }}>
      {/* Left / Main Column: Canvas Toolbar (PanelRight moves with the sidebar edge!) + Scrollable Canvas */}
      <View style={{ flex: 1, minWidth: 0 }}>
        {/* Canvas Toolbar: main tools wrap cleanly inside the flex-1 left track; PanelRight stays pinned to the sidebar edge! */}
        <View
          ref={markWebToolbar}
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: isCompact ? 6 : 8,
            paddingHorizontal: isCompact ? 8 : 12,
            paddingVertical: isCompact ? 6 : 8,
            borderBottomWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
            zIndex: 100,
          }}
        >
          {/* Left / Main wrapping toolbar items */}
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: isCompact ? 5 : 8 }}>
            {/* Navigation & File title */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: isCompact ? 5 : 8, flexShrink: 1 }}>
              {onBack && (
                <Pressable style={pill(false)} onPress={onBack}>
                  <Text style={pillText(false)}>{isCompact ? "←" : "← Files"}</Text>
                </Pressable>
              )}
              <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: isCompact ? 12 : 13, fontWeight: "700", maxWidth: isCompact ? 120 : 190 }}>
                {basenameOf(path)}
              </Text>
              {fig.pageCount > 1 && (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <Pressable style={pill(false)} disabled={pageIndex <= 0} onPress={() => setPageIndex((p) => Math.max(0, p - 1))}>
                    <Text style={pillText(false)}>‹</Text>
                  </Pressable>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                    {pageIndex + 1}/{fig.pageCount}
                  </Text>
                  <Pressable
                    style={pill(false)}
                    disabled={pageIndex >= fig.pageCount - 1}
                    onPress={() => setPageIndex((p) => Math.min(fig.pageCount - 1, p + 1))}
                  >
                    <Text style={pillText(false)}>›</Text>
                  </Pressable>
                </View>
              )}
            </View>

            {/* Zoom */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
              <ToolbarIconBtn
                tooltip={formatShortcutLabel("Zoom out", "⌘−", "Ctrl+−")}
                style={pill(false)}
                theme={theme}
                onPress={() => setZoom((z) => Math.max(0.4, Math.round((z - 0.25) * 100) / 100))}
              >
                <Text style={pillText(false)}>−</Text>
              </ToolbarIconBtn>
              <ToolbarIconBtn
                tooltip={formatShortcutLabel("Reset zoom", "⌘0", "Ctrl+0")}
                style={pill(false)}
                theme={theme}
                onPress={() => setZoom(1.0)}
              >
                <Text style={pillText(false)}>{Math.round(zoom * 100)}%</Text>
              </ToolbarIconBtn>
              <ToolbarIconBtn
                tooltip={formatShortcutLabel("Zoom in", "⌘+", "Ctrl++")}
                style={pill(false)}
                theme={theme}
                onPress={() => setZoom((z) => Math.min(3.5, Math.round((z + 0.25) * 100) / 100))}
              >
                <Text style={pillText(false)}>+</Text>
              </ToolbarIconBtn>
            </View>

            {/* Pages Strip, Comment Pin, Insert, Compare, Undo/Redo, Reload, Save & Save As, Sync to Agent, Help */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: isCompact ? 4 : 6 }}>
              <ToolbarIconBtn
                tooltip={pagesOpen ? "Hide Pages" : `Pages (${fig.pageCount})`}
                style={[pill(pagesOpen), { paddingHorizontal: 7 }]}
                theme={theme}
                onPress={() => setPagesOpen((v) => !v)}
              >
                <Icon name="Layers" size={14} color={pagesOpen ? theme.colors.accentForeground : theme.colors.foreground} />
              </ToolbarIconBtn>
              <ToolbarIconBtn
                tooltip={
                  commentMode
                    ? "Cancel comment placement (Esc)"
                    : selections.length > 0 && selections[0].kind !== "comment"
                      ? formatShortcutLabel("Comment on selection for Agent", "C", "C")
                      : formatShortcutLabel("Add Agent Comment pin or area box", "C", "C")
                }
                style={[
                  pill(false),
                  {
                    paddingHorizontal: 7,
                    borderColor: commentMode ? "#f59e0b" : theme.colors.border,
                    backgroundColor: commentMode ? "rgba(245, 158, 11, 0.18)" : theme.colors.surface1,
                  },
                ]}
                theme={theme}
                onPress={() => {
                  setDrawTool(null);
                  setCompareMode(false);
                  handleToggleCommentMode();
                }}
              >
                <Icon name="MessageSquarePlus" size={15} color={commentMode ? "#d97706" : theme.colors.foreground} />
              </ToolbarIconBtn>
              <ToolbarIconBtn
                tooltip={drawTool ? `Drawing ${drawTool} (Esc to cancel)` : "Insert Arrow, Box, Line, or Image"}
                style={[
                  pill(Boolean(drawTool)),
                  { paddingHorizontal: 7 },
                ]}
                theme={theme}
                onPress={() => {
                  if (drawTool) {
                    setDrawTool(null);
                  } else {
                    setCommentMode(false);
                    setCompareMode(false);
                    setInsertModalOpen(true);
                  }
                }}
              >
                <Icon name="PlusSquare" size={15} color={drawTool ? theme.colors.accentForeground : theme.colors.foreground} />
              </ToolbarIconBtn>
              <ToolbarIconBtn
                tooltip={compareMode ? "Exit Before / After compare (Esc)" : "Compare Original vs. Edited"}
                disabled={!hasVisualEdits}
                style={[pill(compareMode), { paddingHorizontal: 7, opacity: hasVisualEdits ? 1 : 0.35 }]}
                theme={theme}
                onPress={() => {
                  setCommentMode(false);
                  setDrawTool(null);
                  setCompareMode((v) => !v);
                }}
              >
                <Icon name="Columns2" size={15} color={compareMode ? theme.colors.accentForeground : theme.colors.foreground} />
              </ToolbarIconBtn>
              <ToolbarIconBtn
                tooltip={formatShortcutLabel("Undo", "⌘Z", "Ctrl+Z")}
                disabled={!undoStack.length}
                style={[pill(false), { paddingHorizontal: 7, opacity: undoStack.length ? 1 : 0.35 }]}
                theme={theme}
                onPress={handleUndo}
              >
                <Icon name="Undo2" size={15} color={theme.colors.foreground} />
              </ToolbarIconBtn>
              <ToolbarIconBtn
                tooltip={formatShortcutLabel("Redo", "⇧⌘Z", "Ctrl+Shift+Z")}
                disabled={!redoStack.length}
                style={[pill(false), { paddingHorizontal: 7, opacity: redoStack.length ? 1 : 0.35 }]}
                theme={theme}
                onPress={handleRedo}
              >
                <Icon name="Redo2" size={15} color={theme.colors.foreground} />
              </ToolbarIconBtn>
              <ToolbarIconBtn
                tooltip="Reload file from disk"
                style={[pill(false), { paddingHorizontal: 7 }]}
                theme={theme}
                onPress={() => void inspectQuery.refetch()}
              >
                <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
              </ToolbarIconBtn>
              <ToolbarIconBtn
                tooltip={formatShortcutLabel(isNonPdfSource ? "Export edited PDF" : "Save PDF", "⌘S", "Ctrl+S")}
                disabled={saving}
                style={[pill(false, dirty ? "success" : undefined), { paddingHorizontal: 7, opacity: saving ? 0.5 : 1 }]}
                theme={theme}
                onPress={() => void handleSave()}
              >
                <Icon name="Save" size={15} color={dirty ? "#059669" : theme.colors.foreground} />
              </ToolbarIconBtn>
              <ToolbarIconBtn
                tooltip={formatShortcutLabel("Save As", "⇧⌘S", "Ctrl+Shift+S")}
                disabled={saving}
                style={[pill(false), { paddingHorizontal: 7, opacity: saving ? 0.5 : 1 }]}
                theme={theme}
                onPress={openSaveAsModal}
              >
                <Icon name="FileOutput" size={14} color={theme.colors.foreground} />
              </ToolbarIconBtn>
              <Pressable
                style={[pill(true), { opacity: totalEditCount > 0 ? 1 : 0.45 }]}
                disabled={totalEditCount === 0}
                onPress={openSyncModal}
              >
                <Text style={pillText(true)}>{isCompact ? `Sync (${totalEditCount})` : `Sync to Agent (${totalEditCount})`}</Text>
              </Pressable>
              <ToolbarIconBtn
                tooltip="Help & Shortcuts"
                style={[pill(helpOpen), { paddingHorizontal: 8 }]}
                theme={theme}
                onPress={() => setHelpOpen(true)}
              >
                <Text style={pillText(helpOpen)}>?</Text>
              </ToolbarIconBtn>
            </View>
          </View>

          {/* Right-pinned Inspector toggle: never wraps, always glued to the sidebar edge */}
          <View style={{ flexShrink: 0, flexDirection: "row", alignItems: "center" }}>
            <ToolbarIconBtn
              tooltip={sidebarOpen ? "Hide Inspector" : "Show Inspector"}
              style={[pill(false), { paddingHorizontal: 7, justifyContent: "center", alignItems: "center" }]}
              theme={theme}
              onPress={() => setSidebarOpen((v) => !v)}
            >
              <Icon
                name="PanelRight"
                size={15}
                color={sidebarOpen ? theme.colors.foreground : theme.colors.foregroundMuted}
              />
            </ToolbarIconBtn>
          </View>
        </View>

        {/* Body Row: optional collapsible Page Thumbnail Strip + Canvas Viewport */}
        <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
          {pagesOpen && (
            <PageStrip
              theme={theme}
              thumbnails={thumbnailsQuery.data?.thumbnails ?? []}
              loading={thumbnailsQuery.isPending}
              busy={pageOpBusy}
              pageCount={fig.pageCount}
              activePageIndex={fig.pageIndex}
              editCountByPage={Object.fromEntries(allPagesBundles.map((b) => [b.pageIndex, b.operations.length]))}
              isReadOnlyPages={isNonPdfSource}
              onSelectPage={(idx) => {
                setCompareMode(false);
                setPageIndex(idx);
              }}
              onPageOp={(idx, action) => void handlePageOp(idx, action)}
            />
          )}

          {/* Canvas Area: single native 2D scrollable viewport on web */}
          <View ref={setCanvasViewportNode} style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
            {Platform.OS === "web" ? (
              <View
                style={{
                  padding: isCompact ? 10 : 16,
                  minWidth: displayWidth + (isCompact ? 20 : 32),
                  minHeight: displayHeight + (isCompact ? 20 : 32),
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <FigureCanvas
                  theme={theme}
                  imageUri={activeImageUri}
                  originalImageUri={fig.imageDataUri}
                  widthPt={fig.widthPt}
                  heightPt={fig.heightPt}
                  displayWidth={displayWidth}
                  displayHeight={displayHeight}
                  showOutlines={false}
                  isTouch={isTouch}
                  commentMode={commentMode}
                  drawTool={drawTool}
                  compareMode={compareMode}
                  texts={fig.texts}
                  regions={allRegions}
                  operations={operations}
                  renderedOperations={renderedOperations}
                  selections={selections}
                  inlineEditTarget={inlineEditTarget}
                  viewportNode={canvasViewportNode}
                  previewPending={previewPending}
                  onDragActiveChange={setCanvasDragging}
                  onZoomFactor={handleZoomFactor}
                  onSelectItem={handleSelectItem}
                  onStartInlineEdit={handleStartInlineEdit}
                  onInlineTextChange={handleInlineTextChange}
                  onFinishInlineEdit={() => setInlineEditTarget(null)}
                  onClearSelection={() => {
                    setInlineEditTarget(null);
                    setSelections([]);
                    setLastMarqueeBbox(null);
                  }}
                  onMoveItemOrGroup={handleMoveItemOrGroup}
                  onMarqueeSelect={handleMarqueeSelect}
                  onAddTextAt={handleAddTextAt}
                  onAddCommentAt={handleAddCommentAt}
                  onAddShape={handleAddShape}
                />
              </View>
            ) : (
              <ScrollView style={{ flex: 1 }} scrollEnabled={!canvasDragging} contentContainerStyle={{ padding: 12, alignItems: "center" }}>
                <ScrollView horizontal scrollEnabled={!canvasDragging} contentContainerStyle={{ alignItems: "center" }}>
                  <FigureCanvas
                    theme={theme}
                    imageUri={activeImageUri}
                    originalImageUri={fig.imageDataUri}
                    widthPt={fig.widthPt}
                    heightPt={fig.heightPt}
                    displayWidth={displayWidth}
                    displayHeight={displayHeight}
                    showOutlines={false}
                    isTouch={isTouch}
                    commentMode={commentMode}
                    drawTool={drawTool}
                    compareMode={compareMode}
                    texts={fig.texts}
                    regions={allRegions}
                    operations={operations}
                    renderedOperations={renderedOperations}
                    selections={selections}
                    inlineEditTarget={inlineEditTarget}
                    previewPending={previewPending}
                    onDragActiveChange={setCanvasDragging}
                    onZoomFactor={handleZoomFactor}
                    onSelectItem={handleSelectItem}
                    onStartInlineEdit={handleStartInlineEdit}
                    onInlineTextChange={handleInlineTextChange}
                    onFinishInlineEdit={() => setInlineEditTarget(null)}
                    onClearSelection={() => {
                      setInlineEditTarget(null);
                      setSelections([]);
                      setLastMarqueeBbox(null);
                    }}
                    onMoveItemOrGroup={handleMoveItemOrGroup}
                    onMarqueeSelect={handleMarqueeSelect}
                    onAddTextAt={handleAddTextAt}
                    onAddCommentAt={handleAddCommentAt}
                    onAddShape={handleAddShape}
                  />
                </ScrollView>
              </ScrollView>
            )}
          </View>
        </View>

        {/* Compact Mobile Quick-Action Bar when Inspector drawer is collapsed and an element is selected */}
        {!isWide && !sidebarOpen && selections.length > 0 && (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderTopWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
            }}
          >
            <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600", flex: 1 }}>
              {selections.length > 1
                ? `${selections.length} items selected`
                : selectedText
                  ? `"${selectedText.text}"`
                  : selectedRegion
                    ? selectedRegion.label
                    : selectedAddedOp
                      ? `"${selectedAddedOp.text}"`
                      : selectedCommentOp
                        ? `Comment: "${selectedCommentOp.text || "New comment"}"`
                        : selectedShapeOp
                          ? `Inserted ${selectedShapeOp.shapeType}`
                          : selectedImageOp
                            ? `Image: ${basenameOf(selectedImageOp.imagePath)}`
                            : "Selected"}
            </Text>
            <View style={{ flexDirection: "row", gap: 6 }}>
              <Pressable
                style={pill(true)}
                onPress={() => {
                  setInspectorTab("selected");
                  setSidebarOpen(true);
                }}
              >
                <Text style={pillText(true)}>Edit</Text>
              </Pressable>
              <Pressable style={pill(false, "danger")} onPress={handleGroupDelete}>
                <Text style={pillText(false, "danger")}>Delete</Text>
              </Pressable>
              <Pressable
                style={pill(false)}
                onPress={() => {
                  setInlineEditTarget(null);
                  setSelections([]);
                  setLastMarqueeBbox(null);
                }}
              >
                <Text style={pillText(false)}>✕</Text>
              </Pressable>
            </View>
          </View>
        )}
      </View>

      {/* Draggable Sidebar Resize Handle (desktop / wide layout) */}
        {sidebarOpen && isWide && (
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

        {/* Collapsible & Resizable Right / Bottom Inspector Panel */}
        {sidebarOpen && (
        <View
          style={{
            width: isWide ? sidebarWidth : "100%",
            height: isWide ? undefined : Math.min(320, Math.max(210, Math.round(winHeight * 0.44))),
            borderLeftWidth: 0,
            borderTopWidth: isWide ? 0 : 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          {/* Inspector tabs */}
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              borderBottomWidth: 1,
              borderColor: theme.colors.border,
              paddingHorizontal: 6,
              paddingVertical: 6,
              gap: 4,
            }}
          >
            <Pressable style={[pill(inspectorTab === "selected"), { paddingHorizontal: 6, paddingVertical: 4 }]} onPress={() => setInspectorTab("selected")}>
              <Text style={[pillText(inspectorTab === "selected"), { fontSize: 11 }]}>Inspector</Text>
            </Pressable>
            <Pressable style={[pill(inspectorTab === "edits"), { paddingHorizontal: 6, paddingVertical: 4 }]} onPress={() => setInspectorTab("edits")}>
              <Text style={[pillText(inspectorTab === "edits"), { fontSize: 11 }]}>Edits ({operations.length})</Text>
            </Pressable>
            <Pressable style={[pill(inspectorTab === "elements"), { paddingHorizontal: 6, paddingVertical: 4 }]} onPress={() => setInspectorTab("elements")}>
              <Text style={[pillText(inspectorTab === "elements"), { fontSize: 11 }]}>Elements</Text>
            </Pressable>
          </View>

          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 12, gap: 12 }}>
            {/* TAB 1: Selected Element / Multi-Selection Group Inspector */}
            {inspectorTab === "selected" && (
              <>
                {selections.length >= 2 ? (
                  <View style={{ gap: 12 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                      <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>
                        Group ({selections.length} selected)
                      </Text>
                      <View style={{ flexDirection: "row", gap: 5 }}>
                        <Pressable style={pill(false)} onPress={() => { setSelections([]); setLastMarqueeBbox(null); }}>
                          <Text style={pillText(false)}>Clear</Text>
                        </Pressable>
                        <Pressable style={pill(false, "danger")} onPress={handleGroupDelete}>
                          <Text style={pillText(false, "danger")}>Delete All</Text>
                        </Pressable>
                      </View>
                    </View>

                    {/* Group Move */}
                    <View style={{ gap: 6 }}>
                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Move all together (or drag on canvas)</Text>
                        <Pressable style={pill(false)} onPress={() => setNudgeStep((s) => (s === 2 ? 4 : s === 4 ? 10 : 2))}>
                          <Text style={pillText(false)}>{nudgeStep} pt</Text>
                        </Pressable>
                      </View>
                      <View style={{ flexDirection: "row", gap: 6 }}>
                        <Pressable style={pill(false)} onPress={() => handleGroupNudge(-nudgeStep, 0)}>
                          <Text style={pillText(false)}>←</Text>
                        </Pressable>
                        <Pressable style={pill(false)} onPress={() => handleGroupNudge(0, -nudgeStep)}>
                          <Text style={pillText(false)}>↑</Text>
                        </Pressable>
                        <Pressable style={pill(false)} onPress={() => handleGroupNudge(0, nudgeStep)}>
                          <Text style={pillText(false)}>↓</Text>
                        </Pressable>
                        <Pressable style={pill(false)} onPress={() => handleGroupNudge(nudgeStep, 0)}>
                          <Text style={pillText(false)}>→</Text>
                        </Pressable>
                      </View>
                    </View>

                    {/* Horizontal Alignment */}
                    <View style={{ gap: 5 }}>
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Align horizontally</Text>
                      <View style={{ flexDirection: "row", gap: 5, flexWrap: "wrap" }}>
                        <Pressable style={pill(false)} onPress={() => handleGroupAlign("left")}>
                          <Text style={pillText(false)}>Align Left</Text>
                        </Pressable>
                        <Pressable style={pill(false)} onPress={() => handleGroupAlign("center_h")}>
                          <Text style={pillText(false)}>Center H</Text>
                        </Pressable>
                        <Pressable style={pill(false)} onPress={() => handleGroupAlign("right")}>
                          <Text style={pillText(false)}>Align Right</Text>
                        </Pressable>
                      </View>
                    </View>

                    {/* Vertical Alignment */}
                    <View style={{ gap: 5 }}>
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Align vertically</Text>
                      <View style={{ flexDirection: "row", gap: 5, flexWrap: "wrap" }}>
                        <Pressable style={pill(false)} onPress={() => handleGroupAlign("top")}>
                          <Text style={pillText(false)}>Align Top</Text>
                        </Pressable>
                        <Pressable style={pill(false)} onPress={() => handleGroupAlign("middle_v")}>
                          <Text style={pillText(false)}>Middle V</Text>
                        </Pressable>
                        <Pressable style={pill(false)} onPress={() => handleGroupAlign("bottom")}>
                          <Text style={pillText(false)}>Align Bottom</Text>
                        </Pressable>
                      </View>
                    </View>

                    {/* Distribute & Custom Vector Region */}
                    {(selections.length >= 3 || lastMarqueeBbox) && (
                      <View style={{ gap: 5 }}>
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Spacing</Text>
                        <View style={{ flexDirection: "row", gap: 5, flexWrap: "wrap" }}>
                          {selections.length >= 3 && (
                            <>
                              <Pressable style={pill(false)} onPress={() => handleGroupDistribute("horizontal")}>
                                <Text style={pillText(false)}>Distribute H</Text>
                              </Pressable>
                              <Pressable style={pill(false)} onPress={() => handleGroupDistribute("vertical")}>
                                <Text style={pillText(false)}>Distribute V</Text>
                              </Pressable>
                            </>
                          )}
                          {lastMarqueeBbox && (
                            <Pressable style={pill(false)} onPress={() => handleCreateCustomRegion(lastMarqueeBbox)}>
                              <Text style={pillText(false)}>Treat Box as Vector Region</Text>
                            </Pressable>
                          )}
                        </View>
                      </View>
                    )}

                    {/* Selected items list */}
                    <View style={{ gap: 4 }}>
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Selected items</Text>
                      {selections.map((item) => {
                        const k = selectionKey(item);
                        return (
                          <View
                            key={k}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              paddingHorizontal: 8,
                              paddingVertical: 5,
                              borderRadius: 5,
                              borderWidth: 1,
                              borderColor: theme.colors.border,
                              backgroundColor: theme.colors.surface0,
                            }}
                          >
                            <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 11, flex: 1 }}>
                              {describeSelectionItem(item, groupCtx)}
                            </Text>
                            <Pressable
                              onPress={() => setSelections((prev) => prev.filter((s) => selectionKey(s) !== k))}
                              style={{ paddingHorizontal: 5 }}
                            >
                              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "700" }}>×</Text>
                            </Pressable>
                          </View>
                        );
                      })}
                    </View>
                  </View>
                ) : selectedText ? (
                  <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>
                        {selectedText.role === "heading"
                          ? "Heading"
                          : selectedText.role === "panel_label"
                            ? "Panel Label"
                            : "Text Label"}
                      </Text>
                      <Pressable
                        style={pill(false, selectedTextOp?.kind === "delete_text" ? "success" : "danger")}
                        onPress={() => toggleDeleteText(selectedText)}
                      >
                        <Text style={pillText(false, selectedTextOp?.kind === "delete_text" ? "success" : "danger")}>
                          {selectedTextOp?.kind === "delete_text" ? "Restore" : "Delete"}
                        </Text>
                      </Pressable>
                    </View>

                    {selectedTextOp?.kind === "delete_text" ? (
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                        Marked for deletion: "{selectedText.text}". Click Restore to bring it back.
                      </Text>
                    ) : (
                      <>
                        <View style={{ gap: 4 }}>
                          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                            Label text (Shift+Enter for new line)
                          </Text>
                          <TextInput
                            multiline
                            value={selectedTextOp?.kind === "edit_text" ? selectedTextOp.newText : selectedText.text}
                            onChangeText={(txt) => upsertTextEdit(selectedText, { newText: txt })}
                            style={{
                              color: theme.colors.foreground,
                              backgroundColor: theme.colors.surface0,
                              borderWidth: 1,
                              borderColor: theme.colors.border,
                              borderRadius: 6,
                              paddingHorizontal: 8,
                              paddingVertical: 6,
                              minHeight: 34,
                              fontSize: 13,
                            }}
                          />
                        </View>

                        {/* Alignment inside text box */}
                        <View style={{ gap: 5 }}>
                          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Text alignment</Text>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                            {(["left", "center", "right"] as const).map((al) => (
                              <Pressable key={al} style={pill(activeTextAlign === al)} onPress={() => upsertTextEdit(selectedText, { align: al })}>
                                <Text style={pillText(activeTextAlign === al)}>
                                  {al === "left" ? "Left" : al === "center" ? "Center" : "Right"}
                                </Text>
                              </Pressable>
                            ))}
                          </View>
                        </View>

                        {/* Font size & style */}
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Size:</Text>
                          <Pressable
                            style={pill(false)}
                            onPress={() => {
                              const cur = selectedTextOp?.kind === "edit_text" ? selectedTextOp.fontSize : selectedText.fontSize;
                              upsertTextEdit(selectedText, { fontSize: Math.max(3, Math.round((cur - 0.5) * 10) / 10) });
                            }}
                          >
                            <Text style={pillText(false)}>−</Text>
                          </Pressable>
                          <NumericBox
                            value={selectedTextOp?.kind === "edit_text" ? selectedTextOp.fontSize : selectedText.fontSize}
                            min={3}
                            max={72}
                            decimals={1}
                            unit="pt"
                            theme={theme}
                            onCommit={(nextSize) => upsertTextEdit(selectedText, { fontSize: nextSize })}
                          />
                          <Pressable
                            style={pill(false)}
                            onPress={() => {
                              const cur = selectedTextOp?.kind === "edit_text" ? selectedTextOp.fontSize : selectedText.fontSize;
                              upsertTextEdit(selectedText, { fontSize: Math.min(48, Math.round((cur + 0.5) * 10) / 10) });
                            }}
                          >
                            <Text style={pillText(false)}>+</Text>
                          </Pressable>
                          <Pressable
                            style={pill(selectedTextOp?.kind === "edit_text" ? selectedTextOp.bold : selectedText.bold)}
                            onPress={() => {
                              const cur = selectedTextOp?.kind === "edit_text" ? selectedTextOp.bold : selectedText.bold;
                              upsertTextEdit(selectedText, { bold: !cur });
                            }}
                          >
                            <Text style={pillText(selectedTextOp?.kind === "edit_text" ? selectedTextOp.bold : selectedText.bold)}>B</Text>
                          </Pressable>
                          <Pressable
                            style={pill(selectedTextOp?.kind === "edit_text" ? selectedTextOp.italic : selectedText.italic)}
                            onPress={() => {
                              const cur = selectedTextOp?.kind === "edit_text" ? selectedTextOp.italic : selectedText.italic;
                              upsertTextEdit(selectedText, { italic: !cur });
                            }}
                          >
                            <Text style={pillText(selectedTextOp?.kind === "edit_text" ? selectedTextOp.italic : selectedText.italic)}>I</Text>
                          </Pressable>
                        </View>

                        {/* Two-section Color Picker: PDF colors + 12 Standard colors + Palette + #hex */}
                        <ColorPickerRow
                          activeColor={selectedTextOp?.kind === "edit_text" ? selectedTextOp.color : selectedText.color}
                          documentColors={documentColors}
                          customColors={customColors}
                          onAddCustomColor={addCustomColor}
                          onRemoveCustomColor={removeCustomColor}
                          onClearCustomColors={clearCustomColors}
                          theme={theme}
                          onSelect={(hex) => upsertTextEdit(selectedText, { color: hex })}
                        />

                        {/* Position nudge pad */}
                        <View style={{ gap: 6 }}>
                          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                              Move:{" "}
                              {selectedTextOp?.kind === "edit_text"
                                ? `dx=${selectedTextOp.dx >= 0 ? "+" : ""}${selectedTextOp.dx.toFixed(1)}, dy=${selectedTextOp.dy >= 0 ? "+" : ""}${selectedTextOp.dy.toFixed(1)} pt`
                                : "0, 0 pt"}
                            </Text>
                            <Pressable style={pill(false)} onPress={() => setNudgeStep((s) => (s === 2 ? 4 : s === 4 ? 10 : 2))}>
                              <Text style={pillText(false)}>{nudgeStep} pt</Text>
                            </Pressable>
                          </View>
                          <View style={{ flexDirection: "row", gap: 6 }}>
                            <Pressable style={pill(false)} onPress={() => handleMoveText(selectedText.id, -nudgeStep, 0)}>
                              <Text style={pillText(false)}>←</Text>
                            </Pressable>
                            <Pressable style={pill(false)} onPress={() => handleMoveText(selectedText.id, 0, -nudgeStep)}>
                              <Text style={pillText(false)}>↑</Text>
                            </Pressable>
                            <Pressable style={pill(false)} onPress={() => handleMoveText(selectedText.id, 0, nudgeStep)}>
                              <Text style={pillText(false)}>↓</Text>
                            </Pressable>
                            <Pressable style={pill(false)} onPress={() => handleMoveText(selectedText.id, nudgeStep, 0)}>
                              <Text style={pillText(false)}>→</Text>
                            </Pressable>
                          </View>
                        </View>

                        {selectedTextOp && (
                          <Pressable style={pill(false)} onPress={() => removeOpById(selectedText.id)}>
                            <Text style={pillText(false)}>Reset this label</Text>
                          </Pressable>
                        )}
                      </>
                    )}
                  </View>
                ) : selectedRegion ? (
                  <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700", flex: 1 }}>
                        {elementTypeTitle(selectedRegion.elementType)}
                      </Text>
                      <Pressable
                        style={pill(false, selectedRegionOp?.kind === "delete_region" ? "success" : "danger")}
                        onPress={() => toggleDeleteRegion(selectedRegion)}
                      >
                        <Text style={pillText(false, selectedRegionOp?.kind === "delete_region" ? "success" : "danger")}>
                          {selectedRegionOp?.kind === "delete_region" ? "Restore" : "Delete"}
                        </Text>
                      </Pressable>
                    </View>

                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{selectedRegion.label}</Text>
                    {selectedRegion.containedTexts.length > 0 && (
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                        Contains: {selectedRegion.containedTexts.slice(0, 6).join(", ")}
                      </Text>
                    )}

                    {selectedRegionOp?.kind !== "delete_region" && (
                      <>
                        {/* Move */}
                        <View style={{ gap: 6 }}>
                          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                              Move:{" "}
                              {selectedRegionOp?.kind === "move_region"
                                ? `dx=${selectedRegionOp.dx >= 0 ? "+" : ""}${selectedRegionOp.dx.toFixed(1)}, dy=${selectedRegionOp.dy >= 0 ? "+" : ""}${selectedRegionOp.dy.toFixed(1)} pt`
                                : "0, 0 pt"}
                            </Text>
                            <Pressable style={pill(false)} onPress={() => setNudgeStep((s) => (s === 2 ? 4 : s === 4 ? 10 : 2))}>
                              <Text style={pillText(false)}>{nudgeStep} pt</Text>
                            </Pressable>
                          </View>
                          <View style={{ flexDirection: "row", gap: 6 }}>
                            <Pressable style={pill(false)} onPress={() => handleMoveRegion(selectedRegion, -nudgeStep, 0)}>
                              <Text style={pillText(false)}>←</Text>
                            </Pressable>
                            <Pressable style={pill(false)} onPress={() => handleMoveRegion(selectedRegion, 0, -nudgeStep)}>
                              <Text style={pillText(false)}>↑</Text>
                            </Pressable>
                            <Pressable style={pill(false)} onPress={() => handleMoveRegion(selectedRegion, 0, nudgeStep)}>
                              <Text style={pillText(false)}>↓</Text>
                            </Pressable>
                            <Pressable style={pill(false)} onPress={() => handleMoveRegion(selectedRegion, nudgeStep, 0)}>
                              <Text style={pillText(false)}>→</Text>
                            </Pressable>
                          </View>
                        </View>

                        {/* Scale / Resize */}
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Scale:</Text>
                          <Pressable
                            style={pill(false)}
                            onPress={() => {
                              const cur = selectedRegionOp?.kind === "move_region" ? (selectedRegionOp.scale ?? 1) : 1;
                              upsertRegionEdit(selectedRegion, { scale: Math.max(0.4, Math.round((cur - 0.1) * 100) / 100) });
                            }}
                          >
                            <Text style={pillText(false)}>−</Text>
                          </Pressable>
                          <NumericBox
                            value={Math.round((selectedRegionOp?.kind === "move_region" ? (selectedRegionOp.scale ?? 1) : 1) * 100)}
                            min={25}
                            max={300}
                            decimals={0}
                            unit="%"
                            theme={theme}
                            onCommit={(pct) => upsertRegionEdit(selectedRegion, { scale: Math.round(pct) / 100 })}
                          />
                          <Pressable
                            style={pill(false)}
                            onPress={() => {
                              const cur = selectedRegionOp?.kind === "move_region" ? (selectedRegionOp.scale ?? 1) : 1;
                              upsertRegionEdit(selectedRegion, { scale: Math.min(2.5, Math.round((cur + 0.1) * 100) / 100) });
                            }}
                          >
                            <Text style={pillText(false)}>+</Text>
                          </Pressable>
                        </View>

                        {/* Color picker for bars, shapes, curves, and brackets */}
                        {(selectedRegion.elementType === "bar" ||
                          selectedRegion.elementType === "shape" ||
                          selectedRegion.elementType === "curve" ||
                          selectedRegion.elementType === "bracket") && (
                          <ColorPickerRow
                            activeColor={
                              selectedRegionOp?.kind === "move_region"
                                ? (selectedRegionOp.recolorHex ?? selectedRegion.fillColor ?? selectedRegion.strokeColor ?? "#111111")
                                : (selectedRegion.fillColor ?? selectedRegion.strokeColor ?? "#111111")
                            }
                            documentColors={documentColors}
                            customColors={customColors}
                            onAddCustomColor={addCustomColor}
                          onRemoveCustomColor={removeCustomColor}
                          onClearCustomColors={clearCustomColors}
                            theme={theme}
                            onSelect={(hex) => upsertRegionEdit(selectedRegion, { recolorHex: hex })}
                          />
                        )}
                      </>
                    )}

                    {selectedRegionOp && (
                      <Pressable
                        style={pill(false)}
                        onPress={() => {
                          removeOpById(selectedRegion.id);
                          setSelections([]);
                        }}
                      >
                        <Text style={pillText(false)}>Reset element</Text>
                      </Pressable>
                    )}
                  </View>
                ) : selectedAddedOp ? (
                  <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>Added Label</Text>
                      <Pressable
                        style={pill(false, "danger")}
                        onPress={() => {
                          removeOpById(selectedAddedOp.id);
                          setSelections([]);
                        }}
                      >
                        <Text style={pillText(false, "danger")}>Remove</Text>
                      </Pressable>
                    </View>
                    <TextInput
                      multiline
                      value={selectedAddedOp.text}
                      onChangeText={(txt) =>
                        commitOps((prev) =>
                          prev.map((op) => (op.kind === "add_text" && op.id === selectedAddedOp.id ? { ...op, text: txt } : op)),
                        )
                      }
                      style={{
                        color: theme.colors.foreground,
                        backgroundColor: theme.colors.surface0,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        borderRadius: 6,
                        paddingHorizontal: 8,
                        paddingVertical: 6,
                        minHeight: 34,
                        fontSize: 13,
                      }}
                    />
                    <View style={{ flexDirection: "row", gap: 5, flexWrap: "wrap" }}>
                      {(["left", "center", "right"] as const).map((al) => (
                        <Pressable
                          key={al}
                          style={pill((selectedAddedOp.align ?? "left") === al)}
                          onPress={() =>
                            commitOps((prev) =>
                              prev.map((op) => (op.kind === "add_text" && op.id === selectedAddedOp.id ? { ...op, align: al } : op)),
                            )
                          }
                        >
                          <Text style={pillText((selectedAddedOp.align ?? "left") === al)}>
                            {al === "left" ? "Left" : al === "center" ? "Center" : "Right"}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                    <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                      <Pressable
                        style={pill(false)}
                        onPress={() =>
                          commitOps((prev) =>
                            prev.map((op) =>
                              op.kind === "add_text" && op.id === selectedAddedOp.id
                                ? { ...op, fontSize: Math.max(4, op.fontSize - 1) }
                                : op,
                            ),
                          )
                        }
                      >
                        <Text style={pillText(false)}>A−</Text>
                      </Pressable>
                      <NumericBox
                        value={selectedAddedOp.fontSize}
                        min={3}
                        max={72}
                        decimals={1}
                        unit="pt"
                        theme={theme}
                        onCommit={(nextSize) =>
                          commitOps((prev) =>
                            prev.map((op) =>
                              op.kind === "add_text" && op.id === selectedAddedOp.id ? { ...op, fontSize: nextSize } : op,
                            ),
                          )
                        }
                      />
                      <Pressable
                        style={pill(false)}
                        onPress={() =>
                          commitOps((prev) =>
                            prev.map((op) =>
                              op.kind === "add_text" && op.id === selectedAddedOp.id
                                ? { ...op, fontSize: Math.min(36, op.fontSize + 1) }
                                : op,
                            ),
                          )
                        }
                      >
                        <Text style={pillText(false)}>A+</Text>
                      </Pressable>
                      <Pressable
                        style={pill(selectedAddedOp.bold)}
                        onPress={() =>
                          commitOps((prev) =>
                            prev.map((op) =>
                              op.kind === "add_text" && op.id === selectedAddedOp.id ? { ...op, bold: !op.bold } : op,
                            ),
                          )
                        }
                      >
                        <Text style={pillText(selectedAddedOp.bold)}>B</Text>
                      </Pressable>
                    </View>
                    <ColorPickerRow
                      activeColor={selectedAddedOp.color}
                      documentColors={documentColors}
                      customColors={customColors}
                      onAddCustomColor={addCustomColor}
                      onRemoveCustomColor={removeCustomColor}
                      onClearCustomColors={clearCustomColors}
                      theme={theme}
                      onSelect={(hex) =>
                        commitOps((prev) =>
                          prev.map((op) =>
                            op.kind === "add_text" && op.id === selectedAddedOp.id ? { ...op, color: hex } : op,
                          ),
                        )
                      }
                    />
                    <View style={{ flexDirection: "row", gap: 6 }}>
                      <Pressable style={pill(false)} onPress={() => handleMoveAddedText(selectedAddedOp.id, -nudgeStep, 0)}>
                        <Text style={pillText(false)}>←</Text>
                      </Pressable>
                      <Pressable style={pill(false)} onPress={() => handleMoveAddedText(selectedAddedOp.id, 0, -nudgeStep)}>
                        <Text style={pillText(false)}>↑</Text>
                      </Pressable>
                      <Pressable style={pill(false)} onPress={() => handleMoveAddedText(selectedAddedOp.id, 0, nudgeStep)}>
                        <Text style={pillText(false)}>↓</Text>
                      </Pressable>
                      <Pressable style={pill(false)} onPress={() => handleMoveAddedText(selectedAddedOp.id, nudgeStep, 0)}>
                        <Text style={pillText(false)}>→</Text>
                      </Pressable>
                    </View>
                  </View>
                ) : selectedCommentOp ? (
                  <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Text style={{ color: "#d97706", fontSize: 13, fontWeight: "700" }}>
                        Agent Comment Pin
                      </Text>
                      <Pressable
                        style={pill(false, "danger")}
                        onPress={() => {
                          removeOpById(selectedCommentOp.id);
                          setSelections([]);
                        }}
                      >
                        <Text style={pillText(false, "danger")}>Remove</Text>
                      </Pressable>
                    </View>
                    {selectedCommentOp.targetLabel && (
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                        Anchored to: {selectedCommentOp.targetLabel}
                      </Text>
                    )}
                    <TextInput
                      multiline
                      placeholder="Write an instruction for the agent (e.g. remove bar outlines, change layout)…"
                      placeholderTextColor={theme.colors.foregroundMuted}
                      value={selectedCommentOp.text}
                      onChangeText={(txt) =>
                        commitOps((prev) =>
                          prev.map((op) =>
                            op.kind === "comment" && op.id === selectedCommentOp.id ? { ...op, text: txt } : op,
                          ),
                        )
                      }
                      style={{
                        color: theme.colors.foreground,
                        backgroundColor: theme.colors.surface0,
                        borderWidth: 1,
                        borderColor: "#f59e0b",
                        borderRadius: 6,
                        paddingHorizontal: 8,
                        paddingVertical: 6,
                        minHeight: 72,
                        fontSize: 12,
                      }}
                    />
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                      Agent comment pins are never printed into saved PDFs. They appear as numbered pins on the preview sent via Sync to Agent.
                    </Text>
                  </View>
                ) : selectedShapeOp ? (
                  <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>
                        Inserted {selectedShapeOp.shapeType === "arrow" ? "Arrow" : selectedShapeOp.shapeType === "rect" ? "Box" : "Line"}
                      </Text>
                      <Pressable
                        style={pill(false, "danger")}
                        onPress={() => {
                          removeOpById(selectedShapeOp.id);
                          setSelections([]);
                        }}
                      >
                        <Text style={pillText(false, "danger")}>Remove</Text>
                      </Pressable>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Stroke width</Text>
                      <NumericBox
                        value={selectedShapeOp.strokeWidth}
                        min={0.5}
                        max={12}
                        decimals={1}
                        unit="pt"
                        theme={theme}
                        onCommit={(w) =>
                          commitOps((prev) =>
                            prev.map((op) =>
                              op.kind === "add_shape" && op.id === selectedShapeOp.id ? { ...op, strokeWidth: w } : op,
                            ),
                          )
                        }
                      />
                    </View>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Stroke color</Text>
                    <ColorPickerRow
                      activeColor={selectedShapeOp.strokeColor}
                      documentColors={documentColors}
                      customColors={customColors}
                      onAddCustomColor={addCustomColor}
                      onRemoveCustomColor={removeCustomColor}
                      onClearCustomColors={clearCustomColors}
                      theme={theme}
                      onSelect={(hex) =>
                        commitOps((prev) =>
                          prev.map((op) =>
                            op.kind === "add_shape" && op.id === selectedShapeOp.id ? { ...op, strokeColor: hex } : op,
                          ),
                        )
                      }
                    />
                    {selectedShapeOp.shapeType === "rect" && (
                      <>
                        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Fill color</Text>
                          {selectedShapeOp.fillColor && (
                            <Pressable
                              style={pill(false)}
                              onPress={() =>
                                commitOps((prev) =>
                                  prev.map((op) =>
                                    op.kind === "add_shape" && op.id === selectedShapeOp.id ? { ...op, fillColor: null } : op,
                                  ),
                                )
                              }
                            >
                              <Text style={pillText(false)}>No fill</Text>
                            </Pressable>
                          )}
                        </View>
                        <ColorPickerRow
                          activeColor={selectedShapeOp.fillColor ?? "#ffffff"}
                          documentColors={documentColors}
                          customColors={customColors}
                          onAddCustomColor={addCustomColor}
                          onRemoveCustomColor={removeCustomColor}
                          onClearCustomColors={clearCustomColors}
                          theme={theme}
                          onSelect={(hex) =>
                            commitOps((prev) =>
                              prev.map((op) =>
                                op.kind === "add_shape" && op.id === selectedShapeOp.id ? { ...op, fillColor: hex } : op,
                              ),
                            )
                          }
                        />
                      </>
                    )}
                  </View>
                ) : selectedImageOp ? (
                  <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700", flex: 1 }}>
                        Image: {basenameOf(selectedImageOp.imagePath)}
                      </Text>
                      <Pressable
                        style={pill(false, "danger")}
                        onPress={() => {
                          removeOpById(selectedImageOp.id);
                          setSelections([]);
                        }}
                      >
                        <Text style={pillText(false, "danger")}>Remove</Text>
                      </Pressable>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Size:</Text>
                      <Pressable
                        style={pill(false)}
                        onPress={() =>
                          commitOps((prev) =>
                            prev.map((op) =>
                              op.kind === "add_image" && op.id === selectedImageOp.id
                                ? { ...op, width: Math.max(16, Math.round(op.width * 0.85)), height: Math.max(16, Math.round(op.height * 0.85)) }
                                : op,
                            ),
                          )
                        }
                      >
                        <Text style={pillText(false)}>−15%</Text>
                      </Pressable>
                      <NumericBox
                        value={selectedImageOp.width}
                        min={16}
                        max={2000}
                        decimals={0}
                        unit="pt"
                        theme={theme}
                        onCommit={(nextW) =>
                          commitOps((prev) =>
                            prev.map((op) => {
                              if (op.kind !== "add_image" || op.id !== selectedImageOp.id) return op;
                              const ratio = op.height / Math.max(1, op.width);
                              return { ...op, width: nextW, height: Math.max(16, Math.round(nextW * ratio)) };
                            }),
                          )
                        }
                      />
                      <Pressable
                        style={pill(false)}
                        onPress={() =>
                          commitOps((prev) =>
                            prev.map((op) =>
                              op.kind === "add_image" && op.id === selectedImageOp.id
                                ? { ...op, width: Math.round(op.width * 1.15), height: Math.round(op.height * 1.15) }
                                : op,
                            ),
                          )
                        }
                      >
                        <Text style={pillText(false)}>+15%</Text>
                      </Pressable>
                    </View>
                  </View>
                ) : (
                  <View style={{ gap: 10 }}>
                    <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>Quick Guide</Text>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                      • Double-click text to edit inline (Shift+Enter for new line), or double-click empty space to add a label.{"\n"}
                      • Click the Comment Pin icon (or press C) to drop visual instructions for your agent without altering the saved PDF.{"\n"}
                      • Drag a rectangle (or Shift+Click) to multi-select, move together, or align.{"\n"}
                      • Pinch to zoom at high DPI and two-finger swipe to scroll.
                    </Text>

                    {fig.hasBackup && (
                      <Pressable style={pill(false, "danger")} disabled={reverting} onPress={() => void handleRevert()}>
                        <Text style={pillText(false, "danger")}>
                          {reverting ? "Reverting…" : "Revert to Original PDF"}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                )}
              </>
            )}

            {/* TAB 2: Change Log */}
            {inspectorTab === "edits" && (
              <View style={{ gap: 8 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>
                    Recorded Changes ({operations.length})
                  </Text>
                  {operations.length > 0 && (
                    <Pressable style={pill(false, "danger")} onPress={handleClearAll}>
                      <Text style={pillText(false, "danger")}>Clear all</Text>
                    </Pressable>
                  )}
                </View>
                {operations.length === 0 ? (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                    No edits yet. Click any text or shape on the figure to start editing.
                  </Text>
                ) : (
                  operations.map((op) => (
                    <View
                      key={op.id}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        padding: 8,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface0,
                      }}
                    >
                      <Pressable
                        style={{ flex: 1 }}
                        onPress={() => {
                          if (op.kind === "delete_text" || op.kind === "edit_text") {
                            setSelections([{ kind: "text", id: op.id }]);
                          } else if (op.kind === "move_region" || op.kind === "delete_region") {
                            setSelections([{ kind: "region", id: op.id }]);
                          } else {
                            setSelections([{ kind: "added", id: op.id }]);
                          }
                          setInspectorTab("selected");
                        }}
                      >
                        <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{summarizeOperation(op)}</Text>
                      </Pressable>
                      <Pressable onPress={() => removeOpById(op.id)} style={{ paddingHorizontal: 6, paddingVertical: 2 }}>
                        <Text style={{ color: "#dc2626", fontSize: 13, fontWeight: "700" }}>×</Text>
                      </Pressable>
                    </View>
                  ))
                )}
              </View>
            )}

            {/* TAB 3: Searchable Elements (Shapes & Text) */}
            {inspectorTab === "elements" && (
              <View style={{ gap: 8 }}>
                <TextInput
                  placeholder="Search labels, legends, bars, shapes…"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  value={elementSearch}
                  onChangeText={setElementSearch}
                  style={{
                    color: theme.colors.foreground,
                    backgroundColor: theme.colors.surface0,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    borderRadius: 6,
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    fontSize: 12,
                  }}
                />
                {filteredShapes.length > 0 && (
                  <>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "700" }}>
                      SHAPES, LEGENDS & BARS ({filteredShapes.length})
                    </Text>
                    {filteredShapes.map((r) => {
                      const item: SelectionItem = { kind: "region", id: r.id };
                      const isSel = selectedKeySet.has(selectionKey(item));
                      return (
                        <View
                          key={r.id}
                          style={{
                            padding: 7,
                            borderRadius: 6,
                            borderWidth: 1,
                            borderColor: isSel ? "#0d9488" : theme.colors.border,
                            backgroundColor: theme.colors.surface0,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 8,
                          }}
                        >
                          <Pressable
                            onPress={() => {
                              handleSelectItem(item, false);
                            }}
                            style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}
                          >
                            {r.fillColor && (
                              <View
                                style={{
                                  width: 12,
                                  height: 12,
                                  borderRadius: 3,
                                  backgroundColor: r.fillColor,
                                  borderWidth: 1,
                                  borderColor: theme.colors.border,
                                }}
                              />
                            )}
                            <View style={{ flex: 1 }}>
                              <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                                {r.label}
                              </Text>
                              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
                                {r.elementType} · ({r.bbox[0].toFixed(0)}, {r.bbox[1].toFixed(0)})
                              </Text>
                            </View>
                          </Pressable>
                          <Pressable
                            style={pill(isSel)}
                            onPress={() => {
                              handleSelectItem(item, true);
                            }}
                          >
                            <Text style={pillText(isSel)}>{isSel ? "✓" : "+"}</Text>
                          </Pressable>
                        </View>
                      );
                    })}
                  </>
                )}
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "700", marginTop: 4 }}>
                  TEXT & HEADINGS ({filteredTexts.length})
                </Text>
                {filteredTexts.map((t) => {
                  const item: SelectionItem = { kind: "text", id: t.id };
                  const isSel = selectedKeySet.has(selectionKey(item));
                  return (
                    <View
                      key={t.id}
                      style={{
                        padding: 7,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: isSel ? theme.colors.accent : theme.colors.border,
                        backgroundColor: theme.colors.surface0,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                      }}
                    >
                      <Pressable
                        onPress={() => {
                          handleSelectItem(item, false);
                        }}
                        style={{ flex: 1 }}
                      >
                        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: t.bold ? "700" : "400" }}>
                          {t.text}
                        </Text>
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
                          {t.role} · {t.fontSize.toFixed(1)} pt · ({t.bbox[0].toFixed(0)}, {t.bbox[1].toFixed(0)})
                        </Text>
                      </Pressable>
                      <Pressable
                        style={pill(isSel)}
                        onPress={() => {
                          handleSelectItem(item, true);
                        }}
                      >
                        <Text style={pillText(isSel)}>{isSel ? "✓" : "+"}</Text>
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            )}
          </ScrollView>
        </View>
        )}

      {/* Sync to Agent Modal */}
      <Modal
        title="Sync Visual Edits to Agent"
        icon={<Icon name="Sparkles" size={16} color={theme.colors.accent} />}
        open={syncOpen}
        onOpenChange={setSyncOpen}
      >
        <Modal.Content>
          <ScrollView style={{ maxHeight: Math.min(540, Math.round(winHeight * 0.72)) }}>
            <View style={{ gap: 14 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              Attach your recorded visual edits and comment pins
              {allPagesBundles.length > 1 ? ` (across ${allPagesBundles.length} pages)` : ""} to the chat message you are writing (without sending), or send them immediately to an agent.
            </Text>

            {/* Detected source files (scripts, LaTeX, Typst, Quarto, Markdown, HTML/React) */}
            <View style={{ gap: 6 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "700" }}>
                Detected Source File(s)
              </Text>
              {findingSources ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Scanning workspace source files…</Text>
              ) : detectedSources.length === 0 ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                  No matching source file auto-detected (works for standalone PDFs too, or the agent can locate the source).
                </Text>
              ) : (
                detectedSources.slice(0, 3).map((s) => (
                  <View
                    key={s.path}
                    style={{
                      padding: 8,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      backgroundColor: theme.colors.surface1,
                    }}
                  >
                    <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>{s.path}</Text>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{s.reasons.join(" · ")}</Text>
                  </View>
                ))
              )}
            </View>

            {/* Agent / Composer picker */}
            <View style={{ gap: 6 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "700" }}>Target Agent / Chat</Text>
              {agentsQuery.isPending ? (
                <ActivityIndicator size="small" color={theme.colors.accent} />
              ) : recipients.length === 0 ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                  No agents found in this workspace. Open an agent chat or use Copy below.
                </Text>
              ) : (
                <View style={{ gap: 6 }}>
                  {recipients.slice(0, 6).map((ag) => {
                    const isPicked = selectedAgent?.id === ag.id;
                    return (
                      <Pressable
                        key={ag.id}
                        onPress={() => setPickedAgentId(ag.id)}
                        style={{
                          flexDirection: "row",
                          justifyContent: "space-between",
                          alignItems: "center",
                          padding: 8,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: isPicked ? theme.colors.accent : theme.colors.border,
                          backgroundColor: isPicked ? "rgba(37, 99, 235, 0.10)" : theme.colors.surface1,
                        }}
                      >
                        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600", flex: 1 }}>
                          {ag.title || ag.provider}
                        </Text>
                        <Text style={{ color: ag.ready ? "#059669" : theme.colors.foregroundMuted, fontSize: 11 }}>
                          {agentStatusLabel(ag)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>

            {/* Optional extra note */}
            <View style={{ gap: 4 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "700" }}>Optional extra note</Text>
              <TextInput
                placeholder="e.g. keep font size consistent across panels a–d"
                placeholderTextColor={theme.colors.foregroundMuted}
                value={extraNote}
                onChangeText={setExtraNote}
                multiline
                style={{
                  color: theme.colors.foreground,
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  borderRadius: 6,
                  padding: 8,
                  minHeight: 48,
                  fontSize: 12,
                }}
              />
            </View>

            {/* Attach preview toggle */}
            <Pressable onPress={() => setAttachImage((v) => !v)} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View style={pill(attachImage)}>
                <Text style={pillText(attachImage)}>{attachImage ? "✓" : " "}</Text>
              </View>
              <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                Include rendered target preview PNG (recommended)
              </Text>
            </Pressable>

            {/* Prompt preview */}
            <View
              style={{
                padding: 10,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                maxHeight: 140,
              }}
            >
              <ScrollView>
                <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontFamily: "monospace" }}>
                  {syncPromptText}
                </Text>
              </ScrollView>
            </View>

            {/* Modal Actions: Attach to Draft (primary) | Insert Text | Send Now | Copy */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
              <Pressable style={pill(false)} onPress={() => void handleCopyPrompt()}>
                <Text style={pillText(false)}>Copy</Text>
              </Pressable>
              <Pressable
                style={[pill(false), { opacity: !targetComposer || attachingDraft ? 0.45 : 1 }]}
                disabled={!targetComposer || attachingDraft}
                onPress={() => void handleAttachToDraft("insert_text")}
              >
                <Text style={pillText(false)}>Insert in Draft</Text>
              </Pressable>
              <Pressable
                style={[pill(false, "success"), { opacity: !selectedAgent?.ready || sendingToAgent ? 0.45 : 1 }]}
                disabled={!selectedAgent?.ready || sendingToAgent}
                onPress={() => void handleSendToAgent()}
              >
                <Text style={pillText(false, "success")}>{sendingToAgent ? "Sending…" : "Send Now"}</Text>
              </Pressable>
              <Pressable
                style={[pill(true), { opacity: !targetComposer || attachingDraft ? 0.45 : 1 }]}
                disabled={!targetComposer || attachingDraft}
                onPress={() => void handleAttachToDraft("attachment")}
              >
                <Text style={pillText(true)}>{attachingDraft ? "Attaching…" : "Attach to Message"}</Text>
              </Pressable>
            </View>
            </View>
          </ScrollView>
        </Modal.Content>
      </Modal>

      {/* Help & Shortcuts Modal */}
      <Modal
        title="Vector Studio — Controls & Shortcuts"
        icon={<Icon name="HelpCircle" size={16} color={theme.colors.accent} />}
        open={helpOpen}
        onOpenChange={setHelpOpen}
      >
        <Modal.Content>
          <ScrollView style={{ maxHeight: 460 }}>
            <View style={{ gap: 10 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>Editing on the Canvas</Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 19 }}>
                • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Double-click / double-tap any text</Text> to edit it directly on the figure (Enter to finish, Shift+Enter for a new line, Esc to close).{"\n"}
                • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Double-click / double-tap empty space</Text> anywhere on the PDF to add and type a new label right in place.{"\n"}
                • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Drag</Text> any text, legend, bar, shape, error bar, bracket, axis, or plotted curve to move it live with magnetic <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Smart Snap Guides</Text> (hold Alt/Option while dragging to bypass snap).{"\n"}
                • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Insert (+)</Text>: draw crisp vector arrows, boxes, and lines directly on the PDF or insert workspace PNG/JPG/SVG images.{"\n"}
                • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Pages & Compare</Text>: open the Page Strip to reorder, rotate, duplicate, insert, or delete pages; toggle Before/After Compare to slide between original and edited views.
              </Text>

              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700", marginTop: 4 }}>Multi-Select & Alignment</Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 19 }}>
                • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Drag a rectangle</Text> on empty space (desktop) or <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Shift+Click / {platformInfo.isMac ? "⌘" : "Ctrl"}+Click</Text>—or tap <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>+</Text> in the Elements tab on mobile—to select multiple items together.{"\n"}
                • Drag any selected item to move the whole group, or use the Inspector to align Left / Center / Right / Top / Middle / Bottom or Distribute evenly.
              </Text>

              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700", marginTop: 4 }}>Keyboard, Trackpad & Touch</Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 19 }}>
                • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>{platformInfo.isMac ? "⌘Z / ⇧⌘Z (or ⌘Y)" : "Ctrl+Z / Ctrl+Shift+Z (or Ctrl+Y)"}</Text>: Undo / Redo.{" "}
                <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>{platformInfo.isMac ? "⌘S / ⇧⌘S" : "Ctrl+S / Ctrl+Shift+S"}</Text>: Save / Save As.{"\n"}
                • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Arrow keys (← ↑ ↓ →)</Text>: nudge selected element(s) by 2 pt (<Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Shift + Arrow</Text> = 10 pt).{"\n"}
                • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Delete / Backspace</Text>: delete selected element(s). <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Esc</Text>: clear selection.{"\n"}
                • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Two-finger pinch</Text> (trackpad or touchscreen) or {platformInfo.isMac ? "⌘+ / ⌘− / ⌘0" : "Ctrl++ / Ctrl+− / Ctrl+0"}: zoom in/out at high DPI.{" "}
                <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Swipe</Text> to pan horizontally & vertically.
              </Text>

              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700", marginTop: 4 }}>Toolbar & Syncing</Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 19 }}>
                • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Agent Comment Pin (C)</Text>: drop numbered visual instruction pins anywhere on the PDF (or on the selected item). Pins are never printed into saved PDFs—they appear on the preview image sent to your agent.{"\n"}
                • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Save / Save As</Text>: instant vector PDF export across all edited pages (overwrite automatically saves a `.orig.pdf` backup so you can revert anytime).{"\n"}
                • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Reload (↻)</Text>: manually re-read the PDF from disk if an external script updated it.{"\n"}
                • <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>Sync to Agent</Text>: attach edits & comments from all modified pages + target preview PNG to your current chat draft without sending, or send directly to an agent.
              </Text>
            </View>
          </ScrollView>
        </Modal.Content>
      </Modal>

      {/* Insert Vector Shapes & Workspace Images Modal */}
      <Modal
        title="Insert into PDF"
        icon={<Icon name="PlusSquare" size={16} color={theme.colors.accent} />}
        open={insertModalOpen}
        onOpenChange={setInsertModalOpen}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <View style={{ gap: 6 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "700" }}>
                Draw Vector Primitive (click & drag on PDF)
              </Text>
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <Pressable
                  style={[pill(false), { flexDirection: "row", alignItems: "center", gap: 6 }]}
                  onPress={() => {
                    setInsertModalOpen(false);
                    setDrawTool("arrow");
                  }}
                >
                  <Icon name="ArrowUpRight" size={14} color={theme.colors.foreground} />
                  <Text style={pillText(false)}>Draw Arrow</Text>
                </Pressable>
                <Pressable
                  style={[pill(false), { flexDirection: "row", alignItems: "center", gap: 6 }]}
                  onPress={() => {
                    setInsertModalOpen(false);
                    setDrawTool("rect");
                  }}
                >
                  <Icon name="Square" size={14} color={theme.colors.foreground} />
                  <Text style={pillText(false)}>Draw Box</Text>
                </Pressable>
                <Pressable
                  style={[pill(false), { flexDirection: "row", alignItems: "center", gap: 6 }]}
                  onPress={() => {
                    setInsertModalOpen(false);
                    setDrawTool("line");
                  }}
                >
                  <Icon name="Minus" size={14} color={theme.colors.foreground} />
                  <Text style={pillText(false)}>Draw Line</Text>
                </Pressable>
              </View>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "700" }}>
                Insert Workspace Image (PNG / JPG / SVG)
              </Text>
              <TextInput
                placeholder="Search workspace images…"
                placeholderTextColor={theme.colors.foregroundMuted}
                value={imageSearch}
                onChangeText={setImageSearch}
                style={{
                  color: theme.colors.foreground,
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  borderRadius: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  fontSize: 12,
                }}
              />
              <ScrollView style={{ maxHeight: 220 }}>
                {imagesQuery.isPending ? (
                  <ActivityIndicator size="small" color={theme.colors.accent} />
                ) : (imagesQuery.data?.images.length ?? 0) === 0 ? (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, paddingVertical: 8 }}>
                    No PNG, JPG, or SVG images found in this workspace.
                  </Text>
                ) : (
                  <View style={{ gap: 6 }}>
                    {(imagesQuery.data?.images ?? []).map((img) => (
                      <Pressable
                        key={img.path}
                        onPress={() => handleInsertWorkspaceImage(img.path)}
                        style={{
                          padding: 8,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          backgroundColor: theme.colors.surface1,
                          flexDirection: "row",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 8,
                        }}
                      >
                        <View style={{ flex: 1 }}>
                          <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                            {img.name}
                          </Text>
                          <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
                            {img.folder ? `${img.folder} · ` : ""}{img.ext.toUpperCase()} · {Math.max(1, Math.round(img.sizeBytes / 1024))} KB
                          </Text>
                        </View>
                        <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "700" }}>Insert</Text>
                      </Pressable>
                    ))}
                  </View>
                )}
              </ScrollView>
            </View>
          </View>
        </Modal.Content>
      </Modal>

      {/* Save As Modal */}
      <Modal
        title="Save PDF As"
        icon={<Icon name="FileOutput" size={16} color={theme.colors.accent} />}
        open={saveAsOpen}
        onOpenChange={setSaveAsOpen}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              Enter a destination path inside this workspace (a `.pdf` extension is added automatically if omitted):
            </Text>
            <TextInput
              autoFocus
              value={saveAsPath}
              onChangeText={setSaveAsPath}
              onSubmitEditing={() => {
                if (saveAsPath.trim()) void handleSave(saveAsPath.trim());
              }}
              placeholder="figures/Figure_1_edited.pdf"
              placeholderTextColor={theme.colors.foregroundMuted}
              style={{
                color: theme.colors.foreground,
                backgroundColor: theme.colors.surface1,
                borderWidth: 1,
                borderColor: theme.colors.border,
                borderRadius: 6,
                paddingHorizontal: 10,
                paddingVertical: 8,
                fontSize: 13,
              }}
            />
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <Pressable style={pill(false)} onPress={() => setSaveAsOpen(false)}>
                <Text style={pillText(false)}>Cancel</Text>
              </Pressable>
              <Pressable
                style={[pill(true), { opacity: !saveAsPath.trim() || saving ? 0.45 : 1 }]}
                disabled={!saveAsPath.trim() || saving}
                onPress={() => void handleSave(saveAsPath.trim())}
              >
                <Text style={pillText(true)}>{saving ? "Saving…" : "Save Copy"}</Text>
              </Pressable>
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}
