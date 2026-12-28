import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ClaudeCloudLocalSessionMachineState } from "@t3tools/contracts/claudeCloud";
import type {
  OrchestrationV2LocalSessionPlatform,
  OrchestrationV2LocalSessionProgress,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { T, msg, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, LockIcon, MonitorIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";

import { claudeCloudEnvironment } from "~/state/claudeCloud";
import { useLinkedThreadOpener } from "~/state/linkedThreadView";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { WorkLogRow } from "./WorkLog";

type LocalSessionRequestItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "local_session_request" }
>;

const TITLE = msg("Run a local session?");

const WAITING_FOR_PLATFORM: Record<OrchestrationV2LocalSessionPlatform, string> = {
  // Only machines with a project for this repo mirror the session, so only they can claim it.
  windows: msg(
    "Waiting for a Windows machine with this project. Add the project there and it starts on its own.",
  ),
  darwin: msg(
    "Waiting for a Mac with this project. Add the project there and it starts on its own.",
  ),
  linux: msg(
    "Waiting for a Linux machine with this project. Add the project there and it starts on its own.",
  ),
};

const NO_LINKED_MACHINE: Record<OrchestrationV2LocalSessionPlatform, string> = {
  windows: msg("No linked Windows machine. Link one in Settings."),
  darwin: msg("No linked Mac. Link one in Settings."),
  linux: msg("No linked Linux machine. Link one in Settings."),
};

const MACHINE_STATE: Record<ClaudeCloudLocalSessionMachineState, string> = {
  offline: msg("Offline, system not checked"),
  missing_project: msg("Missing this project"),
  provider_signed_out: msg("Claude is not signed in there"),
  ready: msg("Ready, it will start on its own"),
};

type MachineDiagnosis =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string | null }
  | {
      readonly status: "ready";
      readonly machines: ReadonlyArray<{
        readonly environmentId: EnvironmentId;
        readonly label: string;
        readonly state: ClaudeCloudLocalSessionMachineState;
      }>;
    };

/** Why no machine has taken a request that needs another one, with a way to add the project where it is missing. */
function LocalSessionMachines(props: {
  readonly environmentId: EnvironmentId;
  readonly item: LocalSessionRequestItem;
}) {
  const gt = useGT();
  const m = useMessages();
  const { item } = props;
  const registry = useContext(RegistryContext);
  const addProject = useAtomCommand(claudeCloudEnvironment.addLocalSessionProject, {
    reportFailure: false,
  });
  const [diagnosis, setDiagnosis] = useState<MachineDiagnosis>({ status: "loading" });
  const loading = diagnosis.status === "loading";
  const [adding, setAdding] = useState<EnvironmentId | null>(null);
  const [addError, setAddError] = useState<{
    readonly environmentId: EnvironmentId;
    readonly message: string;
  } | null>(null);
  const addInFlight = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Asks the server which linked machines can take this request; the answer lives outside React.
  useEffect(() => {
    if (!loading) return;
    let current = true;
    void runAtomCommand(
      registry,
      claudeCloudEnvironment.diagnoseLocalSessionRequest,
      {
        environmentId: props.environmentId,
        input: { threadId: item.threadId, turnItemId: item.id },
      },
      { reportFailure: false },
    ).then((result) => {
      if (!current || isAtomCommandInterrupted(result)) return;
      if (result._tag === "Success") {
        setDiagnosis({ status: "ready", machines: result.value.machines });
        return;
      }
      const failure = squashAtomCommandFailure(result);
      setDiagnosis({
        status: "error",
        message: failure instanceof Error ? failure.message : null,
      });
    });
    return () => {
      current = false;
    };
  }, [loading, registry, props.environmentId, item.threadId, item.id]);

  const recheck = () => {
    setDiagnosis({ status: "loading" });
  };

  const add = async (machineEnvironmentId: EnvironmentId) => {
    if (addInFlight.current) return;
    addInFlight.current = true;
    setAdding(machineEnvironmentId);
    setAddError(null);
    const result = await addProject({
      environmentId: props.environmentId,
      input: { threadId: item.threadId, turnItemId: item.id, environmentId: machineEnvironmentId },
    }).finally(() => {
      addInFlight.current = false;
      setAdding(null);
    });
    if (isAtomCommandInterrupted(result)) return;
    if (result._tag === "Success") {
      recheck();
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setAddError({
      environmentId: machineEnvironmentId,
      message: failure instanceof Error ? failure.message : gt`The project could not be added.`,
    });
  };

  const { machine: machineName, platform } = item;
  const noLinkedMachine =
    machineName !== undefined
      ? gt`No linked machine is named ${{ machineName }}. Link it in Settings.`
      : platform !== undefined
        ? m(NO_LINKED_MACHINE[platform])
        : null;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <p aria-live="polite" className="min-w-0 text-xs text-muted-foreground">
          {diagnosis.status === "loading"
            ? gt`Checking machines…`
            : diagnosis.status === "ready" && diagnosis.machines.length === 0
              ? noLinkedMachine
              : null}
        </p>
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          className="shrink-0"
          disabled={diagnosis.status === "loading" || adding !== null}
          onClick={recheck}
        >
          {gt`Check again`}
        </Button>
      </div>
      {diagnosis.status === "error" ? (
        <p role="alert" className="text-xs text-destructive">
          {diagnosis.message ?? gt`The machines could not be checked.`}
        </p>
      ) : null}
      {diagnosis.status === "ready" && diagnosis.machines.length > 0 ? (
        <ul className="flex min-w-0 flex-col gap-1">
          {diagnosis.machines.map((machine) => (
            <li key={machine.environmentId} className="flex min-w-0 flex-col gap-0.5">
              <div className="flex min-w-0 items-center gap-2 text-xs">
                <MonitorIcon className="size-3.5 shrink-0 text-icon-muted" aria-hidden />
                <span className="min-w-0 truncate font-medium text-foreground">
                  {machine.label}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    machine.state === "ready" ? "text-success-foreground" : "text-muted-foreground",
                  )}
                >
                  {m(MACHINE_STATE[machine.state])}
                </span>
                {machine.state === "missing_project" ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="shrink-0"
                    disabled={adding !== null}
                    onClick={() => void add(machine.environmentId)}
                  >
                    {adding === machine.environmentId ? gt`Adding…` : gt`Add project there`}
                  </Button>
                ) : null}
              </div>
              {addError?.environmentId === machine.environmentId ? (
                <p role="alert" className="ps-5.5 text-xs text-destructive">
                  {addError.message}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

const PROGRESS_COLORS: Record<OrchestrationV2LocalSessionProgress, string> = {
  running: "text-info-foreground",
  needs_input: "text-warning-foreground",
  finished: "text-success-foreground",
};

/** A cloud session's ask to run work on this machine: the user approves it, which opens a local thread, or declines. */
export function LocalSessionRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: LocalSessionRequestItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
}) {
  const m = useMessages();
  const { item } = props;
  if (item.localSessionStatus === "pending") {
    return props.visibility === "local" ? (
      <PendingLocalSessionRequest environmentId={props.environmentId} item={item} />
    ) : (
      <WorkLogRow
        data-v2-item-type={item.type}
        icon={<LockIcon className="size-3.5 text-icon-muted" aria-hidden />}
        label={
          <>
            {m(TITLE)} · {m(msg("Waiting in the original thread"))}
          </>
        }
      />
    );
  }
  return <AnsweredLocalSessionRequest environmentId={props.environmentId} item={item} />;
}

function AnsweredLocalSessionRequest(props: {
  readonly environmentId: EnvironmentId;
  readonly item: LocalSessionRequestItem;
}) {
  const gt = useGT();
  const m = useMessages();
  const { item } = props;
  const approved = item.localSessionStatus === "approved";
  const machine = item.localEnvironment;
  const progress = item.localSessionStatus === "declined" ? undefined : item.localSessionProgress;
  const label = machine?.label ?? "";
  const outcome =
    machine !== undefined && progress === "running"
      ? gt`Running on ${{ label }}`
      : machine !== undefined && progress === "needs_input"
        ? gt`Waiting for you on ${{ label }}`
        : machine !== undefined && progress === "finished"
          ? gt`Finished on ${{ label }}`
          : approved
            ? m(msg("Approved"))
            : item.localSessionStatus === "declined"
              ? m(msg("Declined"))
              : m(msg("Answered on another machine"));
  const question = progress === "needs_input" ? item.localSessionQuestion?.trim() : undefined;
  const target =
    item.localSessionStatus === "declined"
      ? undefined
      : machine !== undefined
        ? {
            environmentId: machine.environmentId,
            threadId: item.localThreadId ?? ThreadId.make(`local-session-${item.requestId}`),
            label: machine.label,
          }
        : approved && item.localThreadId !== undefined
          ? { environmentId: props.environmentId, threadId: item.localThreadId, label: "" }
          : undefined;
  const opener = useLinkedThreadOpener(
    scopeThreadRef(props.environmentId, item.threadId),
    target,
    null,
  );
  return (
    <section
      data-v2-item-type={item.type}
      aria-label={item.summary ?? item.task}
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-border/60 bg-card px-3.5 py-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <MonitorIcon className="size-4 shrink-0 text-icon-muted" aria-hidden />
        <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
          <p className="truncate text-sm font-medium text-foreground">
            {item.summary ?? item.task}
          </p>
          <p
            className={cn(
              "flex min-w-0 items-center gap-1.5 text-xs",
              machine === undefined || progress === undefined
                ? "text-muted-foreground"
                : PROGRESS_COLORS[progress],
            )}
          >
            <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden />
            <span className="truncate">{outcome}</span>
          </p>
        </div>
        {opener !== null ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ms-auto shrink-0"
            onClick={() => opener.open("primary")}
          >
            <T>Open local session</T>
          </Button>
        ) : null}
      </div>
      {question ? (
        <p className="line-clamp-3 min-w-0 whitespace-pre-wrap break-words ps-7 text-xs text-foreground">
          {question}
        </p>
      ) : null}
      <Collapsible className="ms-7 min-w-0">
        <CollapsibleTrigger className="flex items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground">
          <T>View request</T>
          <ChevronRightIcon
            aria-hidden
            className="size-3 transition-transform motion-reduce:transition-none [[data-panel-open]_&]:rotate-90"
          />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className="pt-2">
            <RequestDetails item={item} />
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}

function RequestDetails({ item }: { readonly item: LocalSessionRequestItem }) {
  return (
    <dl className="flex min-w-0 flex-col gap-2 text-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <dt className="text-muted-foreground">
          <T>Task</T>
        </dt>
        <dd className="min-w-0 whitespace-pre-wrap break-words text-foreground">{item.task}</dd>
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <dt className="text-muted-foreground">
          <T>Why</T>
        </dt>
        <dd className="min-w-0 whitespace-pre-wrap break-words text-foreground">{item.reason}</dd>
      </div>
      {item.model === undefined ? null : (
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-muted-foreground">
            <T>Requested model</T>
          </dt>
          <dd className="min-w-0 break-words font-mono text-foreground">{item.model}</dd>
        </div>
      )}
    </dl>
  );
}

function PendingLocalSessionRequest(props: {
  readonly environmentId: EnvironmentId;
  readonly item: LocalSessionRequestItem;
}) {
  const gt = useGT();
  const m = useMessages();
  const { item } = props;
  const answer = useAtomCommand(claudeCloudEnvironment.answerLocalSessionRequest, {
    reportFailure: false,
  });
  const canAnswer = useAtomValue(
    claudeCloudEnvironment.answerLocalSessionRequest.permissionAtom(props.environmentId),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Two clicks can land before a render.
  const inFlight = useRef(false);

  const send = async (approve: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    const result = await answer({
      environmentId: props.environmentId,
      input: { threadId: item.threadId, turnItemId: item.id, approve },
    }).finally(() => {
      inFlight.current = false;
      setSubmitting(false);
    });
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(failure instanceof Error ? failure.message : gt`The request could not be answered.`);
  };
  const { machine: machineName, platform } = item;
  const waitingFor =
    item.status !== "pending"
      ? null
      : machineName !== undefined
        ? gt`Waiting for ${{ machineName }}. It starts there on its own once that machine is on and has this project.`
        : platform !== undefined
          ? m(WAITING_FOR_PLATFORM[platform])
          : null;
  const disabled = submitting || !canAnswer;

  return (
    <section
      data-v2-item-type={item.type}
      aria-label={item.summary ?? m(TITLE)}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h3 className="flex items-start gap-1.5 text-sm font-medium text-foreground">
          <MonitorIcon className="mt-0.5 size-3.5 shrink-0 text-icon-muted" aria-hidden />
          <span className="min-w-0 break-words">{item.summary ?? <T>Run a local session?</T>}</span>
        </h3>
        <p className="text-xs text-muted-foreground">
          <T>The cloud session asked for work only this machine can do.</T>
        </p>
      </div>
      <RequestDetails item={item} />
      {waitingFor !== null ? <p className="text-xs text-muted-foreground">{waitingFor}</p> : null}
      {waitingFor !== null && canAnswer ? (
        <LocalSessionMachines environmentId={props.environmentId} item={item} />
      ) : null}
      {error !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : !canAnswer ? (
        <p className="text-xs text-muted-foreground">
          <T>Only someone who can run agents on this machine can answer this.</T>
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost-muted"
          disabled={disabled}
          onClick={() => void send(false)}
        >
          <T>Decline</T>
        </Button>
        {waitingFor === null ? (
          <Button type="button" size="sm" disabled={disabled} onClick={() => void send(true)}>
            <T>Approve</T>
          </Button>
        ) : null}
      </div>
    </section>
  );
}
