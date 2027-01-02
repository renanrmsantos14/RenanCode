import { composerQuestions } from "@t3tools/client-runtime/state/captain";
import { useMessages, msg } from "gt-react";

import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  ProviderApprovalDecision,
  UserInputAttachments,
} from "@t3tools/contracts/providerPolicy";
import type { QuestionPlacement } from "@t3tools/contracts/settings";
import {
  type PendingThreadRequests,
  questionAnswerModel,
  respondFailureMessage,
  seedUserInputDraftAnswers,
  userInputDraftKey,
} from "@t3tools/client-runtime/state/thread-requests";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { matchHtmlVariantOption } from "@t3tools/shared/htmlRender";
import { useRef, useState, type RefObject, type SetStateAction } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerThreadDraftState,
  type DraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  refreshExpiredAttachmentUploads,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { stripInlineContextReferences } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { cloneComposerImageForRetry } from "../ChatView.logic";
import { composerDraftContentChanged } from "./composerSend.logic";
import {
  buildPendingUserInputAnswers,
  derivePendingUserInputProgress,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  carryDisplacedCustomAnswerIntoPrompt,
  withdrawDisplacedCustomAnswerFromPrompt,
  answerContextRecords,
  projectPendingUserInputAnswer,
  threadContextsReferencedByAnswer,
} from "../../pendingUserInput";
import {
  changeQuestionAttachmentPreparation,
  hasActiveVoiceInputForQuestionRequest,
  moveDraftAttachments,
  questionAttachmentDraftId,
  setQuestionAttachmentsAside,
  usePendingUserInputAnswers,
  usePendingUserInputQuestionIndex,
  useQuestionAttachmentPreparation,
  useQuestionPlacementOverrides,
} from "../../questionAttachments";
import {
  derivePendingApprovals,
  derivePendingUserInputs,
  type PendingUserInput,
} from "../../session-logic";
import { readEnvironmentScope } from "../../state/session";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { toastManager } from "../ui/toast";

import type { ChatComposerHandle } from "./ChatComposer";
import { returnPreparingComposerImagesFromThread } from "./preparingComposerImages";
import { notifyIfDraftWorkPending } from "./pendingDraftWork";

function respondFailure(
  result: AtomCommandResult<unknown, unknown>,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  fallback: string,
) {
  const current = appAtomRegistry.get(
    environmentThreadDetails.pendingRequestsAtom({ environmentId, threadId }),
  );
  return respondFailureMessage(result, current, requestId, fallback);
}

const EMPTY_PENDING_USER_INPUT_ANSWERS: Record<string, PendingUserInputDraftAnswer> = {};
const NO_PENDING_REQUESTS = { approvals: [], userInputs: [] } as const;
const NO_PENDING_APPROVALS: ReturnType<typeof derivePendingApprovals> = [];
const NO_PENDING_USER_INPUTS: ReturnType<typeof derivePendingUserInputs> = [];

interface PendingUserInputDraftScope {
  readonly environmentId: EnvironmentId;
  readonly activeThreadId: ThreadId | null;
  readonly activePendingUserInput: PendingUserInput | null;
  readonly supportsQuestionAttachments: boolean;
}

function pendingUserInputDraftKeys(scope: PendingUserInputDraftScope) {
  const { environmentId, activeThreadId, activePendingUserInput } = scope;
  return {
    requestKey: userInputDraftKey(environmentId, activeThreadId, activePendingUserInput?.requestId),
    questionKeys:
      activeThreadId && activePendingUserInput
        ? activePendingUserInput.questions.map((question) =>
            questionAttachmentDraftId(
              environmentId,
              activeThreadId,
              activePendingUserInput.requestId,
              question.id,
            ),
          )
        : [],
  };
}

const selectQuestionComposerDrafts =
  (keys: ReadonlyArray<string>) =>
  (state: { readonly draftsByThreadKey: Record<string, ComposerThreadDraftState> }) =>
    Object.fromEntries(keys.map((key) => [key, state.draftsByThreadKey[key]]));

const selectQuestionUploadsBlocked =
  (
    keys: ReadonlyArray<string>,
    questionComposerDrafts: Record<string, ComposerThreadDraftState | undefined>,
    environmentId: EnvironmentId,
  ) =>
  (state: ReturnType<typeof useAttachmentUploadStore.getState>) =>
    Object.fromEntries(
      keys.map((key) => {
        const draft = questionComposerDrafts[key];
        const attachments = draft ? [...draft.images, ...draft.files] : [];
        return [
          key,
          attachments.some((attachment) => {
            const upload = state.uploadsByImageId[attachment.id];
            return upload?.status !== "ready" || upload.environmentId !== environmentId;
          }),
        ];
      }),
    );

const selectQuestionPreparations =
  (keys: ReadonlyArray<string>) => (state: { readonly counts: Record<string, number> }) =>
    Object.fromEntries(keys.map((key) => [key, state.counts[key] ?? 0]));

function deriveActivePendingDraft(
  scope: PendingUserInputDraftScope,
  storedPendingAnswerDrafts: Record<string, PendingUserInputDraftAnswer>,
  activePendingQuestionIndex: number,
  questionComposerDrafts: Record<string, ComposerThreadDraftState | undefined>,
  questionUploadsBlocked: Record<string, boolean>,
  questionPreparations: Record<string, number>,
) {
  const { environmentId, activeThreadId, activePendingUserInput, supportsQuestionAttachments } =
    scope;
  // Suggested answers are shown until the user edits them; only edits are stored.
  const activePendingAnswerDrafts: Record<string, PendingUserInputDraftAnswer> =
    activePendingUserInput
      ? seedUserInputDraftAnswers(activePendingUserInput.questions, storedPendingAnswerDrafts)
      : storedPendingAnswerDrafts;
  const activePendingDraftAnswers =
    !activePendingUserInput || !activeThreadId
      ? EMPTY_PENDING_USER_INPUT_ANSWERS
      : Object.fromEntries(
          activePendingUserInput.questions.map((question) => {
            const key = questionAttachmentDraftId(
              environmentId,
              activeThreadId,
              activePendingUserInput.requestId,
              question.id,
            );
            const draft = questionComposerDrafts[key];
            const attachments = draft ? [...draft.images, ...draft.files] : [];
            return [
              question.id,
              {
                ...activePendingAnswerDrafts[question.id],
                attachmentCount: attachments.length,
                attachmentsBlocked:
                  (attachments.length > 0 && !supportsQuestionAttachments) ||
                  (questionPreparations[key] ?? 0) > 0 ||
                  questionUploadsBlocked[key] === true,
              },
            ];
          }),
        );
  const activePendingProgress = activePendingUserInput
    ? derivePendingUserInputProgress(
        activePendingUserInput.questions,
        activePendingDraftAnswers,
        activePendingQuestionIndex,
      )
    : null;
  const activePendingResolvedAnswers = activePendingUserInput
    ? buildPendingUserInputAnswers(activePendingUserInput.questions, activePendingDraftAnswers)
    : null;
  return {
    activePendingDraftAnswers,
    activePendingQuestionIndex,
    activePendingProgress,
    activePendingResolvedAnswers,
  };
}

/**
 * The open question's answers, position and progress. These change on every keystroke, so
 * the composer subscribes to them rather than the chat view.
 */
export function usePendingUserInputDraft(scope: PendingUserInputDraftScope) {
  const { requestKey, questionKeys: keys } = pendingUserInputDraftKeys(scope);
  const storedPendingAnswerDrafts = usePendingUserInputAnswers(
    (state) => state[requestKey] ?? EMPTY_PENDING_USER_INPUT_ANSWERS,
  );
  const activePendingQuestionIndex = usePendingUserInputQuestionIndex(
    (state) => state[requestKey] ?? 0,
  );
  const questionComposerDrafts = useComposerDraftStore(
    useShallow(selectQuestionComposerDrafts(keys)),
  );
  const questionUploadsBlocked = useAttachmentUploadStore(
    useShallow(selectQuestionUploadsBlocked(keys, questionComposerDrafts, scope.environmentId)),
  );
  const questionPreparations = useQuestionAttachmentPreparation(
    useShallow(selectQuestionPreparations(keys)),
  );
  return deriveActivePendingDraft(
    scope,
    storedPendingAnswerDrafts,
    activePendingQuestionIndex,
    questionComposerDrafts,
    questionUploadsBlocked,
    questionPreparations,
  );
}

// Request callbacks read drafts when called, so the chat view never subscribes to them.
function readPendingUserInputDraft(scope: PendingUserInputDraftScope) {
  const { requestKey, questionKeys: keys } = pendingUserInputDraftKeys(scope);
  const questionComposerDrafts = selectQuestionComposerDrafts(keys)(
    useComposerDraftStore.getState(),
  );
  return deriveActivePendingDraft(
    scope,
    usePendingUserInputAnswers.getState()[requestKey] ?? EMPTY_PENDING_USER_INPUT_ANSWERS,
    usePendingUserInputQuestionIndex.getState()[requestKey] ?? 0,
    questionComposerDrafts,
    selectQuestionUploadsBlocked(
      keys,
      questionComposerDrafts,
      scope.environmentId,
    )(useAttachmentUploadStore.getState()),
    selectQuestionPreparations(keys)(useQuestionAttachmentPreparation.getState()),
  );
}

function makePendingCustomAnswerSetter(input: {
  readonly activePendingUserInput: PendingUserInput | null;
  readonly activePendingRequestKey: string;
  readonly writePrompt: (prompt: string) => void;
  readonly withdrawRestoredAnswer: (questionId: string, value: string) => void;
  readonly setPendingUserInputAnswersByRequestId: (
    update: SetStateAction<Record<string, Record<string, PendingUserInputDraftAnswer>>>,
  ) => void;
}) {
  return (questionId: string, value: string) => {
    const { activePendingUserInput, activePendingRequestKey } = input;
    if (!activePendingUserInput) {
      return;
    }
    const question = activePendingUserInput.questions.find((entry) => entry.id === questionId);
    if (!question || question.allowCustomAnswer === false) {
      return;
    }
    input.writePrompt(value);
    input.withdrawRestoredAnswer(questionId, value);
    input.setPendingUserInputAnswersByRequestId((existing) => ({
      ...existing,
      [activePendingRequestKey]: {
        ...existing[activePendingRequestKey],
        [questionId]: setPendingUserInputCustomAnswer(
          question,
          existing[activePendingRequestKey]?.[questionId],
          value,
        ),
      },
    }));
    // Resetting selection before rendering can re-enter Lexical with stale skill-token offsets.
  };
}

/** The model the user chose for the thread's next message, which an answer that starts a turn uses. */
export function pickedModel(threadRef: ScopedThreadRef) {
  const draft = useComposerDraftStore.getState().getComposerDraft(threadRef);
  return draft?.modelSelectionExplicit && draft.activeProvider
    ? draft.modelSelectionByProvider[draft.activeProvider]
    : undefined;
}

export function usePendingThreadRequests(input: {
  readonly environmentId: EnvironmentId;
  readonly activeThreadId: ThreadId | null;
  readonly serverProjection: Pick<ThreadStructure, "thread"> | null;
  /** The thread's pending requests, read apart from `serverProjection` so tool calls leave it be. */
  readonly pendingRequests: PendingThreadRequests | null;
  readonly supportsQuestionAttachments: boolean;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly setComposerDraftPrompt: (target: ScopedThreadRef | DraftId, prompt: string) => void;
  readonly promptRef: { current: string };
  readonly composerRef: RefObject<ChatComposerHandle | null>;
  readonly setThreadError: (threadId: ThreadId, error: string | null) => void;
  /** The placement setting; a question moved from its header overrides it. */
  readonly questionPlacement: QuestionPlacement;
  /** The side panel is out of view, so a question moved there earlier comes back too. */
  readonly ignorePlacementOverrides?: boolean;
}) {
  const m = useMessages();
  const {
    environmentId,
    activeThreadId,
    serverProjection,
    pendingRequests: threadPendingRequests,
    supportsQuestionAttachments,
    composerDraftTarget,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError,
    questionPlacement,
    ignorePlacementOverrides = false,
  } = input;
  const respondToThreadApproval = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondToThreadUserInput = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const dismissThreadUserInput = useAtomCommand(threadEnvironment.dismissUserInput, {
    reportFailure: false,
  });
  const userInputResponsesInFlight = useRef(new Set<string>());
  // In the order the text went into the thread draft, which is how a copy is found again.
  const displacedAnswers = useRef<
    Array<{
      readonly draft: string;
      readonly key: string;
      readonly text: string;
      readonly attachmentIds: ReadonlyArray<string>;
    }>
  >([]);
  // This hook outlives a thread switch, and each thread has its own draft.
  const displacedDraftKey =
    typeof composerDraftTarget === "string"
      ? composerDraftTarget
      : `${composerDraftTarget.environmentId}:${composerDraftTarget.threadId}`;
  const [respondingRequestIds, setRespondingRequestIds] = useState<RuntimeRequestId[]>([]);
  const [respondingUserInputRequestIds, setRespondingUserInputRequestIds] = useState<
    RuntimeRequestId[]
  >([]);
  const setPendingUserInputAnswersByRequestId = usePendingUserInputAnswers.setState;
  const setPendingUserInputQuestionIndexByRequestId = usePendingUserInputQuestionIndex.setState;
  const pendingRequests =
    serverProjection !== null &&
    serverProjection.thread.id === activeThreadId &&
    threadPendingRequests !== null
      ? threadPendingRequests
      : NO_PENDING_REQUESTS;
  // The projection changes on every streamed event, so shared empties keep the
  // composer and approval panel from re-rendering while nothing is pending.
  const pendingApprovals =
    pendingRequests.approvals.length === 0
      ? NO_PENDING_APPROVALS
      : derivePendingApprovals(pendingRequests.approvals);
  const openQuestions = serverProjection?.thread.captain
    ? composerQuestions(pendingRequests.userInputs)
    : pendingRequests.userInputs;
  const pendingUserInputs =
    openQuestions.length === 0 ? NO_PENDING_USER_INPUTS : derivePendingUserInputs(openQuestions);
  const activePendingUserInput = pendingUserInputs[0] ?? null;
  const activeQuestionPlacementOverride = useQuestionPlacementOverrides((state) =>
    activePendingUserInput && !ignorePlacementOverrides
      ? state[activePendingUserInput.requestId]
      : undefined,
  );
  // Answered beside the composer, the question must leave the thread draft and its cursor alone.
  const activeQuestionInSidePanel =
    activePendingUserInput !== null &&
    (activeQuestionPlacementOverride ?? questionPlacement) === "side";
  const activePendingRequestKey = userInputDraftKey(
    environmentId,
    activeThreadId,
    activePendingUserInput?.requestId,
  );
  const draftScope = {
    environmentId,
    activeThreadId,
    activePendingUserInput,
    supportsQuestionAttachments,
  };
  const activePendingIsResponding = activePendingUserInput
    ? activePendingUserInput.responseCapability === "not_resumable" ||
      respondingUserInputRequestIds.includes(activePendingUserInput.requestId)
    : false;
  const activePendingApproval = pendingApprovals[0] ?? null;

  const onRespondToApproval = async (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
    feedback?: string,
  ) => {
    if (!activeThreadId || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
      return;
    if (
      pendingApprovals.find((approval) => approval.requestId === requestId)?.responseCapability !==
      "live"
    )
      return;

    setRespondingRequestIds((existing) =>
      existing.includes(requestId) ? existing : [...existing, requestId],
    );
    const result = await respondToThreadApproval({
      environmentId,
      input: {
        threadId: activeThreadId,
        requestId,
        decision,
        ...(feedback === undefined ? {} : { feedback }),
      },
    });
    const failure = respondFailure(
      result,
      environmentId,
      activeThreadId,
      requestId,
      m(msg("Failed to submit approval decision.")),
    );
    if (failure !== null) setThreadError(activeThreadId, failure);
    setRespondingRequestIds((existing) => existing.filter((id) => id !== requestId));
    return result;
  };
  const onRespondToApprovalStable = useStableCallback(onRespondToApproval);

  const onRespondToUserInput = async (
    requestId: RuntimeRequestId,
    answers: Record<string, unknown>,
  ) => {
    if (!activeThreadId || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
      return;
    const pendingInput = pendingUserInputs.find((input) => input.requestId === requestId);
    if (!pendingInput || pendingInput.responseCapability === "not_resumable") return;
    const responseKey = JSON.stringify([environmentId, activeThreadId, requestId]);
    if (userInputResponsesInFlight.current.has(responseKey)) return;
    userInputResponsesInFlight.current.add(responseKey);
    const answerDraftKey = userInputDraftKey(environmentId, activeThreadId, requestId);
    const answerDraftBeforePreparation = usePendingUserInputAnswers.getState()[answerDraftKey];
    setRespondingUserInputRequestIds((existing) =>
      existing.includes(requestId) ? existing : [...existing, requestId],
    );
    const prepareAndRespond = async () => {
      const attachmentsByQuestionId = new Map<string, UserInputAttachments[string]>();
      const providerAnswers = { ...answers };
      const threadDraft = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
      const pick =
        typeof composerDraftTarget === "string" ? undefined : pickedModel(composerDraftTarget);
      const questionDrafts = pendingInput.questions.map((question) => {
        const target = questionAttachmentDraftId(
          environmentId,
          activeThreadId,
          requestId,
          question.id,
        );
        const draft = useComposerDraftStore.getState().getComposerDraft(target);
        return { question, target, draft };
      });
      for (const { question, target, draft } of questionDrafts) {
        if ((useQuestionAttachmentPreparation.getState().counts[target] ?? 0) > 0) return;
        // A skipped optional question has no entry and must not gain an undefined one.
        if (Object.hasOwn(answers, question.id)) {
          providerAnswers[question.id] = projectPendingUserInputAnswer(
            answers[question.id],
            answerContextRecords(draft, threadDraft),
          );
        }
        const attachments = draft ? [...draft.images, ...draft.files] : [];
        if (attachments.length === 0) continue;
        await refreshExpiredAttachmentUploads({
          environmentId,
          images: attachments,
          draftTarget: target,
        });
        if (
          composerDraftContentChanged(
            draft,
            useComposerDraftStore.getState().getComposerDraft(target),
          )
        ) {
          setThreadError(
            activeThreadId,
            m(msg("Answer changed while preparing attachments. Review it and send again.")),
          );
          return;
        }
        const uploaded = getUploadedAttachments({ environmentId, images: attachments });
        if (!uploaded) {
          setThreadError(
            activeThreadId,
            m(msg("Wait for attachments to finish uploading, or remove failed uploads.")),
          );
          return;
        }
        attachmentsByQuestionId.set(question.id, uploaded as UserInputAttachments[string]);
      }
      if (
        usePendingUserInputAnswers.getState()[answerDraftKey] !== answerDraftBeforePreparation ||
        questionDrafts.some(
          ({ target, draft }) =>
            (useQuestionAttachmentPreparation.getState().counts[target] ?? 0) > 0 ||
            composerDraftContentChanged(
              draft,
              useComposerDraftStore.getState().getComposerDraft(target),
            ),
        )
      ) {
        setThreadError(
          activeThreadId,
          m(msg("Answer changed while preparing attachments. Review it and send again.")),
        );
        return;
      }
      if (questionDrafts.some(({ target }) => notifyIfDraftWorkPending(target, m))) return;
      const result = await respondToThreadUserInput({
        environmentId,
        input: {
          threadId: activeThreadId,
          requestId,
          answers: providerAnswers,
          ...questionAnswerModel(pendingInput, serverProjection?.thread.modelSelection, pick),
          ...(attachmentsByQuestionId.size > 0
            ? { attachmentsByQuestionId: Object.fromEntries(attachmentsByQuestionId) }
            : {}),
        },
      });
      const failure = respondFailure(
        result,
        environmentId,
        activeThreadId,
        requestId,
        m(msg("Failed to submit user input.")),
      );
      if (failure !== null) setThreadError(activeThreadId, failure);
      return result;
    };
    return prepareAndRespond().finally(() => {
      userInputResponsesInFlight.current.delete(responseKey);
      setRespondingUserInputRequestIds((existing) => existing.filter((id) => id !== requestId));
    });
  };

  const onDismissUserInput = async (requestId: RuntimeRequestId) => {
    if (!activeThreadId) return;

    setRespondingUserInputRequestIds((existing) =>
      existing.includes(requestId) ? existing : [...existing, requestId],
    );
    const result = await dismissThreadUserInput({
      environmentId,
      input: { threadId: activeThreadId, requestId },
    });
    const failure = respondFailure(
      result,
      environmentId,
      activeThreadId,
      requestId,
      m(msg("Failed to dismiss the question.")),
    );
    if (failure !== null) setThreadError(activeThreadId, failure);
    setRespondingUserInputRequestIds((existing) => existing.filter((id) => id !== requestId));
    return result;
  };
  const onDismissUserInputStable = useStableCallback(onDismissUserInput);

  const setActivePendingUserInputQuestionIndex = (nextQuestionIndex: number) => {
    if (!activePendingUserInput) {
      return;
    }
    setPendingUserInputQuestionIndexByRequestId((existing) => ({
      ...existing,
      [activePendingRequestKey]: nextQuestionIndex,
    }));
  };

  const onSelectActivePendingUserInputOption = (questionId: string, optionValue: string) => {
    if (!activePendingUserInput) {
      return false;
    }
    // The option replaces the custom answer. Anything typed there is the user's text, so it
    // goes back to the thread draft instead of vanishing, with what was attached to it.
    const displacedAnswer = activeQuestionInSidePanel
      ? undefined
      : readPendingUserInputDraft(draftScope).activePendingDraftAnswers[questionId]?.customAnswer;
    const currentPrompt =
      useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)?.prompt ?? "";
    const nextPrompt = carryDisplacedCustomAnswerIntoPrompt(currentPrompt, displacedAnswer);
    const questionTarget = activeThreadId
      ? questionAttachmentDraftId(
          environmentId,
          activeThreadId,
          activePendingUserInput.requestId,
          questionId,
        )
      : null;
    // The answer can be attachments alone, so they leave the question with or without text.
    // Without room for them the option is not taken: they would be sent with it.
    const attachmentIds =
      activeThreadId && questionTarget
        ? setQuestionAttachmentsAside(questionTarget, composerDraftTarget, {
            environmentId,
            threadId: activeThreadId,
          })
        : [];
    if (attachmentIds === null) {
      toastManager.add({
        type: "error",
        title: m(msg("The attachment limit has been reached.")),
        data: { threadRef: activeThreadId ? { environmentId, threadId: activeThreadId } : null },
      });
      return false;
    }
    if (nextPrompt !== currentPrompt) {
      setComposerDraftPrompt(composerDraftTarget, nextPrompt);
      displacedAnswers.current.push({
        draft: displacedDraftKey,
        key: `${activePendingRequestKey}:${questionId}`,
        text: displacedAnswer ?? "",
        attachmentIds,
      });
      toastManager.add({
        type: "info",
        title: m(msg("Your typed text was set aside")),
        description: m(msg("It will be back in the composer once the question is answered.")),
        data: { threadRef: activeThreadId ? { environmentId, threadId: activeThreadId } : null },
      });
      if (questionTarget) {
        const store = useComposerDraftStore.getState();
        store.addThreadContexts(
          composerDraftTarget,
          threadContextsReferencedByAnswer(
            displacedAnswer ?? "",
            store.getComposerDraft(questionTarget)?.threadContexts ?? [],
          ),
          { appendReference: false },
        );
      }
    }
    setPendingUserInputAnswersByRequestId((existing) => {
      const question = activePendingUserInput.questions.find((entry) => entry.id === questionId);
      if (!question) {
        return existing;
      }

      return {
        ...existing,
        [activePendingRequestKey]: {
          ...existing[activePendingRequestKey],
          [questionId]: togglePendingUserInputOptionSelection(
            question,
            existing[activePendingRequestKey]?.[questionId],
            optionValue,
          ),
        },
      };
    });
    if (activeQuestionInSidePanel) return true;
    promptRef.current = "";
    composerRef.current?.resetCursorState({ cursor: 0 });
    return true;
  };
  const onSelectActivePendingUserInputOptionStable = useStableCallback(
    onSelectActivePendingUserInputOption,
  );

  const writePrompt = useStableCallback((prompt: string) => {
    if (!activeQuestionInSidePanel) promptRef.current = prompt;
  });
  // Undo can put set-aside text back into the answer; left in the draft too, it is sent twice.
  const withdrawRestoredAnswer = useStableCallback((questionId: string, value: string) => {
    const key = `${activePendingRequestKey}:${questionId}`;
    const entries = displacedAnswers.current;
    const index = entries.findLastIndex(
      (entry) =>
        entry.draft === displacedDraftKey &&
        entry.key === key &&
        entry.text.trim() === value.trim(),
    );
    const displaced = entries[index];
    if (displaced === undefined) return;
    const later = entries
      .slice(index + 1)
      .filter((entry) => entry.draft === displaced.draft)
      .map((entry) => entry.text);
    displacedAnswers.current = entries.filter((entry) => entry !== displaced);
    const currentPrompt =
      useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)?.prompt ?? "";
    const nextPrompt = withdrawDisplacedCustomAnswerFromPrompt(
      currentPrompt,
      displaced.text,
      later,
    );
    if (nextPrompt !== currentPrompt) setComposerDraftPrompt(composerDraftTarget, nextPrompt);
    if (activeThreadId && activePendingUserInput && displaced.attachmentIds.length > 0) {
      const questionTarget = questionAttachmentDraftId(
        environmentId,
        activeThreadId,
        activePendingUserInput.requestId,
        questionId,
      );
      const ids = new Set(displaced.attachmentIds);
      const moved = moveDraftAttachments(composerDraftTarget, questionTarget, ids);
      for (const id of moved) ids.delete(id);
      // Images set aside while preparing finish, or are still preparing, in the thread draft.
      if (ids.size > 0) {
        const thread = { environmentId, threadId: activeThreadId };
        for (const id of moveDraftAttachments(thread, questionTarget, ids)) ids.delete(id);
        const preparing = returnPreparingComposerImagesFromThread(thread, questionTarget, ids);
        changeQuestionAttachmentPreparation(questionTarget, preparing.length);
      }
    }
  });
  const onChangeActivePendingUserInputCustomAnswer = makePendingCustomAnswerSetter({
    activePendingUserInput,
    activePendingRequestKey,
    writePrompt,
    withdrawRestoredAnswer,
    setPendingUserInputAnswersByRequestId,
  });

  const onAdvanceActivePendingUserInput = () => {
    if (!activePendingUserInput || activePendingUserInput.responseCapability === "not_resumable") {
      return;
    }
    const { activePendingProgress, activePendingResolvedAnswers } =
      readPendingUserInputDraft(draftScope);
    if (!activePendingProgress) return;
    if (
      activeThreadId &&
      activePendingProgress.activeQuestion &&
      notifyIfDraftWorkPending(
        questionAttachmentDraftId(
          environmentId,
          activeThreadId,
          activePendingUserInput.requestId,
          activePendingProgress.activeQuestion.id,
        ),
        m,
      )
    ) {
      return;
    }
    if (activePendingProgress.isLastQuestion) {
      if (
        activeThreadId &&
        hasActiveVoiceInputForQuestionRequest(
          environmentId,
          activeThreadId,
          activePendingUserInput.requestId,
          activePendingUserInput.questions,
        )
      ) {
        return;
      }
      if (activePendingResolvedAnswers) {
        void onRespondToUserInput(activePendingUserInput.requestId, activePendingResolvedAnswers);
      }
      return;
    }
    if (!activePendingProgress.canAdvance) return;
    setActivePendingUserInputQuestionIndex(activePendingProgress.questionIndex + 1);
  };
  const onAdvanceActivePendingUserInputStable = useStableCallback(onAdvanceActivePendingUserInput);

  /**
   * Answers the side-panel question with what was sent from the composer. Images and files move
   * into the answer, which advances once their uploads settle.
   */
  const onAnswerSidePanelQuestionFromComposer = (answer: {
    readonly text: string;
    readonly images: ReadonlyArray<ComposerImageAttachment>;
    readonly files: ReadonlyArray<ComposerFileAttachment>;
  }): "answered" | "choice-only" | "attachments-unsupported" | "no-question" => {
    if (
      !activeQuestionInSidePanel ||
      !activePendingUserInput ||
      !activeThreadId ||
      activePendingUserInput.responseCapability === "not_resumable"
    ) {
      return "no-question";
    }
    const question = readPendingUserInputDraft(draftScope).activePendingProgress?.activeQuestion;
    if (!question) return "no-question";
    if (question.allowCustomAnswer === false) return "choice-only";
    const attachments = [...answer.images, ...answer.files];
    if (attachments.length > 0 && !supportsQuestionAttachments) return "attachments-unsupported";
    const requestId = activePendingUserInput.requestId;
    if (attachments.length > 0) {
      const draftTarget = questionAttachmentDraftId(
        environmentId,
        activeThreadId,
        requestId,
        question.id,
      );
      const store = useComposerDraftStore.getState();
      // Same ids keep the uploads the composer already started; the composer revokes its previews.
      store.addImages(draftTarget, answer.images.map(cloneComposerImageForRetry));
      store.addFiles(draftTarget, [...answer.files], { appendReference: false });
      for (const attachment of attachments) {
        startAttachmentUpload({ environmentId, image: attachment, draftTarget });
      }
    }
    // A composer file also sits in the prompt as an inline link; it travels as an attachment instead.
    const text = stripInlineContextReferences(answer.text).trim();
    if (text) onChangeActivePendingUserInputCustomAnswer(question.id, text);
    if (attachments.length === 0) {
      onAdvanceActivePendingUserInput();
      return "answered";
    }
    void awaitAttachmentUploads(attachments.map((attachment) => attachment.id)).then(() =>
      advanceIfStillOn(requestId, question.id),
    );
    return "answered";
  };
  const advanceIfStillOn = useStableCallback((requestId: RuntimeRequestId, questionId: string) => {
    if (activePendingUserInput?.requestId !== requestId) return;
    const { activePendingProgress } = readPendingUserInputDraft(draftScope);
    if (activePendingProgress?.activeQuestion?.id !== questionId) return;
    onAdvanceActivePendingUserInput();
  });
  const onAnswerSidePanelQuestionFromComposerStable = useStableCallback(
    onAnswerSidePanelQuestionFromComposer,
  );

  /** Answers the open question with a mockup variant when one option names it; false leaves it to the composer. */
  const onChooseHtmlVariant = (index: number, label: string) => {
    if (!activePendingUserInput || activePendingUserInput.responseCapability === "not_resumable") {
      return false;
    }
    const { activePendingProgress } = readPendingUserInputDraft(draftScope);
    const question = activePendingProgress?.activeQuestion;
    if (!activePendingProgress || !question) return false;
    const option = question.options[matchHtmlVariantOption(question.options, index, label)];
    if (!option) return false;
    const optionValue = option.value ?? option.label;
    if (!activePendingProgress.selectedOptionValues.includes(optionValue)) {
      onSelectActivePendingUserInputOption(question.id, optionValue);
    }
    if (!question.multiSelect) onAdvanceActivePendingUserInput();
    return true;
  };
  const onChooseHtmlVariantStable = useStableCallback(onChooseHtmlVariant);

  const onPreviousActivePendingUserInputQuestion = () => {
    const { activePendingProgress } = readPendingUserInputDraft(draftScope);
    if (!activePendingProgress) {
      return;
    }
    setActivePendingUserInputQuestionIndex(Math.max(activePendingProgress.questionIndex - 1, 0));
  };
  const onPreviousActivePendingUserInputQuestionStable = useStableCallback(
    onPreviousActivePendingUserInputQuestion,
  );

  return {
    pendingApprovals,
    pendingUserInputs,
    activePendingApproval,
    activePendingUserInput,
    activePendingIsResponding,
    activeQuestionInSidePanel,
    respondingRequestIds,
    onRespondToApproval: onRespondToApprovalStable,
    onDismissUserInput: onDismissUserInputStable,
    onSelectActivePendingUserInputOption: onSelectActivePendingUserInputOptionStable,
    onChangeActivePendingUserInputCustomAnswer,
    onAdvanceActivePendingUserInput,
    onAdvanceActivePendingUserInputStable,
    onPreviousActivePendingUserInputQuestion: onPreviousActivePendingUserInputQuestionStable,
    onChooseHtmlVariant: onChooseHtmlVariantStable,
    onAnswerSidePanelQuestionFromComposer: onAnswerSidePanelQuestionFromComposerStable,
  };
}
