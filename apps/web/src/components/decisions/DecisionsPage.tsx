import { useAtomValue } from "@effect/atom-react";
import type { DecisionQueueEntry } from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthOrchestrationOperateScope,
  type QuestionPlacement,
  type RuntimeRequestId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { projectScriptCwd } from "@t3tools/shared/projectScripts";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon, MessageCircleQuestion, ShieldQuestionIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { isElectron } from "~/env";
import { useStableCallback } from "~/hooks/useStableCallback";
import { isEditableFocused } from "~/lib/editableFocus";
import { useQuestionPlacementOverrides } from "~/questionAttachments";
import { useProjects, useQuietThreadProjection, useQuietThreadShell } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { decisionQueueAtom, environmentThreadDetails } from "~/state/threads";
import { cn } from "~/lib/utils";

import { ChildApproval } from "../chat/ChildThreadApprovals";
import { QuestionsSidePanel } from "../chat/QuestionsSidePanel";
import { usePendingThreadRequests } from "../chat/usePendingThreadRequests";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Kbd } from "../ui/kbd";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

export function DecisionsPage() {
  const queue = useAtomValue(decisionQueueAtom);
  const projects = useProjects();
  const navigate = useNavigate();
  // The index keeps the place when the selected decision is answered and leaves the queue.
  const [selection, setSelection] = useState<{ requestId: RuntimeRequestId | null; index: number }>(
    { requestId: null, index: 0 },
  );
  const foundIndex = queue.findIndex((entry) => entry.requestId === selection.requestId);
  const selectedIndex =
    foundIndex === -1 ? Math.min(selection.index, queue.length - 1) : foundIndex;
  const selected = queue[selectedIndex] ?? null;
  // Pin what is on screen, so an earlier decision leaving the queue does not swap the one in progress.
  if (selected !== null && selection.requestId !== selected.requestId) {
    setSelection({ requestId: selected.requestId, index: selectedIndex });
  }
  const listRef = useRef<HTMLOListElement>(null);
  const projectOf = (entry: DecisionQueueEntry) =>
    projects.find(
      (project) =>
        project.id === entry.projectId && project.environmentId === entry.thread.environmentId,
    );

  const select = (index: number) => {
    const entry = queue[index];
    if (!entry) return;
    setSelection({ requestId: entry.requestId, index });
    listRef.current?.children[index]?.scrollIntoView({ block: "nearest" });
  };
  const openThread = (thread: ScopedThreadRef) =>
    void navigate({ to: "/$environmentId/$threadId", params: thread });

  const onKeyDown = useStableCallback((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (isEditableFocused(target)) return;
    if (
      target instanceof HTMLElement &&
      target.closest(
        '[role="dialog"], [aria-modal="true"], [role="menu"], [role="combobox"], [data-slot$="popup"]',
      )
    ) {
      return;
    }
    if (event.key === "j" || event.key === "ArrowDown") select(selectedIndex + 1);
    else if (event.key === "k" || event.key === "ArrowUp") select(selectedIndex - 1);
    else if (event.key === "o" && selected) openThread(selected.thread);
    else return;
    event.preventDefault();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- document keydown listener for queue navigation shortcuts
  useEffect(() => {
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onKeyDown]);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <h1 className="truncate text-sm font-medium">
          <T>Decisions</T>
        </h1>
        {queue.length > 0 ? (
          <span className="text-xs text-muted-foreground tabular-nums">{queue.length}</span>
        ) : null}
      </WorkspacePageHeader>
      {selected === null ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MessageCircleQuestion />
            </EmptyMedia>
            <EmptyTitle>
              <T>Nothing waiting on you</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>Questions and approvals from every thread gather here.</T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid min-h-0 flex-1 grid-rows-[auto_1fr] md:grid-cols-[18rem_1fr] md:grid-rows-1">
          <ol
            ref={listRef}
            className="max-h-56 overflow-y-auto border-b border-border p-2 md:max-h-none md:border-e md:border-b-0"
          >
            {queue.map((entry, index) => (
              <li key={entry.requestId}>
                <DecisionRow
                  entry={entry}
                  projectTitle={projectOf(entry)?.title ?? null}
                  selected={index === selectedIndex}
                  onSelect={() => select(index)}
                />
              </li>
            ))}
          </ol>
          <div className="flex min-h-0 flex-col">
            <div className="flex items-center gap-2 border-b border-border px-4 py-2">
              <p className="min-w-0 flex-1 truncate text-sm font-medium">{selected.title}</p>
              <Button size="xs" variant="ghost" onClick={() => openThread(selected.thread)}>
                <ExternalLinkIcon />
                <T>Open thread</T>
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {selected.kind === "approval" ? (
                <DecisionApproval key={selected.requestId} entry={selected} />
              ) : (
                <DecisionQuestion
                  key={selected.requestId}
                  entry={selected}
                  workspaceRoot={projectOf(selected)?.workspaceRoot}
                  onMove={() => openThread(selected.thread)}
                />
              )}
            </div>
            <ShortcutHints kind={selected.kind} />
          </div>
        </div>
      )}
    </SidebarInset>
  );
}

function DecisionRow(props: {
  entry: DecisionQueueEntry;
  projectTitle: string | null;
  selected: boolean;
  onSelect: () => void;
}) {
  const Icon = props.entry.kind === "approval" ? ShieldQuestionIcon : MessageCircleQuestion;
  return (
    <button
      type="button"
      aria-current={props.selected ? "true" : undefined}
      onClick={props.onSelect}
      className={cn(
        "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-accent",
        props.selected && "bg-accent",
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{props.entry.title}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {props.projectTitle}
          {props.projectTitle ? " · " : null}
          <RelativeTime timestamp={props.entry.createdAt} />
        </span>
      </span>
    </button>
  );
}

function DecisionApproval({ entry }: { entry: DecisionQueueEntry }) {
  const approvals =
    useAtomValue(environmentThreadDetails.pendingRequestsAtom(entry.thread))?.approvals ?? [];
  const approval =
    approvals.find((candidate) => candidate.requestId === entry.requestId) ?? approvals[0];
  if (!approval) return <LoadingDecision />;
  return <ChildApproval entry={{ thread: entry.thread, title: entry.title, approval }} />;
}

function DecisionQuestion({
  entry,
  workspaceRoot,
  onMove,
}: {
  entry: DecisionQueueEntry;
  workspaceRoot: string | undefined;
  onMove: () => void;
}) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const projection = useQuietThreadProjection(entry.thread)?.projection ?? null;
  const shell = useQuietThreadShell(entry.thread);
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const promptRef = useRef("");
  const composerRef = useRef(null);
  const requests = usePendingThreadRequests({
    environmentId: entry.thread.environmentId,
    activeThreadId: entry.thread.threadId,
    serverProjection: projection,
    // Attachments need the thread's composer; the side panel hides them without it.
    supportsQuestionAttachments: false,
    composerDraftTarget: entry.thread,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError: (_threadId, error) => {
      if (error)
        toastManager.add({
          type: "error",
          title: gt("Could not send the answer."),
          description: error,
        });
    },
    questionPlacement: "side",
    ignorePlacementOverride: true,
  });
  if (requests.pendingUserInputs.length === 0) return <LoadingDecision />;
  return (
    <QuestionsSidePanel
      environmentId={entry.thread.environmentId}
      threadId={entry.thread.threadId}
      threadRef={entry.thread}
      cwd={
        workspaceRoot === undefined
          ? undefined
          : projectScriptCwd({
              project: { cwd: workspaceRoot },
              worktreePath: shell?.worktreePath ?? null,
            })
      }
      pendingUserInputs={requests.pendingUserInputs}
      supportsQuestionAttachments={false}
      disabled={!canOperate}
      isResponding={requests.activePendingIsResponding}
      respondingRequestIds={requests.respondingRequestIds}
      onToggleOption={requests.onSelectActivePendingUserInputOption}
      onChangeCustomAnswer={requests.onChangeActivePendingUserInputCustomAnswer}
      onAdvance={requests.onAdvanceActivePendingUserInputStable}
      onPrevious={requests.onPreviousActivePendingUserInputQuestion}
      onDismiss={requests.onDismissUserInput}
      onMove={(requestId: RuntimeRequestId, placement: QuestionPlacement) => {
        useQuestionPlacementOverrides.setState({ [requestId]: placement });
        onMove();
      }}
    />
  );
}

function LoadingDecision() {
  return (
    <p className="text-sm text-muted-foreground">
      <T>Loading…</T>
    </p>
  );
}

function ShortcutHints({ kind }: { kind: DecisionQueueEntry["kind"] }) {
  return (
    <p className="hidden flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-4 py-2 text-xs text-muted-foreground md:flex">
      <span>
        <Kbd>J</Kbd> <Kbd>K</Kbd> <T>move</T>
      </span>
      {kind === "user_input" ? (
        <span>
          <Kbd>1–9</Kbd> <T>choose</T> · <Kbd>Enter</Kbd> <T>send</T>
        </span>
      ) : null}
      <span>
        <Kbd>O</Kbd> <T>open thread</T>
      </span>
    </p>
  );
}
