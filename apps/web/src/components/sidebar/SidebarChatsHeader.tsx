import { useGT } from "gt-react";

import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";

export const SIDEBAR_CHATS_ROW_ID = "section:chats";

/** Heads the Chats section at the top of the list; its rows name it as their navigation parent. */
export function SidebarChatsHeader(props: {
  count: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <li className="relative mx-0.5 h-8 list-none" data-thread-selection-safe>
      <CollapsibleSectionHeader
        data-sidebar-row={SIDEBAR_CHATS_ROW_ID}
        data-testid="sidebar-chats-toggle"
        onClick={props.onToggle}
        expanded={props.expanded}
        accessory={<span className="font-normal tabular-nums">{props.count}</span>}
      >
        {gt({ context: "sidebar section" })`Chats`}
      </CollapsibleSectionHeader>
    </li>
  );
}
