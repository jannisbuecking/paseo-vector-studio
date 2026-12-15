import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";

export const STANDARD_COLOR_SWATCHES = [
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

export const EXTENDED_PALETTE_SWATCHES = [
  "#111827", "#374151", "#6b7280", "#d1d5db", "#f3f4f6", "#7f1d1d",
  "#b91c1c", "#ef4444", "#f87171", "#fca5a5", "#7c2d12", "#c2410c",
  "#f97316", "#fb923c", "#f59e0b", "#eab308", "#facc15", "#fde047",
  "#14532d", "#15803d", "#22c55e", "#4ade80", "#115e59", "#0d9488",
  "#14b8a6", "#2dd4bf", "#0c4a6e", "#0284c7", "#38bdf8", "#1e3a8a",
  "#1d4ed8", "#60a5fa", "#4c1d95", "#6d28d9", "#a855f7", "#db2777",
] as const;

export function ColorPickerRow({
  activeColor,
  documentColors,
  documentColorsLabel = "Document colors",
  customColors,
  onAddCustomColor,
  onRemoveCustomColor,
  onClearCustomColors,
  theme,
  onSelect,
}: {
  activeColor: string;
  documentColors: readonly string[];
  documentColorsLabel?: string;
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
      {/* Section 1: All colors extracted from the current document / HTML */}
      {documentColors.length > 0 && (
        <View style={{ gap: 4 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
            {documentColorsLabel} ({documentColors.length})
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {documentColors.map((hex) => renderSwatch(hex, "doc"))}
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
