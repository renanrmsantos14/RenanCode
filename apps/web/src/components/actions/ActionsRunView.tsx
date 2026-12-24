import { useAtomValue } from "@effect/atom-react";
import { isActionsStatusActive } from "@t3tools/client-runtime/state/actions";
import type { ActionsJob, ActionsRerunInput } from "@t3tools/contracts/actions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  ExternalLinkIcon,
  HouseIcon,
  RotateCcwIcon,
  SquareIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useOpenLink } from "~/browser/useOpenLink";
import { useNowSecond } from "../../hooks/useNowSecond";
import { actionsEnvironment } from "../../state/actions";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { ActionsJobScreen } from "./ActionsJobScreen";
import { ActionsRunSummary } from "./ActionsRunSummary";
import { ActionsStatusIcon } from "./ActionsStatusIcon";
import { layoutActionsGraph } from "./actionsGraph.logic";
import {
  actionsDurationMs,
  actionsRunDurationMs,
  actionsRunTitle,
  actionsStatusLabel,
  hasFailedJob,
  shortSha,
} from "./actionsRun.logic";
import { useVisibleEnvironmentQuery } from "./useVisibleEnvironmentQuery";

export function ActionsRunView({
  environmentId,
  host,
  repository,
  runId,
  jobId,
  onSelectJob,
  onBack,
}: {
  readonly environmentId: EnvironmentId;
  readonly host: string;
  readonly repository: string;
  readonly runId: number;
  readonly jobId: number | null;
  readonly onSelectJob: (jobId: number | null) => void;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const nowMs = useNowSecond();
  const openLink = useOpenLink(null);
  const [busy, setBusy] = useState(false);
  const rerun = useAtomCommand(actionsEnvironment.rerun);
  const cancel = useAtomCommand(actionsEnvironment.cancel);
  const canRerun = useAtomValue(actionsEnvironment.rerun.permissionAtom(environmentId));
  const canCancel = useAtomValue(actionsEnvironment.cancel.permissionAtom(environmentId));
  const query = useVisibleEnvironmentQuery(
    actionsEnvironment.runDetail({ environmentId, input: { host, repository, runId } }),
  );
  const detail = query.data;

  if (detail === null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
        <div>
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeftIcon />
            <T>All runs</T>
          </Button>
        </div>
        {query.error === null ? (
          <p className="text-muted-foreground text-sm">
            <T>Loading run…</T>
          </p>
        ) : (
          <Alert variant="error">
            <AlertDescription>{query.error}</AlertDescription>
          </Alert>
        )}
      </div>
    );
  }

  const { run, jobs, graph } = detail;
  const layout = layoutActionsGraph(jobs, graph);
  const active = isActionsStatusActive(run.status);
  const duration = actionsRunDurationMs(run, nowMs);
  const selectedJob = jobs.find((job) => job.id === jobId) ?? null;

  const startRerun = async (input: ActionsRerunInput) => {
    if (busy) return;
    setBusy(true);
    const result = await rerun({ environmentId, input });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not rerun` });
      return;
    }
    query.refresh();
  };
  const rerunBase = { host, repository, runId };
  const cancelRun = async () => {
    if (busy) return;
    setBusy(true);
    const result = await cancel({ environmentId, input: rerunBase });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not cancel` });
      return;
    }
    query.refresh();
  };
  const openOnGitHub = () => {
    if (run.url === null) return;
    void openLink(run.url).catch((error: unknown) => {
      console.error(error);
      toastManager.add({ type: "error", title: gt`Unable to open the run on GitHub` });
    });
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="actions-run-view">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2">
        <Button variant="ghost" size="icon-sm" aria-label={gt`All runs`} onClick={onBack}>
          <ArrowLeftIcon />
        </Button>
        <ActionsStatusIcon status={run.status} />
        <div className="flex min-w-0 flex-col">
          <h1 className="truncate font-medium text-sm">
            {actionsRunTitle(run)}{" "}
            <span className="text-muted-foreground">
              {run.workflowName} #{run.runNumber}
            </span>
          </h1>
          <p className="truncate text-muted-foreground text-xs">
            {actionsStatusLabel(run.status, resolve)}
            {duration === null ? "" : ` · ${formatSecondsDuration(duration, resolve)}`}
            {`${run.branch === null ? "" : ` · ${run.branch}`} · ${shortSha(run.headSha)} · ${repository}`}
          </p>
        </div>
        <div className="ms-auto flex flex-wrap items-center gap-2">
          {canRerun && !active && hasFailedJob(jobs) ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void startRerun({ ...rerunBase, mode: "failed" })}
            >
              <RotateCcwIcon />
              <T>Rerun failed</T>
            </Button>
          ) : null}
          {canRerun && !active ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void startRerun({ ...rerunBase, mode: "all" })}
            >
              <RotateCcwIcon />
              <T>Rerun all</T>
            </Button>
          ) : null}
          {canCancel && active ? (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void cancelRun()}>
              <SquareIcon />
              <T>Cancel</T>
            </Button>
          ) : null}
          {run.url === null ? null : (
            <Button variant="outline" size="sm" onClick={openOnGitHub}>
              <ExternalLinkIcon />
              <T>Open on GitHub</T>
            </Button>
          )}
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label={gt`Run navigation`}
          className="hidden w-60 shrink-0 flex-col gap-1 overflow-y-auto border-r p-3 md:flex"
        >
          <button
            type="button"
            aria-current={selectedJob === null ? "page" : undefined}
            onClick={() => onSelectJob(null)}
            className={cn(
              "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              selectedJob === null && "bg-accent font-medium",
            )}
          >
            <HouseIcon aria-hidden className="size-4 shrink-0" />
            <T>Summary</T>
          </button>
          <h2 className="px-2 pt-2 pb-1 font-medium text-muted-foreground text-xs">
            <T>Jobs</T>
          </h2>
          <ul className="flex flex-col gap-0.5">
            {layout.nodes.map((node) => (
              <li key={node.id}>
                {node.jobs.length > 1 || node.matrix !== null ? (
                  <>
                    <div className="flex items-center gap-2 px-2 py-1.5 text-sm">
                      <ActionsStatusIcon status={node.status} />
                      <span className="min-w-0 flex-1 truncate">{node.label}</span>
                    </div>
                    <ul className="ms-3 flex flex-col gap-0.5 border-s ps-1">
                      {node.jobs.map((job) => (
                        <li key={job.id}>
                          <JobNavItem
                            job={job}
                            current={job.id === selectedJob?.id}
                            nowMs={nowMs}
                            onSelect={onSelectJob}
                          />
                        </li>
                      ))}
                    </ul>
                  </>
                ) : (
                  node.jobs.map((job) => (
                    <JobNavItem
                      key={job.id}
                      job={job}
                      current={job.id === selectedJob?.id}
                      nowMs={nowMs}
                      onSelect={onSelectJob}
                    />
                  ))
                )}
              </li>
            ))}
          </ul>
        </nav>
        {selectedJob === null ? (
          <ActionsRunSummary
            run={run}
            layout={layout}
            graph={graph}
            annotations={detail.annotations}
            nowMs={nowMs}
            onSelectJob={onSelectJob}
          />
        ) : (
          <ActionsJobScreen
            key={selectedJob.id}
            environmentId={environmentId}
            host={host}
            repository={repository}
            job={selectedJob}
            nowMs={nowMs}
            onRerunJob={
              canRerun ? (id) => void startRerun({ ...rerunBase, mode: "job", jobId: id }) : null
            }
            onBack={() => onSelectJob(null)}
          />
        )}
      </div>
    </div>
  );
}

function JobNavItem({
  job,
  current,
  nowMs,
  onSelect,
}: {
  readonly job: ActionsJob;
  readonly current: boolean;
  readonly nowMs: number;
  readonly onSelect: (jobId: number) => void;
}) {
  const resolve = useMessages();
  const duration = actionsDurationMs(
    job.startedAt,
    job.completedAt,
    isActionsStatusActive(job.status),
    nowMs,
  );
  return (
    <button
      type="button"
      aria-current={current ? "page" : undefined}
      onClick={() => onSelect(job.id)}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        current && "bg-accent font-medium",
      )}
    >
      <ActionsStatusIcon status={job.status} />
      <span className="min-w-0 flex-1 truncate">{job.name}</span>
      {duration === null ? null : (
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
          {formatSecondsDuration(duration, resolve)}
        </span>
      )}
    </button>
  );
}
