import { ActivityIndicator, Image, Pressable, Text, View } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import type { PageOpAction, PageThumbnail } from "../shared/contracts";

export interface PageStripProps {
  theme: PluginHostProps["theme"];
  thumbnails: readonly PageThumbnail[];
  loading: boolean;
  busy: boolean;
  pageCount: number;
  activePageIndex: number;
  editCountByPage: Readonly<Record<number, number>>;
  isReadOnlyPages: boolean;
  onSelectPage: (pageIndex: number) => void;
  onPageOp: (pageIndex: number, action: PageOpAction) => void;
}

export function PageStrip({
  theme,
  thumbnails,
  loading,
  busy,
  pageCount,
  activePageIndex,
  editCountByPage,
  isReadOnlyPages,
  onSelectPage,
  onPageOp,
}: PageStripProps) {
  const miniBtn = (disabled?: boolean, danger?: boolean) => ({
    paddingHorizontal: 5,
    paddingVertical: 4,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: danger ? "#dc2626" : theme.colors.border,
    backgroundColor: danger ? "rgba(220, 38, 38, 0.10)" : theme.colors.surface0,
    opacity: disabled || busy ? 0.35 : 1,
  });

  return (
    <View
      style={{
        width: 144,
        borderRightWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <View
        style={{
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "700" }}>
          Pages ({pageCount})
        </Text>
        {!isReadOnlyPages && (
          <Pressable
            disabled={busy}
            accessibilityLabel="Insert blank page"
            onPress={() => onPageOp(activePageIndex, "insert_blank")}
            style={miniBtn(false)}
          >
            <Icon name="Plus" size={12} color={theme.colors.foreground} />
          </Pressable>
        )}
      </View>

      {loading && thumbnails.length === 0 ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16 }}>
          <ActivityIndicator size="small" color={theme.colors.accent} />
        </View>
      ) : (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 8, gap: 10 }}>
          {thumbnails.map((th) => {
            const isActive = th.pageIndex === activePageIndex;
            const editCount = editCountByPage[th.pageIndex] ?? 0;
            const aspect = th.widthPt / Math.max(1, th.heightPt);
            const thumbW = 108;
            const thumbH = Math.max(54, Math.min(150, Math.round(thumbW / Math.max(0.4, aspect))));

            return (
              <View
                key={th.pageIndex}
                style={{
                  padding: 6,
                  borderRadius: 7,
                  borderWidth: isActive ? 2 : 1,
                  borderColor: isActive ? theme.colors.accent : theme.colors.border,
                  backgroundColor: isActive ? "rgba(37, 99, 235, 0.08)" : theme.colors.surface0,
                  gap: 5,
                }}
              >
                <Pressable onPress={() => onSelectPage(th.pageIndex)} style={{ alignItems: "center", gap: 4 }}>
                  <View
                    style={{
                      width: thumbW,
                      height: thumbH,
                      backgroundColor: "#ffffff",
                      borderRadius: 3,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      overflow: "hidden",
                    }}
                  >
                    <Image
                      source={{ uri: th.imageDataUri }}
                      resizeMode="contain"
                      style={{ width: thumbW, height: thumbH }}
                    />
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
                    <Text style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: isActive ? "700" : "500" }}>
                      Page {th.pageIndex + 1}
                    </Text>
                    {editCount > 0 && (
                      <View
                        style={{
                          backgroundColor: theme.colors.accent,
                          borderRadius: 999,
                          paddingHorizontal: 5,
                          paddingVertical: 1,
                        }}
                      >
                        <Text style={{ color: theme.colors.accentForeground, fontSize: 9, fontWeight: "700" }}>
                          {editCount}
                        </Text>
                      </View>
                    )}
                  </View>
                </Pressable>

                {isActive && !isReadOnlyPages && (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 4, marginTop: 2 }}>
                    <Pressable
                      disabled={busy || th.pageIndex === 0}
                      accessibilityLabel="Move page up"
                      onPress={() => onPageOp(th.pageIndex, "move_up")}
                      style={miniBtn(th.pageIndex === 0)}
                    >
                      <Icon name="ArrowUp" size={11} color={theme.colors.foreground} />
                    </Pressable>
                    <Pressable
                      disabled={busy || th.pageIndex >= pageCount - 1}
                      accessibilityLabel="Move page down"
                      onPress={() => onPageOp(th.pageIndex, "move_down")}
                      style={miniBtn(th.pageIndex >= pageCount - 1)}
                    >
                      <Icon name="ArrowDown" size={11} color={theme.colors.foreground} />
                    </Pressable>
                    <Pressable
                      disabled={busy}
                      accessibilityLabel="Rotate page 90 degrees"
                      onPress={() => onPageOp(th.pageIndex, "rotate_cw")}
                      style={miniBtn(false)}
                    >
                      <Icon name="RotateCw" size={11} color={theme.colors.foreground} />
                    </Pressable>
                    <Pressable
                      disabled={busy}
                      accessibilityLabel="Duplicate page"
                      onPress={() => onPageOp(th.pageIndex, "duplicate")}
                      style={miniBtn(false)}
                    >
                      <Icon name="Copy" size={11} color={theme.colors.foreground} />
                    </Pressable>
                    {pageCount > 1 && (
                      <Pressable
                        disabled={busy}
                        accessibilityLabel="Delete page"
                        onPress={() => onPageOp(th.pageIndex, "delete")}
                        style={miniBtn(false, true)}
                      >
                        <Icon name="Trash2" size={11} color="#dc2626" />
                      </Pressable>
                    )}
                  </View>
                )}
              </View>
            );
          })}
          {pageCount > thumbnails.length && (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, textAlign: "center", paddingVertical: 4 }}>
              Showing first {thumbnails.length} of {pageCount} pages
            </Text>
          )}
        </ScrollView>
      )}
    </View>
  );
}
