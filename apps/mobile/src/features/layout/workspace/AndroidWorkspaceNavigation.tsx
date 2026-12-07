import type { ComponentRef, ReactNode, RefObject } from "react";
import type { View } from "react-native";

export function AndroidWorkspaceNavigation(_props: {
  readonly blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  readonly onNewThread: () => void;
  readonly rail?: boolean;
  readonly floating?: boolean;
  readonly fillWidth?: boolean;
  readonly paneWidth?: number;
  readonly onSelect?: () => void;
  readonly onOverlayChange?: (overlay: boolean) => void;
}) {
  return null;
}

export const ANDROID_WORKSPACE_RAIL_WIDTH = 72;

export function FloatingWorkspaceTabs(_props: {
  readonly blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  readonly fillWidth?: boolean;
  readonly onNewThread: () => void;
  readonly paneWidth?: number;
  readonly onSelect?: () => void;
}) {
  return null;
}

export function GlassBlurTarget(props: {
  readonly target: RefObject<ComponentRef<typeof View> | null> | null;
  readonly children: ReactNode;
}) {
  return props.children;
}
