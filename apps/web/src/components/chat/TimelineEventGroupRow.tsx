import { part, plural, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import { cn } from "~/lib/utils";
import { formatShortTimestamp } from "../../timestampFormat";
import type { MessagesTimelineRow, TimelineEventTurn } from "./MessagesTimeline.logic";
import type { EventTurnKind } from "./timelineEventGroups";

type EventGroupRow = Extract<MessagesTimelineRow, { kind: "event-group" }>;

const KIND_ORDER: ReadonlyArray<EventTurnKind> = [
  "ci-ok",
  "pr-updated",
  "delegated",
  "compaction",
  "failed",
  "other",
];

const DOT_CLASS: Record<EventTurnKind, string> = {
  "ci-ok": "bg-emerald-500",
  "pr-updated": "bg-orange-500",
  delegated: "bg-violet-500",
  compaction: "bg-sky-500",
  failed: "bg-red-500",
  other: "bg-muted-foreground/60",
};

function Chevron({ open }: { open: boolean }) {
  return (
    <ChevronRightIcon
      aria-hidden
      className={cn(
        "size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out",
        open && "rotate-90",
      )}
    />
  );
}

function timeRange(start: string, end: string, format: TimestampFormat) {
  const from = formatShortTimestamp(start, format);
  const to = formatShortTimestamp(end, format);
  return from === to ? from : `${from}–${to}`;
}

function EventItem({
  event,
  timestampFormat,
  renderRow,
}: {
  event: TimelineEventTurn;
  timestampFormat: TimestampFormat;
  renderRow: (row: MessagesTimelineRow) => ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const label =
    event.summary ??
    (event.kind === "compaction" ? gt`Resumed after context compaction` : gt`Background event`);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-start text-[12.5px] text-muted-foreground outline-none transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", DOT_CLASS[event.kind])} />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="shrink-0 tabular-nums opacity-70">
          {formatShortTimestamp(event.createdAt, timestampFormat)}
        </span>
        <Chevron open={open} />
      </button>
      {open ? (
        <div className="ms-3.5 mt-1 border-s border-border/60 ps-3 pt-1">
          {event.rows.map((row) => (
            <div key={row.id}>{renderRow(row)}</div>
          ))}
        </div>
      ) : null}
    </li>
  );
}

export function TimelineEventGroupRow({
  row,
  timestampFormat,
  renderRow,
}: {
  row: EventGroupRow;
  timestampFormat: TimestampFormat;
  renderRow: (row: MessagesTimelineRow) => ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const total = row.events.length;
  const counts = KIND_ORDER.map((kind) => ({
    kind,
    count: row.events.filter((event) => event.kind === kind).length,
  })).filter((entry) => entry.count > 0);
  const phrase = (kind: EventTurnKind, count: number) => {
    switch (kind) {
      case "ci-ok":
        return gt`${plural(
          { count },
          { one: part`${{ count }} green CI`, other: part`${{ count }} green CIs` },
        )}`;
      case "pr-updated":
        return gt`${plural(
          { count },
          { one: part`${{ count }} PR updated`, other: part`${{ count }} PRs updated` },
        )}`;
      case "delegated":
        return gt`${plural(
          { count },
          { one: part`${{ count }} task finished`, other: part`${{ count }} tasks finished` },
        )}`;
      case "compaction":
        return gt`${plural(
          { count },
          {
            one: part`${{ count }} resumption after compaction`,
            other: part`${{ count }} resumptions after compaction`,
          },
        )}`;
      case "failed":
        return gt`${plural(
          { count },
          { one: part`${{ count }} failure`, other: part`${{ count }} failures` },
        )}`;
      case "other":
        return gt`${plural(
          { count },
          { one: part`${{ count }} notice`, other: part`${{ count }} notices` },
        )}`;
    }
  };

  return (
    <div className="rounded-xl border border-border bg-muted/30">
      <button
        type="button"
        aria-expanded={open}
        data-scroll-anchor-ignore
        onClick={() => setOpen((value) => !value)}
        className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-start text-[12.5px] text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <span aria-hidden className="flex shrink-0 items-center gap-1">
          {row.events.map((event) => (
            <span key={event.id} className={cn("size-1.5 rounded-full", DOT_CLASS[event.kind])} />
          ))}
        </span>
        <span className="min-w-0 flex-1 truncate">
          <b className="font-semibold text-foreground">
            {gt`${plural(
              { count: total },
              { one: part`${{ count: total }} event`, other: part`${{ count: total }} events` },
            )}`}
          </b>
          {" · "}
          {counts.map((entry) => phrase(entry.kind, entry.count)).join(", ")}
        </span>
        <span className="shrink-0 tabular-nums opacity-70">
          {timeRange(row.createdAt, row.endedAt, timestampFormat)}
        </span>
        <Chevron open={open} />
      </button>
      {open ? (
        <ul className="m-0 list-none space-y-0.5 border-t border-border/60 p-1.5">
          {row.events.map((event) => (
            <EventItem
              key={event.id}
              event={event}
              timestampFormat={timestampFormat}
              renderRow={renderRow}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
