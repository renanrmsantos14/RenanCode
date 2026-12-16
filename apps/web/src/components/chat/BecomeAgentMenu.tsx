import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isChatProject } from "@t3tools/client-runtime/state/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { buildContinuationMessages } from "@t3tools/client-runtime/state/threadContinuation";
import {
  AuthOrchestrationOperateScope,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BotIcon } from "lucide-react";
import { useState } from "react";

import { useScratchProject } from "~/hooks/useScratchProject";
import { newThreadId } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { cachedThreadReader, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useEnvironments } from "~/state/environments";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";

/**
 * Turns a chat into a normal agent thread: the conversation is copied into a new thread in the
 * chosen project (or No project). The chat itself stays where it is.
 */
export function BecomeAgentMenu(props: { readonly threadRef: ScopedThreadRef }) {
  const { threadRef } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const projects = useProjects();
  const { environments } = useEnvironments();
  const { openScratchProject, scratchWorkspaceRootFor } = useScratchProject();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const readCachedThread = useAtomCommand(cachedThreadReader, { reportFailure: false });
  const continueThread = useAtomCommand(threadEnvironment.continueFromOfflineCopy, {
    reportFailure: false,
  });
  const [running, setRunning] = useState(false);

  if (!canOperate) return null;

  const chatRoot = environments.find((entry) => entry.environmentId === threadRef.environmentId)
    ?.serverConfig?.chatWorkspaceRoot;
  const candidates = projects.filter(
    (project) =>
      project.environmentId === threadRef.environmentId &&
      project.archivedAt == null &&
      !project.isScratch &&
      !isChatProject(project, chatRoot ?? null),
  );

  const fail = (description: string) =>
    toastManager.add({ type: "error", title: gt`Could not become an agent`, description });

  const become = async (target: ProjectId | "scratch") => {
    if (running) return;
    setRunning(true);
    try {
      let projectId: ProjectId;
      if (target === "scratch") {
        const scratch = await openScratchProject(threadRef.environmentId);
        if (scratch === null) return;
        projectId = scratch.id;
      } else {
        projectId = target;
      }
      const cached = await readCachedThread(threadRef);
      if (cached._tag !== "Success" || cached.value === null) {
        fail(gt`No saved copy of this chat on this device.`);
        return;
      }
      const thread = cached.value.thread;
      const newId = newThreadId();
      const result = await continueThread({
        environmentId: threadRef.environmentId,
        input: {
          threadId: newId,
          projectId,
          source: { environmentId: threadRef.environmentId, threadId: threadRef.threadId },
          title: thread.title,
          modelSelection: thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          branch: null,
          worktreePath: null,
          messages: buildContinuationMessages(cached.value),
        },
      });
      if (result._tag !== "Success") {
        const error = squashAtomCommandFailure(result);
        fail(error instanceof Error ? error.message : gt`Could not continue the thread.`);
        return;
      }
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(threadRef.environmentId, newId)),
      });
    } finally {
      setRunning(false);
    }
  };

  return (
    <Menu>
      <MenuTrigger
        render={<Button size="xs" variant="outline" disabled={running} />}
        aria-label={gt`Become agent`}
      >
        <BotIcon className="size-3.5" />
        {gt`Become agent`}
      </MenuTrigger>
      <MenuPopup align="end">
        {candidates.map((project) => (
          <MenuItem key={project.id} onClick={() => void become(project.id)}>
            <MenuItemLabel>{project.title}</MenuItemLabel>
          </MenuItem>
        ))}
        {candidates.length > 0 && scratchWorkspaceRootFor(threadRef.environmentId) !== null ? (
          <MenuSeparator />
        ) : null}
        {scratchWorkspaceRootFor(threadRef.environmentId) !== null ? (
          <MenuItem onClick={() => void become("scratch")}>
            <MenuItemLabel>{gt`No project`}</MenuItemLabel>
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
