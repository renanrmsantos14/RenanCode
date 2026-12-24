import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { availableChatWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { resolvePromptLinkModelSelection } from "@t3tools/client-runtime/prompt-links";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { getMessages, msg, useGT } from "gt-react";
import { useContext } from "react";

import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import {
  type EnvironmentPresentation,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { environmentPresentations } from "~/state/presentation";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentScope } from "~/state/session";
import { type NewThreadHandler, useNewThreadHandler } from "./useHandleNewThread";

/** New chats start on Sonnet; the composer can still switch the model. */
const CHAT_DEFAULT_MODEL = "claude-sonnet-5-5";
/** Chats answer quickly: Low effort, as claude.ai does. */
const CHAT_DEFAULT_OPTIONS = [{ id: "effort", value: "low" }];

async function reportChatFailure(error: unknown) {
  const m = await getMessages();
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: m(msg("Could not start a chat")),
      description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
    }),
  );
}

type ChatEnvironment = Pick<EnvironmentPresentation, "connection" | "serverConfig"> & {
  readonly environmentId: EnvironmentId;
};

function createChatProjectActions(input: {
  readonly environments: () => Iterable<ChatEnvironment>;
  readonly primaryEnvironmentId: () => EnvironmentId | null;
  readonly providers: (environmentId: EnvironmentId) => ReadonlyArray<ServerProvider>;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly handleNewThread: NewThreadHandler;
}) {
  const offersChat = (environment: ChatEnvironment) =>
    environment.serverConfig?.environment.capabilities.chatThreads === true &&
    availableChatWorkspaceRoot(environment.connection.phase, environment.serverConfig) !== null;

  // The primary (local) environment wins; otherwise the only one that offers chats.
  const chatEnvironmentId = (): EnvironmentId | null => {
    const offering = [...input.environments()].filter(offersChat);
    const primary = input.primaryEnvironmentId();
    return (
      offering.find((entry) => entry.environmentId === primary)?.environmentId ??
      (offering.length === 1 ? (offering[0]?.environmentId ?? null) : null)
    );
  };

  const chatModelSelection = (environmentId: EnvironmentId) =>
    resolvePromptLinkModelSelection(input.providers(environmentId), {
      provider: "claude",
      model: CHAT_DEFAULT_MODEL,
    })?.selection ?? null;

  const openChatProject = async (
    environmentId: EnvironmentId,
  ): Promise<EnvironmentProject | null> => {
    const command = projectEnvironment.openChat;
    const result = await runAtomCommand(
      input.registry,
      command,
      { environmentId, input: {} },
      { label: command.label, reportFailure: false, reportDefect: true },
    );
    if (result._tag === "Success") return result.value;
    if (!isAtomCommandInterrupted(result)) {
      await reportChatFailure(squashAtomCommandFailure(result));
    }
    return null;
  };

  const startChatThread = async (environmentId: EnvironmentId) => {
    const selection = chatModelSelection(environmentId);
    if (selection === null) return;
    const project = await openChatProject(environmentId);
    if (!project) return;
    const opened = await input
      .handleNewThread(scopeProjectRef(project.environmentId, project.id))
      .catch((error: unknown) => reportChatFailure(error).then(() => null));
    if (opened) {
      useComposerDraftStore
        .getState()
        .setModelSelection(
          opened.draftId,
          { ...selection, options: CHAT_DEFAULT_OPTIONS },
          { explicit: true, replaceOptions: true },
        );
    }
  };

  return { chatEnvironmentId, chatModelSelection, openChatProject, startChatThread };
}

export type ChatAvailability =
  | { readonly status: "hidden" }
  | { readonly status: "disabled"; readonly reason: string }
  | { readonly status: "ready"; readonly environmentId: EnvironmentId };

/**
 * "New chat": hidden without server support or permission, disabled with a reason
 * without Claude.
 */
export function useChatProject() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const registry = useContext(RegistryContext);
  const handleNewThread = useNewThreadHandler();
  const actions = createChatProjectActions({
    environments: () => environments,
    primaryEnvironmentId: () => primaryEnvironmentId,
    providers: (environmentId) => providersByEnvironment.get(environmentId) ?? [],
    registry,
    handleNewThread,
  });
  const environmentId = actions.chatEnvironmentId();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const availability: ChatAvailability =
    environmentId === null || !canOperate
      ? { status: "hidden" }
      : actions.chatModelSelection(environmentId) === null
        ? { status: "disabled", reason: gt`Chats need Claude, which is not available here` }
        : { status: "ready", environmentId };
  return { ...actions, availability };
}
