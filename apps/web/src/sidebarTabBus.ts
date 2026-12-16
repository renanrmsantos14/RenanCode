import type { SidebarTab } from "./uiStateStore";

/** Returns false when the tab cannot open, so a shortcut falls through. */
type SidebarTabSwitch = (tab: SidebarTab) => boolean;

let registered: SidebarTabSwitch | null = null;

/** The sidebar owns the threads a tab can reopen, so it registers the switch for shortcuts and the palette. */
export function registerSidebarTabSwitch(handler: SidebarTabSwitch): () => void {
  registered = handler;
  return () => {
    if (registered === handler) registered = null;
  };
}

export function requestSidebarTab(tab: SidebarTab): boolean {
  if (registered === null) return false;
  return registered(tab);
}
