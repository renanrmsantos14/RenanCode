import { useAtomValue } from "@effect/atom-react";
import { isActionsStatusActive } from "@t3tools/client-runtime/state/actions";
import type { ActionsRerunInput, EnvironmentId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { T, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, ExternalLinkIcon, RotateCcwIcon, SquareIcon } from "lucide-react";
import { useState } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { useNowSecond } from "../../hooks/useNowSecond";
import { actionsEnvironment } from "../../state/actions";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { ActionsGraphCanvas } from "./ActionsGraphCanvas";
import { ActionsJobPanel } from "./ActionsJobPanel";
import { ActionsStatusIcon } from "./ActionsStatusIcon";
import { layoutActionsGraph } from "./actionsGraph.logic";
import {
  actionsRunDurationMs,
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
  const selectedNode =
    selectedJob === null
      ? null
      : (layout.nodes.find((node) => node.jobs.some((job) => job.id === selectedJob.id)) ?? null);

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
            {run.workflowName} #{run.runNumber}
          </h1>
          <p className="truncate text-muted-foreground text-xs">
            {actionsStatusLabel(run.status, resolve)}
            {duration === null ? "" : ` · ${formatDuration(duration, resolve)}`}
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
        <ActionsGraphCanvas
          layout={layout}
          graph={graph}
          selectedNodeId={selectedNode?.id ?? null}
          nowMs={nowMs}
          onSelectNode={(node) => onSelectJob(node.jobs[0]?.id ?? null)}
        />
        {selectedJob === null || selectedNode === null ? null : (
          <ActionsJobPanel
            key={selectedJob.id}
            environmentId={environmentId}
            host={host}
            repository={repository}
            job={selectedJob}
            instances={selectedNode.jobs}
            nowMs={nowMs}
            onSelectJob={onSelectJob}
            onRerunJob={
              canRerun ? (id) => void startRerun({ ...rerunBase, mode: "job", jobId: id }) : null
            }
          />
        )}
      </div>
    </div>
  );
}
