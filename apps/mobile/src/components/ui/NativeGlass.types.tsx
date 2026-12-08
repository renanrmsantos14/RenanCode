import { createContext, use, type ReactNode } from "react";
import type { StyleProp, ViewProps, ViewStyle } from "react-native";

import type { GlassVariant } from "../../lib/glass-material";

/** Names a `GlassTarget`; make one with `useId()` when sibling glass needs to point at it. */
export type GlassTargetId = string;

export interface GlassTargetProps {
  readonly children?: ReactNode;
  readonly style?: StyleProp<ViewStyle>;
  readonly targetId?: GlassTargetId;
  readonly importantForAccessibility?: ViewProps["importantForAccessibility"];
}

export interface NativeGlassProps {
  readonly radius: number;
  readonly variant?: GlassVariant;
  /** Defaults to the nearest `GlassBackdropScope`; `null` forces the solid fallback. */
  readonly target?: GlassTargetId | null;
  readonly style?: StyleProp<ViewStyle>;
}

export const GlassBackdropContext = createContext<GlassTargetId | null>(null);

export function GlassBackdropScope(props: {
  readonly target: GlassTargetId | null;
  readonly children?: ReactNode;
}) {
  return <GlassBackdropContext value={props.target}>{props.children}</GlassBackdropContext>;
}

export function useGlassBackdrop() {
  return use(GlassBackdropContext);
}
