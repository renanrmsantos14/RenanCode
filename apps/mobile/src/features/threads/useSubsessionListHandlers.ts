import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { useStableCallback } from "../../lib/useStableCallback";
import {
  readThreadShell,
  setSubagentsExpandedChoice,
  setSubsessionsExpandedChoice,
} from "../../state/subsessions";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import type { ThreadListSubagentGroupItem, ThreadListSubsessionsToggleItem } from "./threadList";

/** Handlers for the subsession rows of a thread list; Home and the sidebar share them. */
export function useSubsessionListHandlers(
  onSelectThread: (thread: EnvironmentThreadShell) => void,
) {
  const gt = useGT();
  const setLineage = useAtomCommand(threadEnvironment.setLineage, { reportFailure: false });
  const onToggleSubsessions = useStableCallback((item: ThreadListSubsessionsToggleItem) =>
    setSubsessionsExpandedChoice(
      { environmentId: item.environmentId, threadId: item.threadId },
      !item.expanded,
    ),
  );
  const onToggleSubagents = useStableCallback((item: ThreadListSubagentGroupItem) =>
    setSubagentsExpandedChoice(
      { environmentId: item.environmentId, threadId: item.threadId },
      !item.expanded,
    ),
  );
  const onOpenSubagent = useStableCallback(
    (item: ThreadListSubagentGroupItem, threadId: ThreadListSubagentGroupItem["threadId"]) => {
      const thread = readThreadShell(item.environmentId, threadId);
      if (thread !== undefined) onSelectThread(thread);
    },
  );
  const onDetachSubsession = useStableCallback(async (thread: EnvironmentThreadShell) => {
    const { lineage } = thread;
    const result = await setLineage({
      environmentId: thread.environmentId,
      input: {
        threadId: thread.id,
        parentThreadId: lineage.relationshipToParent === "fork" ? lineage.parentThreadId : null,
        subsession: false,
      },
    });
    if (result._tag === "Failure") {
      Dialog.alert(
        gt`Could not detach thread`,
        gt`The thread could not be detached from its parent.`,
      );
    }
  });
  return { onToggleSubsessions, onToggleSubagents, onOpenSubagent, onDetachSubsession };
}
