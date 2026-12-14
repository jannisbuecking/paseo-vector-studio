import type { PluginButtonRegistration, PluginClientContext, PluginFilePanelProps, PluginScreenProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { listFiguresRpc, searchFigureAttachmentsRpc } from "./shared/contracts";
import { FIGURE_ATTACHMENT_SOURCE_ID, FigureEditorView } from "./client/editor-view";
import { createFiguresWorkspacePanel } from "./client/figures-panel";

const SCREEN_ID = "pdf-editor-screen";
const PANEL_ID = "pdf-editor-panel";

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
      id: "pdf-editor",
      workspaceId,
      button: {
        title: "Open PDF Editor",
        icon: "PenTool",
        label: "PDF Editor",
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
        const p = params.path || "PDF Editor";
        const parts = p.split("/");
        return `PDF Editor: ${parts[parts.length - 1] || p}`;
      },
      Component: FigureEditorScreen,
    }),
    client.addFilePanel({
      id: "pdf-editor",
      title: "PDF Editor",
      icon: "PenTool",
      files: { extensions: ["pdf", "svg"] },
      Component: FigureFilePanel,
    }),
    client.addWorkspacePanel({
      id: PANEL_ID,
      title: "PDF Editor",
      icon: "PenTool",
      locations: ["workspace", "explorer"],
      Component: createFiguresWorkspacePanel(openFullScreen),
    }),
    client.addAttachmentSource({
      id: FIGURE_ATTACHMENT_SOURCE_ID,
      title: "PDF Edits",
      icon: "PenTool",
      pickerTitle: "Attach PDF Edits",
      searchPlaceholder: "Search PDF edits…",
      search: searchFigureAttachmentsRpc,
    }),
    addFigureHeaderButtons(client, openEditorPanel),
    client.addSlashCommand({
      name: "pdfedit",
      description: "Open a PDF or SVG file in PDF Editor (or the most recent PDF)",
      argumentHint: "[path]",
      context: "workspace",
      onSubmit: ({ workspace, args }) => openLatestOrPath(workspace.id, args),
    }),
    client.addCommandCenterItem({
      id: "open-pdf-editor",
      title: "Open PDF Editor",
      icon: "PenTool",
      keywords: ["pdf", "svg", "figure", "edit", "legend", "label", "fignimble", "nature", "plot"],
      context: "workspace",
      onSelect: ({ workspace }) => openEditorPanel(workspace.id),
    }),
  ];

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
