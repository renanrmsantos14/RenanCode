import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { isChatThread } from "../threads/chatMode";

/** The threads one Chat · Code tab lists: chats on Chat, everything else on Code. */
export function threadsForHomeTab<T extends EnvironmentThreadShell>(
  threads: ReadonlyArray<T>,
  chatKeys: ReadonlySet<string>,
  chatTab: boolean,
): ReadonlyArray<T> {
  if (!chatTab && chatKeys.size === 0) return threads;
  return threads.filter((thread) => isChatThread(thread, chatKeys) === chatTab);
}
