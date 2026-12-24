import { isActionsStatusActive } from "@t3tools/client-runtime/state/actions";
import type { ActionsJob } from "@t3tools/contracts/actions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  RotateCcwIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ActionsStatusIcon } from "./ActionsStatusIcon";
import { ActionsStepLog } from "./ActionsStepLog";
import { actionsDurationMs, actionsStatusLabel } from "./actionsRun.logic";

export function ActionsJobScreen({
  environmentId,
  host,
  repository,
  job,
  nowMs,
  onRerunJob,
  onBack,
}: {
  readonly environmentId: EnvironmentId;
  readonly host: string;
  readonly repository: string;
  readonly job: ActionsJob;
  readonly nowMs: number;
  /** Absent when the person cannot rerun, or the run is still going. */
  readonly onRerunJob: ((jobId: number) => void) | null;
  /** The run's Summary; the side list that holds it is hidden on narrow screens. */
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState(0);
  const [toggled, setToggled] = useState<Readonly<Record<number, boolean>>>({});
  const [counts, setCounts] = useState<Readonly<Record<number, number>>>({});
  const active = isActionsStatusActive(job.status);
  const duration = actionsDurationMs(job.startedAt, job.completedAt, active, nowMs);

  const onMatchCount = (stepNumber: number, count: number) => {
    setCounts((previous) =>
      (previous[stepNumber] ?? 0) === count ? previous : { ...previous, [stepNumber]: count },
    );
  };

  const isOpen = (step: ActionsJob["steps"][number]) =>
    toggled[step.number] ?? step.status === "failure";
  const trimmed = query.trim();
  // Like GitHub, a search reads every started step the user has not toggled and opens those with
  // a match; the others stay mounted but hidden so their counts keep up.
  const searches = (step: ActionsJob["steps"][number]) =>
    trimmed !== "" && toggled[step.number] === undefined && step.startedAt !== null;
  const isShown = (step: ActionsJob["steps"][number]) =>
    isOpen(step) || (searches(step) && (counts[step.number] ?? 0) > 0);
  // Matches count across the read steps, in step order.
  const starts = new Map<number, number>();
  let total = 0;
  for (const step of job.steps) {
    if (!(isOpen(step) || searches(step)) || trimmed === "") continue;
    starts.set(step.number, total);
    total += counts[step.number] ?? 0;
  }
  const position = total === 0 ? 0 : Math.min(current, total - 1);
  const move = (delta: number) => {
    if (total > 0) setCurrent((position + delta + total) % total);
  };
  const status = actionsStatusLabel(job.status, resolve);
  const when =
    job.completedAt === null ? "" : formatRelativeTimeLabel(job.completedAt, resolve, nowMs);
  const took = duration === null ? "" : formatSecondsDuration(duration, resolve);
  const phrase =
    active || job.completedAt === null
      ? status
      : took === ""
        ? gt`${{ status }} ${{ when }}`
        : gt`${{ status }} ${{ when }} in ${{ took }}`;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="actions-job-screen">
      <div className="border-b px-2 py-1 md:hidden">
        <Button variant="ghost" size="xs" onClick={onBack}>
          <ArrowLeftIcon />
          {gt`Summary`}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-muted/50 px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate font-semibold text-base">{job.name}</h2>
          <p className="truncate text-muted-foreground text-xs">{phrase}</p>
        </div>
        <div className="flex items-center gap-1">
          <Input
            nativeInput
            type="search"
            size="sm"
            className="w-48"
            value={query}
            aria-label={gt`Search logs`}
            placeholder={gt`Search logs`}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setCurrent(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                move(event.shiftKey ? -1 : 1);
              }
            }}
          />
          {trimmed === "" ? null : (
            <>
              <span
                className="min-w-12 text-center text-muted-foreground text-xs tabular-nums"
                aria-live="polite"
              >
                {total === 0 ? gt`No matches` : gt`${{ position: position + 1 }} of ${{ total }}`}
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={gt`Previous match`}
                disabled={total === 0}
                onClick={() => move(-1)}
              >
                <ChevronUpIcon />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={gt`Next match`}
                disabled={total === 0}
                onClick={() => move(1)}
              >
                <ChevronDownIcon />
              </Button>
            </>
          )}
        </div>
        {onRerunJob === null || active ? null : (
          <Button variant="outline" size="sm" onClick={() => onRerunJob(job.id)}>
            <RotateCcwIcon />
            {gt`Rerun this job`}
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {job.steps.length === 0 ? (
          <p className="p-4 text-muted-foreground text-sm">{gt`No steps reported yet.`}</p>
        ) : (
          <ol className="divide-y border-b">
            {job.steps.map((step) => {
              const open = isShown(step);
              const mounted = isOpen(step) || searches(step);
              const stepDuration = actionsDurationMs(
                step.startedAt,
                step.completedAt,
                isActionsStatusActive(step.status),
                nowMs,
              );
              const start = starts.get(step.number);
              const local = start === undefined ? null : position - start;
              return (
                <li key={step.number}>
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() =>
                      setToggled((previous) => ({ ...previous, [step.number]: !open }))
                    }
                    className="flex w-full cursor-pointer items-center gap-2 px-4 py-2 text-left text-sm hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <ChevronRightIcon
                      aria-hidden
                      className={cn(
                        "size-4 shrink-0 text-muted-foreground motion-safe:transition-transform motion-safe:duration-(--duration-fast)",
                        open && "rotate-90",
                      )}
                    />
                    <ActionsStatusIcon status={step.status} />
                    <span className="min-w-0 flex-1 truncate">{step.name}</span>
                    {stepDuration === null ? null : (
                      <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                        {formatSecondsDuration(stepDuration, resolve)}
                      </span>
                    )}
                  </button>
                  {mounted ? (
                    <div hidden={!open}>
                      <ActionsStepLog
                        environmentId={environmentId}
                        host={host}
                        repository={repository}
                        jobId={job.id}
                        stepNumber={step.number}
                        query={trimmed}
                        activeMatch={
                          local !== null && local >= 0 && local < (counts[step.number] ?? 0)
                            ? local
                            : null
                        }
                        onMatchCount={onMatchCount}
                      />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}
