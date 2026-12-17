import { useGT } from "gt-react";
import {
  CodeIcon,
  HistoryIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  SearchIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import {
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useState,
} from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SidebarInput, SidebarMenuButton } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuItemLabel, MenuSeparator } from "../ui/menu";
import { textDirection } from "~/textDirection";
import { useSearchQueryHistoryStore } from "../../searchQueryHistoryStore";
import type { SidebarTab } from "../../uiStateStore";

export interface SidebarThreadHeaderProps {
  onBackdrop: boolean;
  tab: SidebarTab;
  /** Absent when the server offers no chats: no switch, the sidebar is the Code list. */
  onSelectTab?: ((tab: SidebarTab) => void) | undefined;
  chatTabDisabledReason?: string | null | undefined;
  hasProjects: boolean;
  projectScope: ReactNode;
  onNewThread: (event: ReactMouseEvent) => void;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  newThreadInProjectShortcutLabel: string | null | undefined;
  showNewThreadInProjectHint: boolean;
  /**
   * Absent when the server offers no chats; `newChatDisabledReason` greys the button
   * with a tooltip.
   */
  onNewChat?: (() => void) | undefined;
  newChatDisabledReason?: string | null | undefined;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSearchKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  searchResultCount: number;
  activeSearchResultIndex: number;
  onClearSearch: () => void;
}

export function SidebarThreadHeader({
  onBackdrop,
  tab,
  onSelectTab,
  chatTabDisabledReason,
  hasProjects,
  projectScope,
  onNewThread,
  newThreadDisabled,
  newThreadShortcutLabel,
  newThreadInProjectShortcutLabel,
  showNewThreadInProjectHint,
  onNewChat,
  newChatDisabledReason,
  searchInputRef,
  searchQuery,
  onSearchQueryChange,
  onSearchKeyDown,
  isSearching,
  searchResultCount,
  activeSearchResultIndex,
  onClearSearch,
}: SidebarThreadHeaderProps) {
  const gt = useGT();
  const history = useSearchQueryHistoryStore();
  const resultsVisible = isSearching && searchResultCount > 0;
  // Shrinking results can remove the active option; never leave aria-activedescendant pointing at it.
  const activeResultExists = resultsVisible && activeSearchResultIndex < searchResultCount;
  const newThreadLabel = newThreadShortcutLabel
    ? gt`New thread (${{ shortcut: newThreadShortcutLabel }})`
    : gt`New thread`;

  const searchLabel = tab === "chat" ? gt`Search chats` : gt`Search threads`;
  const [searchOpen, setSearchOpen] = useState(false);
  const searchExpanded = searchOpen || isSearching;
  // Wide Code headers keep the field inline; below 18rem, and always on the Chat tab, it folds
  // into the magnifier until opened.
  const chatTab = tab === "chat";
  const collapsedWhenNarrow = !searchExpanded;
  const folded = (narrowClassName: string, chatClassName: string) =>
    collapsedWhenNarrow ? (chatTab ? chatClassName : narrowClassName) : undefined;

  return (
    <div
      className={cn(
        "@container isolate flex min-w-0 flex-1 items-center gap-1 [-webkit-app-region:no-drag] md:ml-[max(var(--sidebar-content-inset),var(--workspace-titlebar-content-left))]",
        onBackdrop && "sidebar-on-backdrop",
      )}
    >
      {onSelectTab ? (
        <SidebarTabSwitch
          className={searchExpanded ? "@max-[18rem]:hidden" : chatTab && "flex-1"}
          stretch={chatTab}
          tab={tab}
          onBackdrop={onBackdrop}
          onSelect={onSelectTab}
          chatDisabledReason={chatTabDisabledReason ?? null}
        />
      ) : null}
      {/* The input stays mounted while folded so the search shortcut can focus it. */}
      <div
        className={cn(
          "flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1.5 text-sm font-medium",
          // Folded on the Chat tab, the magnifier is a plain header icon like its neighbours.
          chatTab && collapsedWhenNarrow
            ? "text-sidebar-muted-foreground"
            : onBackdrop
              ? "sidebar-off-backdrop bg-background text-sidebar-muted-foreground shadow-xs focus-within:text-sidebar-foreground"
              : "bg-sidebar-row-hover/60 text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70",
          folded(
            "@max-[18rem]:ms-auto @max-[18rem]:size-8 @max-[18rem]:flex-none @max-[18rem]:cursor-pointer @max-[18rem]:justify-center @max-[18rem]:bg-transparent @max-[18rem]:p-0 @max-[18rem]:shadow-none @max-[18rem]:hover:bg-transparent",
            "size-8 flex-none cursor-pointer justify-center gap-0 bg-transparent p-0 shadow-none hover:bg-sidebar-row-hover",
          ),
          onBackdrop && folded("@max-[18rem]:sidebar-on-backdrop", "sidebar-on-backdrop"),
        )}
        onClick={() => searchInputRef.current?.focus()}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (searchQuery !== "" || event.currentTarget.contains(next)) return;
          if (next instanceof Element && next.closest("[role=menu]")) return;
          setSearchOpen(false);
        }}
      >
        <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
        <SidebarInput
          ref={searchInputRef}
          nativeInput
          type="search"
          dir={textDirection(searchQuery) ?? "auto"}
          value={searchQuery}
          onChange={(event) => onSearchQueryChange(event.currentTarget.value)}
          onFocus={() => setSearchOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && searchQuery === "") {
              event.preventDefault();
              setSearchOpen(false);
              event.currentTarget.blur();
              return;
            }
            onSearchKeyDown(event);
          }}
          placeholder={gt({ context: "search field placeholder" })`Search`}
          aria-label={searchLabel}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={resultsVisible}
          aria-controls={resultsVisible ? "sidebar-thread-search-results" : undefined}
          aria-activedescendant={
            activeResultExists
              ? `sidebar-thread-search-result-${activeSearchResultIndex}`
              : undefined
          }
          className={cn(
            "min-w-0 flex-1",
            collapsedWhenNarrow &&
              (chatTab ? "w-px flex-none" : "@max-[18rem]:w-px @max-[18rem]:flex-none"),
          )}
        />
        {history.queries.length > 0 ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={gt`Recent searches`}
                  className={cn(
                    collapsedWhenNarrow && (chatTab ? "hidden" : "@max-[18rem]:hidden"),
                  )}
                />
              }
            >
              <HistoryIcon className="size-3" />
            </MenuTrigger>
            <MenuPopup align="end" finalFocus={searchInputRef}>
              {history.queries.map((query) => (
                <MenuItem key={query} onClick={() => onSearchQueryChange(query)}>
                  <MenuItemLabel dir={textDirection(query)}>{query}</MenuItemLabel>
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem
                onClick={() => {
                  onSearchQueryChange("");
                  history.clear();
                }}
              >
                <MenuItemLabel>{gt`Clear search history`}</MenuItemLabel>
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : null}
        {searchExpanded ? (
          <Button
            type="button"
            size="icon-micro"
            variant="ghost-muted"
            className="shrink-0"
            aria-label={tab === "chat" ? gt`Clear chat search` : gt`Clear thread search`}
            onClick={(event) => {
              event.stopPropagation();
              onClearSearch();
              searchInputRef.current?.focus();
            }}
          >
            <XIcon className="size-3" />
          </Button>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {tab === "chat" ? (
          onNewChat ? (
            <SidebarHeaderIconButton
              label={gt`New chat`}
              tooltip={newChatDisabledReason ?? gt`New chat`}
              disabled={newChatDisabledReason != null}
              onClick={onNewChat}
            >
              <MessageSquarePlusIcon />
            </SidebarHeaderIconButton>
          ) : null
        ) : (
          <>
            {hasProjects ? projectScope : null}
            <SidebarHeaderIconButton
              label={gt`New thread`}
              tooltip={
                showNewThreadInProjectHint ? (
                  <span className="flex flex-col gap-0.5">
                    <span>{newThreadLabel}</span>
                    <span className="text-muted-foreground">
                      {newThreadInProjectShortcutLabel
                        ? gt`New thread in current project: Shift+click (${{ shortcut: newThreadInProjectShortcutLabel }})`
                        : gt`New thread in current project: Shift+click`}
                    </span>
                  </span>
                ) : (
                  newThreadLabel
                )
              }
              disabled={newThreadDisabled}
              onClick={onNewThread}
            >
              <SquarePenIcon />
            </SidebarHeaderIconButton>
          </>
        )}
      </div>
    </div>
  );
}

function SidebarTabSwitch({
  className,
  stretch,
  tab,
  onBackdrop,
  onSelect,
  chatDisabledReason,
}: {
  className?: string | false | undefined;
  /** The Chat header gives the switch the row's free width, split evenly between its tabs. */
  stretch: boolean;
  tab: SidebarTab;
  onBackdrop: boolean;
  onSelect: (tab: SidebarTab) => void;
  chatDisabledReason: string | null;
}) {
  const gt = useGT();
  const segments = [
    { id: "chat", label: gt`Chat`, Icon: MessageSquareIcon },
    { id: "code", label: gt`Code`, Icon: CodeIcon },
  ] as const;
  return (
    <div
      role="tablist"
      aria-label={gt`Sidebar view`}
      className={cn(
        "flex h-8 shrink-0 items-center gap-0.5 rounded-lg p-0.5",
        onBackdrop ? "bg-white/20" : "bg-sidebar-row-hover",
        className,
      )}
    >
      {segments.map(({ id, label, Icon }) => {
        const selected = tab === id;
        const disabledReason = id === "chat" ? chatDisabledReason : null;
        return (
          <SharedTooltipTrigger
            key={id}
            render={
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                aria-disabled={disabledReason !== null ? true : undefined}
                onClick={() => {
                  if (disabledReason === null) onSelect(id);
                }}
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  stretch && "flex-1 justify-center",
                  selected
                    ? cn("text-primary shadow-xs", onBackdrop ? "bg-white" : "bg-background")
                    : onBackdrop
                      ? "text-white/85 hover:bg-white/15 hover:text-white"
                      : "text-sidebar-muted-foreground hover:text-sidebar-foreground",
                  disabledReason !== null && "cursor-not-allowed opacity-50",
                )}
              />
            }
            label={disabledReason ?? label}
            side="bottom"
          >
            <Icon className="size-3.5 shrink-0" />
            <span className="@max-[13rem]:hidden">{label}</span>
          </SharedTooltipTrigger>
        );
      })}
    </div>
  );
}

export function SidebarHeaderIconButton({
  label,
  tooltip = label,
  className,
  children,
  ...rest
}: {
  label: string;
  tooltip?: ReactNode;
  className?: string | undefined;
  children?: ReactNode;
} & Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "children" | "className" | "tooltip" | "isActive" | "aria-label"
>) {
  return (
    <SharedTooltipTrigger
      render={
        <SidebarMenuButton
          size="icon"
          type="button"
          aria-label={label}
          {...rest}
          className={cn("relative size-8 shrink-0 not-pointer-fine:overflow-visible", className)}
        />
      }
      label={tooltip}
    >
      {children}
      <span
        aria-hidden
        className="absolute left-1/2 top-1/2 -z-10 size-[max(100%,3.25rem)] -translate-1/2 pointer-fine:hidden"
      />
    </SharedTooltipTrigger>
  );
}
