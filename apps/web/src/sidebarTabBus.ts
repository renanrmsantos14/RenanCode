import type { SidebarTab } from "./uiStateStore";

type SidebarTabSwitch = (tab: SidebarTab) => void;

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
  registered(tab);
  return true;
}
