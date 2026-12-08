import type { ReactNode } from "react";
import type { GlassTargetId } from "../../../components/ui/NativeGlass";

export function AndroidWorkspaceNavigation(_props: {
  readonly blurTarget?: GlassTargetId;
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
  readonly blurTarget?: GlassTargetId;
  readonly fillWidth?: boolean;
  readonly onNewThread: () => void;
  readonly paneWidth?: number;
  readonly onSelect?: () => void;
}) {
  return null;
}

export function GlassBlurTarget(props: {
  readonly target: GlassTargetId | null;
  readonly children: ReactNode;
}) {
  return props.children;
}
