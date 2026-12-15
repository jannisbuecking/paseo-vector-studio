import type { PluginButtonRegistration, PluginClientContext, PluginFilePanelProps, PluginScreenProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { listFiguresRpc, searchFigureAttachmentsRpc } from "./shared/contracts";
import { FIGURE_ATTACHMENT_SOURCE_ID, FigureEditorView } from "./client/editor-view";
import { createFiguresWorkspacePanel } from "./client/figures-panel";

const SCREEN_ID = "vector-studio-screen";
const PANEL_ID = "vector-studio-panel";

function addFigureHeaderButtons(
  client: PluginClientContext,
  openEditorPanel: (workspaceId: string) => void,
): () => void {
  const buttons = new Map<string, PluginButtonRegistration>();
  let stopped = false;
  let stopSub = () => {};

  const ensureButton = (workspaceId: string) => {
    if (stopped || buttons.has(workspaceId)) return;
    const reg = client.addHeaderButton({
      id: "vector-studio",
      workspaceId,
      button: {
        title: "Open Vector Studio",
        icon: "PenTool",
        label: "Vector Studio",
        behavior: { kind: "action", onPress: () => openEditorPanel(workspaceId) },
      },
    });
    buttons.set(workspaceId, reg);
  };

  const removeButton = (workspaceId: string) => {
    buttons.get(workspaceId)?.remove();
    buttons.delete(workspaceId);
  };

  client.paseo.workspaces
    .list({ subscribe: {} })
    .then(({ entries, subscription }) => {
      if (stopped) {
        void subscription.release();
        return;
      }
      for (const w of entries) ensureButton(w.id);
      const unsub = subscription.subscribe({
        snapshot: ({ entries: snap }) => {
          const ids = new Set(snap.map((w) => w.id));
          for (const id of [...buttons.keys()]) {
            if (!ids.has(id)) removeButton(id);
          }
          for (const id of ids) ensureButton(id);
        },
        update: (message) => {
          if (message.type !== "workspace_update") return;
          const payload = message.payload;
          if (payload.kind === "upsert") ensureButton(payload.workspace.id);
          else removeButton(payload.id);
        },
      });
      stopSub = () => {
        unsub();
        void subscription.release();
      };
    })
    .catch(() => {
      // Older hosts without workspace subscriptions still have the panel & slash command.
    });

  return () => {
    stopped = true;
    stopSub();
    for (const id of [...buttons.keys()]) removeButton(id);
  };
}

function FigureEditorScreen({ params, theme, layout }: PluginScreenProps) {
  const workspaceId = params.workspaceId;
  const path = params.path;
  if (!workspaceId || !path) {
    return (
      <View style={{ flex: 1, padding: 20, backgroundColor: theme.colors.surface0 }}>
        <Text style={{ color: theme.colors.foregroundMuted }}>No figure path specified.</Text>
      </View>
    );
  }
  return <FigureEditorView workspaceId={workspaceId} path={path} theme={theme} layout={layout} />;
}

function FigureFilePanel({ workspaceId, params, theme, layout, revision, tab }: PluginFilePanelProps) {
  return <FigureEditorView workspaceId={workspaceId} path={params.path} theme={theme} layout={layout} revision={revision} tab={tab} />;
}

export default function contribute(client: PluginClientContext) {
  const openFullScreen = (workspaceId: string, path: string) => {
    client.openScreen({ screenId: SCREEN_ID, params: { workspaceId, path } });
  };

  const openLatestOrPath = async (workspaceId: string, argPath?: string) => {
    const trimmed = argPath?.trim();
    if (trimmed) {
      openFullScreen(workspaceId, trimmed);
      return;
    }
    try {
      const res = await client.rpc(listFiguresRpc, { workspaceId });
      if (res.figures.length > 0) {
        openFullScreen(workspaceId, res.figures[0].path);
        return;
      }
    } catch {
      // Fall back to workspace panel
    }
    client.openPanel(PANEL_ID, { workspaceId, location: "workspace" });
  };

  const openEditorPanel = (workspaceId: string) => {
    client.openPanel(PANEL_ID, { workspaceId, location: "explorer" });
  };

  const cleanups = [
    client.addScreen({
      id: SCREEN_ID,
      title: (params) => {
        const p = params.path || "Vector Studio";
        const parts = p.split("/");
        return `Vector Studio: ${parts[parts.length - 1] || p}`;
      },
      Component: FigureEditorScreen,
    }),
    client.addFilePanel({
      id: "vector-studio",
      title: "Vector Studio",
      icon: "PenTool",
      files: { extensions: ["pdf", "svg", "html", "htm", "md", "tex"] },
      Component: FigureFilePanel,
    }),
    client.addWorkspacePanel({
      id: PANEL_ID,
      title: "Vector Studio",
      icon: "PenTool",
      locations: ["workspace", "explorer"],
      Component: createFiguresWorkspacePanel(),
    }),
    client.addAttachmentSource({
      id: FIGURE_ATTACHMENT_SOURCE_ID,
      title: "Vector Studio Edits",
      icon: "PenTool",
      pickerTitle: "Attach Visual Edits",
      searchPlaceholder: "Search visual edits…",
      search: searchFigureAttachmentsRpc,
    }),
    addFigureHeaderButtons(client, openEditorPanel),
    client.addSlashCommand({
      name: "vector",
      description: "Open a PDF, SVG, HTML, Markdown, or LaTeX file in Vector Studio",
      argumentHint: "[path]",
      context: "workspace",
      onSubmit: ({ workspace, args }) => openLatestOrPath(workspace.id, args),
    }),
    client.addCommandCenterItem({
      id: "open-vector-studio",
      title: "Open Vector Studio",
      icon: "PenTool",
      keywords: ["vector", "studio", "pdf", "svg", "html", "markdown", "latex", "figure", "edit", "legend", "label", "fignimble", "slides", "diagram"],
      context: "workspace",
      onSelect: ({ workspace }) => openEditorPanel(workspace.id),
    }),
  ];

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
