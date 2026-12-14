import { useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { listFiguresRpc } from "../shared/contracts";
import { FigureEditorView } from "./editor-view";

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function createFiguresWorkspacePanel(
  openFullScreen: (workspaceId: string, path: string) => void,
) {
  return function FiguresWorkspacePanel({ workspaceId, theme, layout, tab }: PluginWorkspacePanelProps) {
    const listFigures = useRpc(listFiguresRpc);
    const [query, setQuery] = useState("");
    const [selectedPath, setSelectedPath] = useState<string | null>(null);

    const figuresQuery = useQuery({
      queryKey: ["fig-editor.list", workspaceId, query],
      queryFn: () => listFigures({ workspaceId, query }),
      refetchInterval: selectedPath ? false : 8000,
    });

    if (selectedPath) {
      return (
        <FigureEditorView
          workspaceId={workspaceId}
          path={selectedPath}
          theme={theme}
          layout={layout}
          tab={tab}
          onBack={() => setSelectedPath(null)}
          onOpenFullScreen={() => openFullScreen(workspaceId, selectedPath)}
        />
      );
    }

    const figures = figuresQuery.data?.figures ?? [];

    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <View
          style={{
            padding: 12,
            borderBottomWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "700" }}>
              PDF Editor
            </Text>
            <Pressable
              onPress={() => void figuresQuery.refetch()}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: theme.colors.border,
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Refresh</Text>
            </Pressable>
          </View>
          <TextInput
            placeholder="Filter figures by name or folder…"
            placeholderTextColor={theme.colors.foregroundMuted}
            value={query}
            onChangeText={setQuery}
            style={{
              color: theme.colors.foreground,
              backgroundColor: theme.colors.surface0,
              borderWidth: 1,
              borderColor: theme.colors.border,
              borderRadius: 6,
              paddingHorizontal: 10,
              paddingVertical: 6,
              fontSize: 12,
            }}
          />
        </View>

        {figuresQuery.isPending ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
            <ActivityIndicator color={theme.colors.accent} />
          </View>
        ) : figures.length === 0 ? (
          <View style={{ padding: 20 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              No PDF or SVG figures found in this workspace.
            </Text>
          </View>
        ) : (
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 10, gap: 8 }}>
            {figures.map((fig) => (
              <Pressable
                key={fig.path}
                onPress={() => setSelectedPath(fig.path)}
                style={{
                  padding: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  gap: 4,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600", flex: 1 }}>
                    {fig.name}
                  </Text>
                  <View style={{ flexDirection: "row", gap: 4 }}>
                    {fig.hasEdits && (
                      <View style={{ backgroundColor: "rgba(37, 99, 235, 0.15)", paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                        <Text style={{ color: "#2563eb", fontSize: 10, fontWeight: "700" }}>Edited</Text>
                      </View>
                    )}
                    <View style={{ backgroundColor: theme.colors.surface0, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, fontWeight: "700" }}>
                        {fig.ext.toUpperCase()}
                      </Text>
                    </View>
                  </View>
                </View>
                <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                  {fig.folder ? `${fig.folder} · ` : ""}
                  {formatSize(fig.sizeBytes)}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        )}
      </View>
    );
  };
}
