import { View } from "react-native";
import type { GlassTargetProps, NativeGlassProps } from "./NativeGlass.types";

export { GlassBackdropScope, useGlassBackdrop } from "./NativeGlass.types";
export type { GlassTargetId, GlassTargetProps, NativeGlassProps } from "./NativeGlass.types";

export function GlassTarget(props: GlassTargetProps) {
  return (
    <View importantForAccessibility={props.importantForAccessibility} style={props.style}>
      {props.children}
    </View>
  );
}

export function NativeGlass(_props: NativeGlassProps) {
  return null;
}
