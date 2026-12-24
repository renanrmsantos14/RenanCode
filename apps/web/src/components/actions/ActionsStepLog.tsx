import {
  buildActionsLogRows,
  findActionsLogMatches,
  parseActionsLog,
  type ActionsLogLevel,
} from "@t3tools/client-runtime/actions-log";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { Fragment, useEffect, useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { actionsEnvironment } from "../../state/actions";
import { Button } from "../ui/button";
import { useVisibleEnvironmentQuery } from "./useVisibleEnvironmentQuery";

const FIRST_LINES = 1000;
const MORE_LINES = 2000;

const LEVEL_CLASS = {
  plain: "",
  command: "text-info-foreground",
  debug: "text-muted-foreground italic",
  notice: "bg-info/10 text-info-foreground",
  warning: "bg-warning/10 text-warning-foreground",
  error: "bg-destructive/10 text-destructive-foreground",
} as const satisfies Record<ActionsLogLevel, string>;

function Highlighted({
  text,
  query,
  active,
}: {
  readonly text: string;
  readonly query: string;
  readonly active: boolean;
}) {
  if (query === "") return text;
  const lower = text.toLowerCase();
  const needle = query.toLowerCase();
  const parts: Array<{ readonly at: number; readonly text: string; readonly hit: boolean }> = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, from)) {
    if (at > from) parts.push({ at: from, text: text.slice(from, at), hit: false });
    parts.push({ at, text: text.slice(at, at + needle.length), hit: true });
    from = at + needle.length;
  }
  if (from < text.length) parts.push({ at: from, text: text.slice(from), hit: false });
  return parts.map((part) =>
    part.hit ? (
      <mark
        key={part.at}
        className={cn("rounded-xs text-foreground", active ? "bg-warning/70" : "bg-warning/30")}
      >
        {part.text}
      </mark>
    ) : (
      <Fragment key={part.at}>{part.text}</Fragment>
    ),
  );
}

/**
 * One step's log, read only while the step is open: numbered lines, collapsible `##[group]`s,
 * highlighted errors and warnings, and the search matches of the job screen's search box.
 */
export function ActionsStepLog({
  environmentId,
  host,
  repository,
  jobId,
  stepNumber,
  query,
  activeMatch,
  onMatchCount,
}: {
  readonly environmentId: EnvironmentId;
  readonly host: string;
  readonly repository: string;
  readonly jobId: number;
  readonly stepNumber: number;
  readonly query: string;
  /** Index among this step's matches that is the current one, or null. */
  readonly activeMatch: number | null;
  readonly onMatchCount: (stepNumber: number, count: number) => void;
}) {
  const gt = useGT();
  const log = useVisibleEnvironmentQuery(
    actionsEnvironment.stepLog({
      environmentId,
      input: { host, repository, jobId, stepNumber },
    }),
  );
  const [openGroups, setOpenGroups] = useState<ReadonlySet<number>>(new Set());
  const [limit, setLimit] = useState(FIRST_LINES);
  const rawLines = log.data?.lines;
  const parse = parseActionsLog(rawLines ?? []);
  const rows = buildActionsLogRows(parse);
  const matches = findActionsLogMatches(parse.lines, query);
  const activeLine = activeMatch === null ? null : (matches[activeMatch] ?? null);
  const activeGroup = activeLine === null ? null : (parse.lines[activeLine]?.group ?? null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports this step's match count to the search box one level up
  useEffect(() => {
    onMatchCount(stepNumber, matches.length);
    return () => onMatchCount(stepNumber, 0);
  }, [matches.length, onMatchCount, stepNumber]);

  const scrollToActive = (element: HTMLElement | null) => {
    element?.scrollIntoView({ block: "nearest" });
  };

  if (log.data === null) {
    return (
      <p className="px-4 py-3 text-muted-foreground text-xs">{log.error ?? <T>Loading log…</T>}</p>
    );
  }
  if (log.data.state === "pending") {
    return (
      <p className="px-4 py-3 text-muted-foreground text-xs">
        <T>The log is available when the job finishes.</T>
      </p>
    );
  }
  if (parse.lines.length === 0) {
    return (
      <p className="px-4 py-3 text-muted-foreground text-xs">
        <T>No log lines for this step.</T>
      </p>
    );
  }

  // A match deeper than the shown lines extends them, so searching never hides its own result.
  const shown = Math.max(limit, activeLine === null ? 0 : activeLine + 1);
  const hidden = Math.max(0, parse.lines.length - shown);
  const body: Array<ReactNode> = [];
  for (const row of rows) {
    if (row.kind === "group") {
      const { group } = row;
      const open = openGroups.has(group.index) || group.index === activeGroup;
      body.push(
        <div key={`g${group.index}`} role="row" className="flex">
          <span className="w-12 shrink-0 select-none pe-3 text-end text-muted-foreground/70">
            {group.number}
          </span>
          <button
            type="button"
            aria-expanded={open}
            onClick={() =>
              setOpenGroups((current) => {
                const next = new Set(current);
                if (open) next.delete(group.index);
                else next.add(group.index);
                return next;
              })
            }
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-left font-semibold hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-3 shrink-0 motion-safe:transition-transform motion-safe:duration-(--duration-fast)",
                open && "rotate-90",
              )}
            />
            <span className="truncate">{group.title}</span>
          </button>
        </div>,
      );
      continue;
    }
    if (row.lineIndex >= shown) break;
    const line = parse.lines[row.lineIndex];
    if (line === undefined) continue;
    if (line.group !== null && line.group !== activeGroup && !openGroups.has(line.group)) continue;
    const active = row.lineIndex === activeLine;
    body.push(
      <div
        key={`l${row.lineIndex}`}
        ref={active ? scrollToActive : undefined}
        role="row"
        className={cn("flex", LEVEL_CLASS[line.level], active && "ring-1 ring-warning ring-inset")}
      >
        <span className="w-12 shrink-0 select-none pe-3 text-end text-muted-foreground/70">
          {line.number}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 whitespace-pre-wrap break-all",
            line.group !== null && "ps-4",
          )}
        >
          <Highlighted text={line.text} query={query} active={active} />
        </span>
      </div>,
    );
  }

  return (
    <div className="overflow-x-auto bg-muted/30 py-2 font-mono text-xs leading-5">
      {log.data.truncated ? (
        <p className="px-4 pb-2 font-sans text-muted-foreground">
          {gt`The log is too long, so only its last lines are shown.`}
        </p>
      ) : null}
      <div role="table" aria-label={gt`Step log`}>
        {body}
      </div>
      {hidden === 0 ? null : (
        <div className="px-4 pt-2 font-sans">
          <Button variant="outline" size="xs" onClick={() => setLimit(shown + MORE_LINES)}>
            {gt`Show ${{ count: Math.min(hidden, MORE_LINES) }} more lines`}
          </Button>
        </div>
      )}
    </div>
  );
}
