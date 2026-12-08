import { GlassView, isGlassEffectAPIAvailable } from "expo-glass-effect";
import type { ReactNode, Ref } from "react";
import {
  Platform,
  StyleSheet,
  View,
  type ColorValue,
  type ViewInstance,
  type ViewProps,
  type ViewStyle,
} from "react-native";
import { withUniwind } from "uniwind";

import { MOBILE_SHAPE } from "../../lib/designTokens";
import { cn } from "../../lib/cn";
import {
  useAndroidFloatingTabs,
  useAppearancePreferences,
} from "../../features/settings/appearance/AppearancePreferencesProvider";
import { GlassBackdrop } from "./GlassBackdrop";
import { NativeGlass, useGlassBackdrop } from "./NativeGlass";

const ANDROID_GLASS_SHADOW = [
  { offsetX: 0, offsetY: 4, blurRadius: 22, color: "rgba(0, 0, 0, 0.26)" },
];

// Explicit mappings keep the native glassEffectStyle enum out of style-array conversion.
const ThemedGlassView = withUniwind(GlassView, {
  style: { fromClassName: "className" },
  tintColor: { fromClassName: "tintColorClassName", styleProperty: "accentColor" },
});

interface GlassSurfaceProps extends ViewProps {
  readonly ref?: Ref<ViewInstance>;
  readonly children: ReactNode;
  readonly glassEffectStyle?: "clear" | "regular" | "none";
  // null leaves UIKit's material untinted instead of applying the theme tint.
  readonly tintColor?: ColorValue | null;
  readonly tintColorClassName?: string;
  readonly chrome?: "default" | "none";
  readonly fallbackColor?: ColorValue;
  readonly fallbackClassName?: string;
  // Corner radius for the Android glass when `style` carries an animated radius.
  readonly glassRadius?: number;
  // Android glass material: "panel" for surfaces that hold a list of labels.
  readonly glassVariant?: "regular" | "panel";
}

export function GlassSurface({
  ref,
  children,
  glassEffectStyle = "regular",
  chrome = "default",
  tintColor,
  tintColorClassName,
  fallbackColor,
  fallbackClassName,
  glassRadius,
  glassVariant,
  className,
  style,
  ...props
}: GlassSurfaceProps) {
  const { themeAppearance } = useAppearancePreferences();
  const isDarkMode = themeAppearance === "dark";
  const supportsGlass = Platform.OS === "ios" && isGlassEffectAPIAvailable();
  const glassTarget = useGlassBackdrop();
  const oneUi = useAndroidFloatingTabs();
  const hasShadow = chrome !== "none" && Platform.OS !== "android";
  const surfaceStyle: ViewStyle = {
    borderRadius: MOBILE_SHAPE.glass,
    overflow: "hidden",
    shadowColor: hasShadow ? "#000000" : "transparent",
    shadowOpacity: hasShadow ? (isDarkMode ? 0.22 : 0.08) : 0,
    shadowRadius: hasShadow ? 28 : 0,
    shadowOffset: { width: 0, height: hasShadow ? 14 : 0 },
    elevation: hasShadow ? 12 : 0,
  };

  if (supportsGlass) {
    return (
      <ThemedGlassView
        {...props}
        ref={ref}
        className={cn(
          chrome === "none"
            ? "border-0 border-transparent bg-transparent"
            : "border border-border bg-glass-surface",
          className,
        )}
        glassEffectStyle={glassEffectStyle}
        tintColor={tintColor == null ? undefined : String(tintColor)}
        tintColorClassName={
          tintColorClassName ?? (tintColor === undefined ? "accent-glass-tint" : undefined)
        }
        colorScheme={isDarkMode ? "dark" : "light"}
        style={[surfaceStyle, style]}
      >
        {children}
      </ThemedGlassView>
    );
  }

  if (glassTarget !== null && oneUi) {
    const flatRadius = StyleSheet.flatten(style)?.borderRadius;
    const radius =
      glassRadius ?? (typeof flatRadius === "number" ? flatRadius : MOBILE_SHAPE.glass);
    return (
      <View
        {...props}
        ref={ref}
        className={className}
        style={[
          surfaceStyle,
          { elevation: 0 },
          chrome === "none" ? null : { boxShadow: ANDROID_GLASS_SHADOW },
          style,
        ]}
      >
        <NativeGlass radius={radius} variant={glassVariant} target={glassTarget} />
        {children}
      </View>
    );
  }

  return (
    <View
      {...props}
      ref={ref}
      className={cn(
        chrome === "none" ? "border-0 border-transparent" : "border border-border",
        fallbackClassName,
        className,
      )}
      style={[surfaceStyle, style]}
    >
      <GlassBackdrop fallbackColor={fallbackColor} />
      {children}
    </View>
  );
}
