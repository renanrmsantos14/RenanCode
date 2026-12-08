import { requireNativeView } from "expo";
import { useId } from "react";
import { Platform, processColor, StyleSheet, type ViewProps } from "react-native";
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import {
  androidGlassTier,
  GLASS_DARK_TINT,
  GLASS_LIGHT_TINT,
  glassMaterial,
  type GlassMaterial,
} from "../../lib/glass-material";
import { flattenThemeColor } from "../../lib/mobileTheme";
import {
  GlassBackdropContext,
  useGlassBackdrop,
  type GlassTargetProps,
  type NativeGlassProps,
} from "./NativeGlass.types";

export { GlassBackdropScope, useGlassBackdrop } from "./NativeGlass.types";
export type { GlassTargetId, GlassTargetProps, NativeGlassProps } from "./NativeGlass.types";

interface NativeGlassViewProps extends ViewProps {
  readonly targetKey: string | null;
  readonly cornerRadius: number;
  readonly dark: boolean;
  readonly material: GlassMaterial;
  readonly tintColor: number;
  readonly backdropColor: number;
  readonly fallbackColor: number;
}

const NativeGlassTargetView = requireNativeView<ViewProps & { readonly targetKey: string }>(
  "T3Glass",
  "T3GlassTarget",
);
const NativeGlassView = requireNativeView<NativeGlassViewProps>("T3Glass", "T3Glass");

const tier = androidGlassTier(typeof Platform.Version === "number" ? Platform.Version : 0);

function nativeColor(color: string) {
  const processed = processColor(color);
  return typeof processed === "number" ? processed : 0;
}

export function GlassTarget(props: GlassTargetProps) {
  const ownId = useId();
  return (
    <NativeGlassTargetView
      targetKey={props.targetId ?? ownId}
      collapsable={false}
      importantForAccessibility={props.importantForAccessibility}
      style={props.style}
    >
      {/* Glass can never read a target it sits inside, so descendants get no backdrop. */}
      <GlassBackdropContext value={null}>{props.children}</GlassBackdropContext>
    </NativeGlassTargetView>
  );
}

export function NativeGlass(props: NativeGlassProps) {
  const contextTarget = useGlassBackdrop();
  const target = props.target === undefined ? contextTarget : props.target;
  const { themeAppearance, themeVariables: colors } = useAppearancePreferences();

  const dark = themeAppearance === "dark";
  const variant = props.variant ?? "regular";
  const screen = colors["--color-screen"];
  const tint =
    variant === "accent" ? colors["--color-primary"] : dark ? GLASS_DARK_TINT : GLASS_LIGHT_TINT;

  return (
    <NativeGlassView
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, props.style]}
      targetKey={tier === "solid" ? null : target}
      cornerRadius={props.radius}
      dark={dark}
      material={glassMaterial(dark, variant)}
      tintColor={nativeColor(flattenThemeColor(tint, screen))}
      backdropColor={nativeColor(flattenThemeColor(screen, dark ? "#000000" : "#ffffff"))}
      fallbackColor={nativeColor(colors["--color-glass-fallback"])}
    />
  );
}
