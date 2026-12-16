import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  pendingSubagentIds,
  subsessionIsLive,
  subsessionsOpenThemselves,
} from "@t3tools/client-runtime/state/subsessions";
import { isSubagentShellActive } from "@t3tools/client-runtime/state/thread-subagents";
import { useMemo } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { useListedUnderParent, useSubsessionParents } from "../../state/subsessions";
import type { ThreadListSubsessionBlock } from "./threadList";

const NO_THREAD_KEYS: ReadonlySet<string> = new Set();
const NO_BLOCKS: ReadonlyMap<string, ThreadListSubsessionBlock> = new Map();

/**
 * Takes nested subsessions out of the root list and describes what each parent shows under its
 * row. Servers without the `subsessions` capability list nothing as nested, so the list stays
 * flat; a search lists matches flat as well.
 */
export function useSubsessionBlocks(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly nestingEnabled: boolean;
  readonly selectedThreadKey: string | null;
}) {
  const { threads, nestingEnabled, selectedThreadKey } = input;
  const listedUnderParent = useListedUnderParent();
  const underParent = nestingEnabled ? listedUnderParent : NO_THREAD_KEYS;
  const rootThreads = useMemo(
    () =>
      underParent.size === 0
        ? threads
        : threads.filter(
            (thread) =>
              !underParent.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id })),
          ),
    [threads, underParent],
  );
  // Only the parents that own a nested subsession are read, so ordinary rows subscribe to nothing.
  const joinedParentKeys = useMemo(() => {
    if (underParent.size === 0) return "";
    const parents = new Set<string>();
    for (const thread of threads) {
      const parentId = thread.lineage.parentThreadId;
      if (parentId === null) continue;
      const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
      if (!underParent.has(key)) continue;
      const parentKey = threadKey({ environmentId: thread.environmentId, threadId: parentId });
      if (!underParent.has(parentKey)) parents.add(parentKey);
    }
    return [...parents].sort().join("\n");
  }, [threads, underParent]);
  const parents = useSubsessionParents(joinedParentKeys);
  const subsessions = useMemo(() => {
    if (parents.size === 0) return NO_BLOCKS;
    const byKey = new Map(
      threads.map((thread) => [scopedThreadKey(thread.environmentId, thread.id), thread] as const),
    );
    const openThreadId =
      selectedThreadKey === null ? null : (byKey.get(selectedThreadKey)?.id ?? null);
    const blocks = new Map<string, ThreadListSubsessionBlock>();
    for (const [key, state] of parents) {
      const ref = parseThreadKey(key);
      const parent = byKey.get(scopedThreadKey(ref.environmentId, ref.threadId));
      if (parent === undefined) continue;
      const rows = state.rows.flatMap((row) => {
        const thread = byKey.get(scopedThreadKey(ref.environmentId, row.thread.id));
        return thread === undefined ? [] : [{ thread, depth: row.depth }];
      });
      if (rows.length === 0) continue;
      const pending = pendingSubagentIds(parent.pendingBackgroundTasks, state.subagents);
      const runningSubagents = state.subagents.filter(
        (shell) => isSubagentShellActive(shell) || pending.has(shell.id),
      ).length;
      blocks.set(scopedThreadKey(ref.environmentId, ref.threadId), {
        rows,
        subagents: state.subagents,
        runningSubsessions: state.rows.filter(({ thread }) => subsessionIsLive(thread)).length,
        runningSubagents,
        expanded: state.subsessionsChoice ?? subsessionsOpenThemselves(state.rows, openThreadId),
        subagentsExpanded: state.subagentsChoice ?? runningSubagents > 0,
      });
    }
    return blocks;
  }, [parents, threads, selectedThreadKey]);
  return { rootThreads, subsessions };
}
