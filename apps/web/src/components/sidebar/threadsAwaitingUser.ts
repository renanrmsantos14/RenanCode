import { minuteTick } from "@t3tools/client-runtime/clock";
import { dedupeClaudeCloudThreads } from "@t3tools/client-runtime/state/claudeCloud";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import * as Atom from "effect/reactivity/Atom";

import { environmentSummaries } from "../../state/presentation";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { environmentThreadShells } from "../../state/threads";

// Its own atom: subscribing in the count would resubscribe while the clock notifies.
const nowMinuteAtom = Atom.make((get) => {
  get.addFinalizer(minuteTick.subscribe(() => get.setSelf(minuteTick.getSnapshot())));
  return minuteTick.getSnapshot();
});

/** Only the number, so its reader re-renders when it changes and not on every thread update. */
export const threadsAwaitingUserCountAtom = Atom.make((get) => {
  // A snooze ends by time alone, without a thread update.
  get(nowMinuteAtom);
  const now = new Date().toISOString();
  // Before the visibility filter, as in the sidebar: the winning copy decides for all of them.
  const threads = dedupeClaudeCloudThreads(
    get(environmentThreadShells.quietThreadShellsAtom),
    get(primaryEnvironmentIdAtom),
    { connected: new Set(get(environmentSummaries.connectedEnvironmentIdsAtom)) },
  );
  return filterVisibleThreadListThreads(threads, {
    delegatedUnderParent: get(environmentThreadShells.delegatedUnderParentAtom),
  }).filter((thread) => {
    const status = resolveThreadListStatus(thread);
    return (
      (status === "approval" || status === "input" || status === "request") &&
      thread.settledOverride !== "settled" &&
      !effectiveSnoozed(thread, { now })
    );
  }).length;
}).pipe(Atom.withLabel("web-threads-awaiting-user-count"));
