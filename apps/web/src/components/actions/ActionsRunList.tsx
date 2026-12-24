import type { ActionsListRunsInput, ActionsRun } from "@t3tools/contracts/actions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { CalendarIcon, ClockIcon, PlayIcon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { actionsEnvironment } from "../../state/actions";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { ActionsStatusIcon } from "./ActionsStatusIcon";
import {
  actionsRepositoryErrorLabel,
  actionsRunDurationMs,
  actionsRunSubtitle,
  actionsRunTitle,
  actionsStatusLabel,
  sortRunsByStart,
} from "./actionsRun.logic";
import { useVisibleEnvironmentQuery } from "./useVisibleEnvironmentQuery";

export function ActionsRunList({
  environmentId,
  input,
  onOpenRun,
}: {
  readonly environmentId: EnvironmentId;
  readonly input: ActionsListRunsInput;
  readonly onOpenRun: (run: ActionsRun) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="actions-run-list">
      <RunsChunk environmentId={environmentId} input={input} first onOpenRun={onOpenRun} />
    </div>
  );
}

/** One page of runs per repository; the next page is another chunk below it. */
function RunsChunk({
  environmentId,
  input,
  first,
  onOpenRun,
}: {
  readonly environmentId: EnvironmentId;
  readonly input: ActionsListRunsInput;
  readonly first: boolean;
  readonly onOpenRun: (run: ActionsRun) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const nowMs = Date.parse(useNowMinute());
  const query = useVisibleEnvironmentQuery(actionsEnvironment.runs({ environmentId, input }));
  const [loadingMore, setLoadingMore] = useState(false);
  const data = query.data;
  if (data === null) {
    return query.error === null ? (
      <p className="p-6 text-muted-foreground text-sm">
        <T>Loading runs…</T>
      </p>
    ) : (
      <div className="p-4">
        <Alert variant="error">
          <AlertTitle>
            <T>Could not load runs</T>
          </AlertTitle>
          <AlertDescription>{query.error}</AlertDescription>
        </Alert>
      </div>
    );
  }
  const failed = data.repositories.flatMap(({ host, repository, error }) =>
    error === null ? [] : [{ host, repository, error }],
  );
  const next = data.repositories.filter((repository) => repository.nextPage !== null);
  const runs = sortRunsByStart(data.runs);
  const nextInput: ActionsListRunsInput = {
    ...input,
    repositories: next.map(({ host, repository }) => ({ host, repository })),
    cursors: next.flatMap(({ host, repository, nextPage }) =>
      nextPage === null ? [] : [{ host, repository, page: nextPage }],
    ),
  };
  return (
    <>
      {failed.length === 0 ? null : (
        <div className="flex flex-col gap-2 p-4 pb-0">
          {failed.map((repository) => (
            <Alert key={`${repository.host}/${repository.repository}`} variant="warning">
              <AlertTitle>{repository.repository}</AlertTitle>
              <AlertDescription>
                {actionsRepositoryErrorLabel(repository.error.kind, resolve)}
              </AlertDescription>
            </Alert>
          ))}
        </div>
      )}
      {first && runs.length === 0 && failed.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PlayIcon />
              </EmptyMedia>
              <EmptyTitle>
                <T>No runs found</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>GitHub Actions runs of your projects show up here.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      ) : (
        <>
          {first ? (
            <h2 className="border-b bg-muted/40 px-4 py-2 font-medium text-sm">
              {gt`${plural(
                { count: runs.length },
                {
                  one: part`${{ count: runs.length }} run`,
                  other: part`${{ count: runs.length }} runs`,
                },
              )}`}
            </h2>
          ) : null}
          <ul>
            {runs.map((run) => {
              const duration = actionsRunDurationMs(run, nowMs);
              return (
                <li key={`${run.host}/${run.repository}/${run.id}`} className="border-b">
                  <button
                    type="button"
                    onClick={() => onOpenRun(run)}
                    aria-label={gt`Open run ${{ name: run.workflowName }} #${{ number: run.runNumber }}`}
                    className="grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-2.5 text-left transition-colors hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <Tooltip>
                      <TooltipTrigger render={<span />}>
                        <ActionsStatusIcon status={run.status} />
                      </TooltipTrigger>
                      <TooltipPopup>{actionsStatusLabel(run.status, resolve)}</TooltipPopup>
                    </Tooltip>
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-sm">
                        {actionsRunTitle(run)}
                      </span>
                      <span className="block truncate text-muted-foreground text-xs">
                        {actionsRunSubtitle(run, resolve)}
                      </span>
                    </span>
                    <span className="flex items-center gap-3 text-muted-foreground text-xs tabular-nums">
                      {run.branch === null ? null : (
                        <span className="max-w-40 truncate rounded-md bg-info/10 px-2 py-0.5 font-mono text-info-foreground">
                          {run.branch}
                        </span>
                      )}
                      <span className="flex min-w-20 items-center gap-1 max-sm:hidden">
                        <CalendarIcon aria-hidden className="size-3.5 shrink-0" />
                        {formatRelativeTimeLabel(run.startedAt ?? run.createdAt, resolve, nowMs)}
                      </span>
                      <span className="flex min-w-16 items-center gap-1 max-sm:hidden">
                        {duration === null ? null : (
                          <>
                            <ClockIcon aria-hidden className="size-3.5 shrink-0" />
                            {formatSecondsDuration(duration, resolve)}
                          </>
                        )}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {next.length === 0 ? null : loadingMore ? (
        <RunsChunk
          environmentId={environmentId}
          input={nextInput}
          first={false}
          onOpenRun={onOpenRun}
        />
      ) : (
        <div className="flex justify-center p-3">
          <Button variant="outline" size="sm" onClick={() => setLoadingMore(true)}>
            <T>Load more</T>
          </Button>
        </div>
      )}
    </>
  );
}
