import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isSubagentShellActive } from "@t3tools/client-runtime/state/thread-subagents";
import type {
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useParams } from "@tanstack/react-router";
import { DateTime } from "effect";
import { useGT } from "gt-react";
import { BotIcon, ChevronDownIcon, LaptopIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { cn } from "~/lib/utils";
import { Spinner } from "../ui/spinner";

// Title prefix the server gives a local session a cloud agent asked for.
const LOCAL_SESSION_TITLE_PREFIX = "Local: ";

function subagentRank(shell: OrchestrationV2ThreadShell, pending: ReadonlySet<ThreadId>) {
  return isSubagentShellActive(shell) || pending.has(shell.id) ? 1 : 0;
}

/**
 * Depth-first, so each subagent sits right under the one that started it. Siblings put running
 * work first, then the newest, like the thread list.
 */
function orderSubagentTree(
  rootId: ThreadId,
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  pending: ReadonlySet<ThreadId>,
) {
  const byParent = new Map<ThreadId, OrchestrationV2ThreadShell[]>();
  for (const shell of shells) {
    const parentId = shell.lineage.parentThreadId;
    if (parentId === null) continue;
    const siblings = byParent.get(parentId);
    if (siblings) siblings.push(shell);
    else byParent.set(parentId, [shell]);
  }
  for (const siblings of byParent.values()) {
    siblings.sort(
      (left, right) =>
        subagentRank(right, pending) - subagentRank(left, pending) ||
        DateTime.toEpochMillis(right.createdAt) - DateTime.toEpochMillis(left.createdAt),
    );
  }
  const ordered: { shell: OrchestrationV2ThreadShell; depth: number }[] = [];
  const visit = (parentId: ThreadId, depth: number) => {
    for (const shell of byParent.get(parentId) ?? []) {
      ordered.push({ shell, depth });
      visit(shell.id, depth + 1);
    }
  };
  visit(rootId, 0);
  return ordered;
}

export function SidebarSubagentToggle(props: {
  readonly rowKey: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      data-sidebar-action-for={props.rowKey}
      aria-expanded={props.expanded}
      aria-label={props.expanded ? gt`Hide subagents` : gt`Show subagents`}
      onClick={props.onToggle}
      // The row's <li> carries the drag listeners.
      onPointerDown={(event) => event.stopPropagation()}
      className="absolute start-3 top-2.5 z-10 inline-flex size-4 cursor-pointer items-center justify-center rounded-sm text-icon-muted opacity-60 outline-none hover:bg-sidebar-row-hover hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <ChevronDownIcon
        aria-hidden
        className={cn("size-3 transition-transform", !props.expanded && "-rotate-90")}
      />
    </button>
  );
}

export function SidebarSubagentList(props: {
  readonly rowKey: string;
  readonly environmentId: EnvironmentId;
  readonly rootThreadId: ThreadId;
  readonly rootPendingBackgroundTasks: OrchestrationV2ThreadShell["pendingBackgroundTasks"];
  readonly shells: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly onOpen: (event: ReactMouseEvent, threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  // A provider-native child has no run of its own; its parent lists it as pending work while it runs.
  const pendingChildIds = new Set<ThreadId>();
  const pendingTaskLists = [
    props.rootPendingBackgroundTasks,
    ...props.shells.map((shell) => shell.pendingBackgroundTasks),
  ];
  for (const tasks of pendingTaskLists) {
    for (const task of tasks ?? []) {
      if (task.kind === "subagent" && task.childThreadId !== undefined) {
        pendingChildIds.add(task.childThreadId);
      }
    }
  }
  const routeThreadKey = useParams({
    strict: false,
    select: (params) => `${params.environmentId}:${params.threadId}`,
  });
  const rows = orderSubagentTree(props.rootThreadId, props.shells, pendingChildIds);
  return (
    <ul
      aria-label={gt`Subagents`}
      // The row's <li> carries the drag listeners; pressing an item must not drag the row.
      onPointerDown={(event) => event.stopPropagation()}
      className="flex flex-col gap-px pb-1"
    >
      {rows.map(({ shell, depth }) => {
        const current = routeThreadKey === `${props.environmentId}:${shell.id}`;
        const local = shell.title.startsWith(LOCAL_SESSION_TITLE_PREFIX);
        const title = local ? shell.title.slice(LOCAL_SESSION_TITLE_PREFIX.length) : shell.title;
        const Icon = local ? LaptopIcon : BotIcon;
        return (
          <li key={shell.id}>
            <button
              type="button"
              data-sidebar-row={`${props.rowKey}:subagent:${shell.id}`}
              data-sidebar-parent={props.rowKey}
              aria-current={current ? "page" : undefined}
              title={shell.title}
              aria-label={shell.title}
              onClick={(event) => {
                // Selection only covers sidebar rows; a selected subagent would ride along in bulk actions.
                if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                props.onOpen(event, scopeThreadRef(props.environmentId, shell.id));
              }}
              style={{ paddingInlineStart: `calc(var(--spacing) * ${9 + depth * 3})` }}
              className={cn(
                "flex h-7 w-full cursor-pointer items-center gap-2 rounded-md pe-2.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                current
                  ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
                  : "text-secondary-label hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
              )}
            >
              {isSubagentShellActive(shell) || pendingChildIds.has(shell.id) ? (
                <Spinner size="xs" role={undefined} aria-hidden className="shrink-0" />
              ) : (
                <Icon aria-hidden className="size-3 shrink-0 text-icon-muted" />
              )}
              <span className="min-w-0 flex-1 truncate">{title}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
