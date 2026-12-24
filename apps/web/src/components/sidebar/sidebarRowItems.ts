import type { ClientSettings } from "@t3tools/contracts/settings";
import { msg } from "gt-react";

import type { SidebarRowItemId } from "./sidebarRowLayout";

// Ids are stored in client settings, so never rename one.
export const SIDEBAR_FOLDER_ROW_ITEMS = [
  { id: "pullRequestStatus", label: msg("Pull request status"), twoLineOnly: false },
  { id: "branch", label: msg({ context: "sidebar row detail" })`Branch`, twoLineOnly: true },
  { id: "pullRequest", label: msg("Pull request number"), twoLineOnly: true },
  { id: "agent", label: msg({ context: "sidebar row detail" })`Agent`, twoLineOnly: false },
  { id: "machine", label: msg("Remote machine"), twoLineOnly: false },
] as const;

export type SidebarFolderRowItem = (typeof SIDEBAR_FOLDER_ROW_ITEMS)[number];
export type SidebarFolderRowItemId = SidebarFolderRowItem["id"];
export type SidebarFolderRowVisibility = Readonly<Record<SidebarFolderRowItemId, boolean>>;

/** The thread row layout item each folder row detail turns off. */
export const FOLDER_ROW_ITEM_FOR_LAYOUT_ITEM: Partial<
  Record<SidebarRowItemId, SidebarFolderRowItemId>
> = {
  branch: "branch",
  pullRequest: "pullRequest",
  agents: "agent",
  environment: "machine",
};

type SidebarFolderRowItemSettings = Pick<ClientSettings, "sidebarRowItems">;

/** Every item shows unless turned off. */
export function resolveSidebarFolderRowVisibility(
  settings: SidebarFolderRowItemSettings,
): SidebarFolderRowVisibility {
  return Object.fromEntries(
    SIDEBAR_FOLDER_ROW_ITEMS.map((item) => [item.id, settings.sidebarRowItems[item.id] ?? true]),
  ) as Record<SidebarFolderRowItemId, boolean>;
}

/** Stores only items turned off, so a later item reaches everyone shown. */
export function setSidebarFolderRowItem(
  settings: SidebarFolderRowItemSettings,
  id: SidebarFolderRowItemId,
  visible: boolean,
): ClientSettings["sidebarRowItems"] {
  const { [id]: _previous, ...rest } = settings.sidebarRowItems;
  return visible ? rest : { ...rest, [id]: false };
}
