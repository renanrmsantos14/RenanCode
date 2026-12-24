import type { ReactNode } from "react";
import type { ActionsAnnotation, ActionsGraphState, ActionsRun } from "@t3tools/contracts/actions";
import { formatSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useGT, useMessages } from "gt-react";
import { CircleXIcon, InfoIcon, TriangleAlertIcon, type LucideIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { ActionsGraphCanvas } from "./ActionsGraphCanvas";
import { ActionsStatusIcon } from "./ActionsStatusIcon";
import type { ActionsGraphLayout } from "./actionsGraph.logic";
import { actionsRunDurationMs, actionsStatusLabel, shortSha } from "./actionsRun.logic";

const LEVEL_ICON = {
  failure: [CircleXIcon, "text-destructive"],
  warning: [TriangleAlertIcon, "text-warning"],
  notice: [InfoIcon, "text-info-foreground"],
} as const satisfies Record<ActionsAnnotation["level"], readonly [LucideIcon, string]>;

const MIN_GRAPH_HEIGHT = 160;
const MAX_GRAPH_HEIGHT = 420;

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 px-4 py-3">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="flex min-w-0 items-center gap-2 text-sm">{children}</dd>
    </div>
  );
}

export function ActionsRunSummary({
  run,
  layout,
  graph,
  annotations,
  nowMs,
  onSelectJob,
}: {
  readonly run: ActionsRun;
  readonly layout: ActionsGraphLayout;
  readonly graph: ActionsGraphState;
  readonly annotations: ReadonlyArray<ActionsAnnotation>;
  readonly nowMs: number;
  readonly onSelectJob: (jobId: number) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const duration = actionsRunDurationMs(run, nowMs);
  const event = run.event;
  const when = formatRelativeTimeLabel(run.startedAt ?? run.createdAt, resolve, nowMs);
  const actor = run.actor;
  const errors = annotations.filter((annotation) => annotation.level === "failure").length;
  const warnings = annotations.filter((annotation) => annotation.level === "warning").length;
  const notices = annotations.length - errors - warnings;
  const graphHeight = Math.min(MAX_GRAPH_HEIGHT, Math.max(MIN_GRAPH_HEIGHT, layout.height));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] divide-x rounded-md border max-md:grid-cols-1 max-md:divide-x-0 max-md:divide-y">
        <Fact label={gt`Triggered via ${{ event }} ${{ when }}`}>
          {actor === null ? null : (
            <>
              <span
                aria-hidden
                className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-2xs uppercase"
              >
                {actor.slice(0, 1)}
              </span>
              <span className="truncate font-medium">{actor}</span>
            </>
          )}
          <span className="font-mono text-muted-foreground text-xs">{shortSha(run.headSha)}</span>
          {run.branch === null ? null : (
            <span className="max-w-1/2 shrink-0 truncate rounded-md bg-info/10 px-2 py-0.5 font-mono text-info-foreground text-xs">
              {run.branch}
            </span>
          )}
        </Fact>
        <Fact label={gt`Status`}>
          <ActionsStatusIcon status={run.status} />
          <span>{actionsStatusLabel(run.status, resolve)}</span>
        </Fact>
        <Fact label={gt`Total duration`}>
          <span className="tabular-nums">
            {duration === null ? "–" : formatSecondsDuration(duration, resolve)}
          </span>
        </Fact>
      </dl>
      <div className="overflow-hidden rounded-md border" style={{ height: graphHeight }}>
        <div className="flex h-full">
          <ActionsGraphCanvas
            layout={layout}
            graph={graph}
            selectedNodeId={null}
            nowMs={nowMs}
            onSelectNode={(node) => {
              const first = node.jobs[0];
              if (first !== undefined) onSelectJob(first.id);
            }}
          />
        </div>
      </div>
      {annotations.length === 0 ? null : (
        <section aria-labelledby="actions-annotations" className="rounded-md border">
          <header className="border-b px-4 py-2">
            <h2 id="actions-annotations" className="font-semibold text-sm">
              {gt`Annotations`}
            </h2>
            <p className="text-muted-foreground text-xs">
              {gt`${{ errors }} errors, ${{ warnings }} warnings, ${{ notices }} notices`}
            </p>
          </header>
          <ul className="divide-y">
            {annotations.map((annotation) => {
              const [Icon, tone] = LEVEL_ICON[annotation.level];
              return (
                <li
                  key={`${annotation.jobId}:${annotation.path}:${annotation.startLine}:${annotation.message}`}
                  className="flex gap-3 px-4 py-3 text-sm"
                >
                  <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", tone)} />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <button
                      type="button"
                      onClick={() => onSelectJob(annotation.jobId)}
                      className="w-fit max-w-full cursor-pointer truncate text-left font-semibold hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      {annotation.jobName}
                    </button>
                    {annotation.title === null ? null : (
                      <span className="font-medium">{annotation.title}</span>
                    )}
                    <p className="whitespace-pre-wrap break-words">{annotation.message}</p>
                    {annotation.path === null ? null : (
                      <span className="font-mono text-muted-foreground text-xs">
                        {annotation.startLine === null
                          ? annotation.path
                          : `${annotation.path}:${annotation.startLine}`}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
