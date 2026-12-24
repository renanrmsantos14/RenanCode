import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { continuationMessagesFromItems } from "@t3tools/client-runtime/state/threadContinuation";
import { resolvePromptLinkModelSelection } from "@t3tools/client-runtime/prompt-links";
import { isChatProject, isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { StackActions, useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { useEnvironmentServerConfig, useProjects, useServerConfigs } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment, environmentThreadDetails } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRemoteConnectionStatus } from "../../state/use-remote-environment-registry";
import {
  createNewTaskDraft,
  updateComposerDraftSettings,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { waitForThreadShell } from "./threadForkNavigation";

/** New chats start on Sonnet with low effort, as fast as claude.ai; the composer can still switch. */
const CHAT_DEFAULT_MODEL = "claude-sonnet-5-5";

/** The Claude model a new chat starts with on this machine; null when Claude is unusable. */
function chatModelSelection(
  config: Pick<ServerConfig, "providers"> | undefined,
): ModelSelection | null {
  return withLowEffort(
    resolvePromptLinkModelSelection(config?.providers ?? [], {
      provider: "claude",
      model: CHAT_DEFAULT_MODEL,
    })?.selection ?? null,
  );
}

function withLowEffort(selection: ModelSelection | null): ModelSelection | null {
  return selection === null ? null : { ...selection, options: [{ id: "effort", value: "low" }] };
}

/** Scoped keys of the Chats projects, so a list can tell chat threads from the rest. */
export function chatProjectKeys(
  projects: ReadonlyArray<EnvironmentProject>,
  configs: ReadonlyMap<EnvironmentId, Pick<ServerConfig, "chatWorkspaceRoot">>,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const project of projects) {
    if (isChatProject(project, configs.get(project.environmentId)?.chatWorkspaceRoot)) {
      keys.add(scopedProjectKey(project.environmentId, project.id));
    }
  }
  return keys;
}

export function isChatThread(thread: EnvironmentThreadShell, keys: ReadonlySet<string>): boolean {
  return keys.has(scopedProjectKey(thread.environmentId, thread.projectId));
}

export function useIsChatProject(project: EnvironmentProject | null): boolean {
  const config = useEnvironmentServerConfig(project?.environmentId ?? null);
  return project !== null && isChatProject(project, config?.chatWorkspaceRoot);
}

/** Whether the thread lives in the Chats project, whose composer offers only Claude. */
export function useIsChatThread(thread: EnvironmentThreadShell | null): boolean {
  const projects = useProjects();
  const configs = useServerConfigs();
  if (thread === null) return false;
  const project = projects.find(
    (entry) => entry.environmentId === thread.environmentId && entry.id === thread.projectId,
  );
  return (
    project !== undefined &&
    isChatProject(project, configs.get(project.environmentId)?.chatWorkspaceRoot)
  );
}

/**
 * The machine a new chat starts on: the one the list is filtered to when it can, else the first
 * connected one that supports chats with Claude usable. Null hides the action (older server,
 * read-only connection, no Claude).
 */
export function useChatStartEnvironment(preferred: EnvironmentId | null): EnvironmentId | null {
  const configs = useServerConfigs();
  const { connectedEnvironments } = useRemoteConnectionStatus();
  const connected = new Set(
    connectedEnvironments
      .filter((environment) => environment.connectionState === "connected")
      .map((environment) => environment.environmentId),
  );
  const capable = (id: EnvironmentId) => {
    const config = configs.get(id);
    return (
      connected.has(id) &&
      config?.environment.capabilities.chatThreads === true &&
      config.chatWorkspaceRoot != null &&
      chatModelSelection(config) !== null
    );
  };
  const environmentId =
    preferred !== null && capable(preferred)
      ? preferred
      : ([...configs.keys()].find(capable) ?? null);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  return canOperate ? environmentId : null;
}

/** Whether any machine offers chats; false hides the Chat · Code switch. */
export function useChatTabSupported(): boolean {
  const configs = useServerConfigs();
  return [...configs.values()].some(
    (config) =>
      config.environment.capabilities.chatThreads === true && config.chatWorkspaceRoot != null,
  );
}

/**
 * The new-thread action of the workspace buttons: starts a chat while Home shows the Chat tab and
 * a machine can, else a normal thread.
 */
export function useStartNewTask() {
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const chatEnvironmentId = useChatStartEnvironment(null);
  const startChat = useStartChat();
  const chatTab =
    AsyncResult.isSuccess(preferences) && preferences.value.threadListFilters?.homeTab === "chat";
  return () => {
    if (chatTab && chatEnvironmentId !== null) void startChat(chatEnvironmentId);
    else startNewTask();
  };
}

/** Opens a Chats draft, with the chat model, on `environmentId`. */
export function useStartChat() {
  const gt = useGT();
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  const configs = useServerConfigs();
  const openChat = useAtomCommand(projectEnvironment.openChat, { reportFailure: false });
  return async (environmentId: EnvironmentId) => {
    const modelSelection = chatModelSelection(configs.get(environmentId));
    if (modelSelection === null) {
      Dialog.alert(gt`Could not start a chat`, gt`Chats need Claude, which is not available here`);
      return;
    }
    const chat = await openChat({ environmentId, input: {} });
    if (chat._tag === "Failure") {
      if (!isAtomCommandInterrupted(chat)) {
        Dialog.alert(
          gt`Could not start a chat`,
          errorDisplayMessage(squashAtomCommandFailure(chat), m) ??
            gt`The folder for chats could not be created.`,
        );
      }
      return;
    }
    try {
      await waitForComposerDraftsLoaded();
    } catch {
      Dialog.alert(gt`Could not start a chat`, gt`Drafts could not be loaded.`);
      return;
    }
    const draftId = createNewTaskDraft({ environmentId, projectId: chat.value.id });
    updateComposerDraftSettings(draftId, { modelSelection });
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          environmentId,
          projectId: chat.value.id,
          title: gt({ context: "draft thread title" })`Chat`,
          draftId,
        },
      },
    });
  };
}

export interface BecomeAgentTarget {
  readonly key: string;
  readonly title: string;
}

/**
 * "Become agent" for a chat thread: the projects of its machine it can move to, and the action
 * that creates a normal thread there with the chat's messages. `null` as the key is No project.
 */
export function useBecomeAgent(thread: EnvironmentThreadShell | null) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  const projects = useProjects();
  const configs = useServerConfigs();
  const openScratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });
  const continueThread = useAtomCommand(threadEnvironment.continueFromOfflineCopy, {
    reportFailure: false,
  });
  const canOperate = useEnvironmentScope(
    thread?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  if (thread === null || !canOperate) return null;
  const config = configs.get(thread.environmentId);
  if (config?.chatWorkspaceRoot == null) return null;
  const chatRoot = config.chatWorkspaceRoot;
  const thisProject = projects.find(
    (project) => project.environmentId === thread.environmentId && project.id === thread.projectId,
  );
  if (!thisProject || !isChatProject(thisProject, chatRoot)) return null;
  const targets = projects
    .filter(
      (project) =>
        project.environmentId === thread.environmentId &&
        project.archivedAt == null &&
        !isChatProject(project, chatRoot) &&
        !isScratchProject(project, config.scratchWorkspaceRoot),
    )
    .map((project) => ({ key: String(project.id), title: project.title }))
    .sort((a, b) => a.title.localeCompare(b.title));

  const fail = (message: string) => Dialog.alert(gt`Could not become an agent`, message);
  const become = async (projectKey: string | null) => {
    const source = scopeThreadRef(thread.environmentId, thread.id);
    // Read at press time: subscribing would re-render the sheet on every streamed token.
    const messages = continuationMessagesFromItems(
      appAtomRegistry.get(environmentThreadDetails.visibleTurnItemsAtom(source)),
    );
    if (messages.length === 0) {
      fail(gt`There is no conversation to continue yet.`);
      return;
    }
    const projectId =
      projectKey === null
        ? await openScratch({ environmentId: thread.environmentId, input: {} }).then((result) => {
            if (result._tag === "Failure") {
              if (!isAtomCommandInterrupted(result)) {
                fail(
                  errorDisplayMessage(squashAtomCommandFailure(result), m) ??
                    gt`The folder for threads without a project could not be created.`,
                );
              }
              return null;
            }
            return result.value.id;
          })
        : (projects.find(
            (project) =>
              project.environmentId === thread.environmentId && String(project.id) === projectKey,
          )?.id ?? null);
    if (projectId === null) return;
    const threadId = ThreadId.make(uuidv4());
    const result = await continueThread({
      environmentId: thread.environmentId,
      input: {
        threadId,
        projectId,
        source: { environmentId: thread.environmentId, threadId: thread.id },
        title: thread.title,
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        messages,
      },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        fail(errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`);
      }
      return;
    }
    await waitForThreadShell(scopeThreadRef(thread.environmentId, threadId));
    // Replaces the settings sheet, so Back from the new thread returns to the chat.
    navigation.dispatch(
      StackActions.replace("Thread", { environmentId: thread.environmentId, threadId }),
    );
  };
  return { targets, become };
}
