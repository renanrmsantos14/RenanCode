import { isActionsStatusActive } from "@t3tools/client-runtime/state/actions";
import type { ActionsJob, EnvironmentId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { T, useGT, useMessages } from "gt-react";
import { RefreshCwIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { actionsEnvironment } from "../../state/actions";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ActionsStatusIcon } from "./ActionsStatusIcon";
import { actionsDurationMs, actionsStatusLabel } from "./actionsRun.logic";
import { useVisibleEnvironmentQuery } from "./useVisibleEnvironmentQuery";

const LOG_TAIL_LINES = 80;

/** The log is not polled, so it is read once more when its job stops running. */
function useRefreshWhenSettled(refresh: () => void, active: boolean) {
  const wasActive = useRef(active);
  const reread = useEffectEvent(refresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rereads the log the job finished writing
  useEffect(() => {
    if (wasActive.current && !active) reread();
    wasActive.current = active;
  }, [active]);
}

export function ActionsJobPanel({
  environmentId,
  host,
  repository,
  job,
  instances,
  nowMs,
  onSelectJob,
  onRerunJob,
}: {
  readonly environmentId: EnvironmentId;
  readonly host: string;
  readonly repository: string;
  readonly job: ActionsJob;
  /** The jobs of the node the job belongs to, when it is a matrix. */
  readonly instances: ReadonlyArray<ActionsJob>;
  readonly nowMs: number;
  readonly onSelectJob: (jobId: number) => void;
  /** Absent when the person cannot rerun, or the run is still going. */
  readonly onRerunJob: ((jobId: number) => void) | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [fullOpen, setFullOpen] = useState(false);
  const active = isActionsStatusActive(job.status);
  const duration = actionsDurationMs(job.startedAt, job.completedAt, active, nowMs);
  const tail = useVisibleEnvironmentQuery(
    actionsEnvironment.jobLog({
      environmentId,
      input: { host, repository, jobId: job.id, tailLines: LOG_TAIL_LINES },
    }),
  );
  useRefreshWhenSettled(tail.refresh, active);
  return (
    <aside
      aria-label={gt`Job details`}
      className="flex w-[300px] shrink-0 flex-col gap-4 overflow-y-auto border-l bg-background p-4"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2">
          <ActionsStatusIcon status={job.status} />
          <h2 className="truncate font-medium text-sm">{job.name}</h2>
        </div>
        <p className="text-muted-foreground text-xs">
          {actionsStatusLabel(job.status, resolve)}
          {duration === null ? "" : ` · ${formatDuration(duration, resolve)}`}
          {job.runnerName === null ? "" : ` · ${job.runnerName}`}
        </p>
      </div>
      {instances.length > 1 ? (
        <section className="flex flex-col gap-1">
          <h3 className="font-medium text-muted-foreground text-xs">
            <T>Matrix jobs</T>
          </h3>
          <ul className="flex flex-col">
            {instances.map((instance) => (
              <li key={instance.id}>
                <button
                  type="button"
                  aria-current={instance.id === job.id}
                  onClick={() => onSelectJob(instance.id)}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-1.5 py-1 text-left text-xs hover:bg-accent aria-[current=true]:bg-accent"
                >
                  <ActionsStatusIcon status={instance.status} className="size-3.5" />
                  <span className="truncate">{instance.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {onRerunJob === null || active ? null : (
        <Button variant="outline" size="sm" onClick={() => onRerunJob(job.id)}>
          <RotateCcwIcon />
          <T>Rerun this job</T>
        </Button>
      )}
      <section className="flex flex-col gap-1">
        <h3 className="font-medium text-muted-foreground text-xs">
          <T>Steps</T>
        </h3>
        {job.steps.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            <T>No steps reported yet.</T>
          </p>
        ) : (
          <ol className="flex flex-col">
            {job.steps.map((step) => {
              const stepDuration = actionsDurationMs(
                step.startedAt,
                step.completedAt,
                isActionsStatusActive(step.status),
                nowMs,
              );
              return (
                <li key={step.number} className="flex items-center gap-2 py-1 text-xs">
                  <ActionsStatusIcon status={step.status} className="size-3.5" />
                  <Tooltip>
                    <TooltipTrigger render={<span className="min-w-0 flex-1 truncate" />}>
                      {step.name}
                    </TooltipTrigger>
                    <TooltipPopup>{step.name}</TooltipPopup>
                  </Tooltip>
                  {stepDuration === null ? null : (
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {formatDuration(stepDuration, resolve)}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </section>
      <section className="flex min-h-0 flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium text-muted-foreground text-xs">
            <T>Last log lines</T>
          </h3>
          <span className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={gt`Refresh log`}
              onClick={tail.refresh}
            >
              <RefreshCwIcon />
            </Button>
            <Button variant="ghost" size="xs" onClick={() => setFullOpen(true)}>
              <T>Full log</T>
            </Button>
          </span>
        </div>
        <LogText
          log={tail.data?.log ?? null}
          error={tail.error}
          pending={tail.isPending}
          className="max-h-64"
        />
      </section>
      <Dialog open={fullOpen} onOpenChange={setFullOpen}>
        <DialogPopup className="sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>{job.name}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {fullOpen ? (
              <FullLog
                environmentId={environmentId}
                host={host}
                repository={repository}
                jobId={job.id}
                active={active}
              />
            ) : null}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </aside>
  );
}

function FullLog({
  environmentId,
  host,
  repository,
  jobId,
  active,
}: {
  readonly environmentId: EnvironmentId;
  readonly host: string;
  readonly repository: string;
  readonly jobId: number;
  readonly active: boolean;
}) {
  const query = useVisibleEnvironmentQuery(
    actionsEnvironment.jobLog({
      environmentId,
      input: { host, repository, jobId, full: true },
    }),
  );
  useRefreshWhenSettled(query.refresh, active);
  return (
    <>
      <LogText
        log={query.data?.log ?? null}
        error={query.error}
        pending={query.isPending}
        className="max-h-[60dvh]"
      />
      {query.data?.truncated === true ? (
        <p className="mt-2 text-muted-foreground text-xs">
          <T>The log is too long to show in full; this is its end.</T>
        </p>
      ) : null}
    </>
  );
}

function LogText({
  log,
  error,
  pending,
  className,
}: {
  readonly log: string | null;
  readonly error: string | null;
  readonly pending: boolean;
  readonly className: string;
}) {
  if (log === null || log === "") {
    return (
      <p className="text-muted-foreground text-xs">
        {error ?? (pending ? <T>Loading log…</T> : <T>No log available.</T>)}
      </p>
    );
  }
  return (
    <pre
      className={cn(
        "overflow-auto whitespace-pre rounded-md border bg-muted/40 p-2 font-mono text-2xs leading-4",
        className,
      )}
    >
      {log}
    </pre>
  );
}
