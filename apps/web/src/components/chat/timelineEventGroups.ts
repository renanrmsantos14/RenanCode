import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { TimelineEntry } from "../../session-logic";

export type EventTurnKind =
  | "ci-ok"
  | "pr-updated"
  | "delegated"
  | "compaction"
  | "failed"
  | "other";

export interface EventTurnPlan {
  readonly runId: RunId;
  readonly kind: EventTurnKind;
  /** The notification's own one-line summary; null when the event has none (a compaction). */
  readonly summary: string | null;
  readonly createdAt: string;
  readonly endedAt: string;
  readonly entries: ReadonlyArray<TimelineEntry>;
}

export interface EventGroupPlan {
  readonly id: string;
  readonly events: ReadonlyArray<EventTurnPlan>;
  /** Stands where the group's entries were, so the surrounding rows derive as before. */
  readonly sentinel: Extract<TimelineEntry, { kind: "sent-message" }>;
}

const EVENT_GROUP_ID_PREFIX = "event-group:";

function entryRunId(entry: TimelineEntry): RunId | null {
  switch (entry.kind) {
    case "message":
      return entry.message.role === "assistant" ? (entry.message.runId ?? null) : null;
    case "proposed-plan":
      return entry.proposedPlan.runId;
    case "work":
      return entry.entry.runId ?? null;
    case "event":
      return entry.projectedItem.item.runId ?? null;
    default:
      return entry.runId;
  }
}

function entryEnd(entry: TimelineEntry): string {
  return entry.kind === "message" ? entry.message.updatedAt : entry.createdAt;
}

// Items that wait on the person, so they must stay where they can be seen.
const NEEDS_USER_ITEM_TYPES = new Set(["approval_request", "user_input_request"]);

const IMAGE_PATTERN = /!\[|<img\b/i;
const QUESTION_PATTERN = /[?？؟](?=[\s*_~)\]"'”’»]|$)/u;
const REQUEST_PATTERN =
  /(?<!\p{L})(?:responda|aprove|confirme|me (?:diga|avise|confirma)|(?:um|seu) ok|com você|(?:preciso|aguard\p{L}+|esper\p{L}+|falta) (?:(?:d[eoa]|[oa]) )?(?:seu|sua|você)|por favor|reply|let me know|please|(?:waiting (?:for|on)|need) you|your (?:ok|approval|go-ahead))(?!\p{L})/iu;

/** Errs toward true: a wrong guess shows a routine reply, a miss hides what the person must see. */
function replyNeedsPerson(text: string): boolean {
  if (IMAGE_PATTERN.test(text)) return true;
  const prose = text.replace(/```[\s\S]*?(?:```|$)/g, " ").replaceAll("`", "");
  return QUESTION_PATTERN.test(prose) || REQUEST_PATTERN.test(prose);
}

/**
 * The last answered turn before each message from the person, and the thread's last one. The
 * person may still be reading it, so sending a message must not fold it either.
 */
function lastAnsweredRunIds(entries: ReadonlyArray<TimelineEntry>): ReadonlySet<RunId> {
  const last = new Set<RunId>();
  let answered: RunId | null = null;
  for (const entry of entries) {
    if (entry.kind !== "message") continue;
    if (entry.message.role === "user") {
      if (answered !== null) last.add(answered);
      answered = null;
    } else if (entry.message.role === "assistant" && entry.message.text.trim() !== "") {
      answered = entry.message.runId ?? answered;
    }
  }
  if (answered !== null) last.add(answered);
  return last;
}

function classify(first: TimelineEntry): { kind: EventTurnKind; summary: string | null } | null {
  if (first.kind !== "work") return null;
  const work = first.entry;
  if (work.sourceActivityKind === "context-compaction") {
    return { kind: "compaction", summary: null };
  }
  if (work.itemType !== "notification") return null;
  const item = work.structuredPayload;
  if (item?.type !== "notification") return null;
  const source = item.source;
  const summary = item.summary.trim() || null;
  switch (source.kind) {
    case "subagent":
      // Subagent reports fold into the turn that launched them.
      return null;
    case "monitor": {
      const aboutPullRequest =
        source.pullRequest !== undefined || (source.otherPullRequests?.length ?? 0) > 0;
      if (!aboutPullRequest) return { kind: "other", summary };
      if (item.outcome === "completed") return { kind: "ci-ok", summary };
      if (item.outcome === "failed") return { kind: "failed", summary };
      if (item.outcome === "updated") return { kind: "pr-updated", summary };
      return { kind: "other", summary };
    }
    case "delegated_task":
    case "background_task":
    // Reached only when the report opens a run: a finished background command woke the agent.
    case "command":
      return { kind: item.outcome === "failed" ? "failed" : "delegated", summary };
    default:
      return { kind: "other", summary };
  }
}

/**
 * Settled turns that started from an event, not from the person, grouped when they are adjacent.
 * Turns whose reply the person has to see stay out.
 * Returns null when nothing groups. `rest` is the input with each group's entries replaced by one
 * sentinel entry, so the rows around a group derive exactly as they would without it.
 */
export function planEventTurnGroups(
  entries: ReadonlyArray<TimelineEntry>,
  blockedRunIds: ReadonlySet<RunId>,
): { readonly rest: TimelineEntry[]; readonly groups: ReadonlyArray<EventGroupPlan> } | null {
  const byRun = new Map<RunId, TimelineEntry[]>();
  // A turn the person prompted is theirs, even when it opens with a compaction.
  const promptedRunIds = new Set<RunId>();
  entries.forEach((entry, index) => {
    if (entry.kind === "message" && entry.message.role === "user" && entry.message.runId) {
      promptedRunIds.add(entry.message.runId);
    }
    const runId = entryRunId(entry);
    if (runId === null) return;
    const list = byRun.get(runId);
    if (list) list.push(entry);
    else {
      byRun.set(runId, [entry]);
      const before = entries[index - 1];
      if (before?.kind === "message" && before.message.role === "user") promptedRunIds.add(runId);
    }
  });

  const lastAnswered = lastAnsweredRunIds(entries);
  const plans = new Map<RunId, EventTurnPlan>();
  for (const [runId, runEntries] of byRun) {
    if (blockedRunIds.has(runId) || promptedRunIds.has(runId) || lastAnswered.has(runId)) continue;
    const first = runEntries[0]!;
    const found = classify(first);
    if (found === null) continue;
    let answered = false;
    let eligible = true;
    for (const entry of runEntries) {
      if (
        // Everything else is shown to the person on purpose: cards, renders, plans, sent messages.
        (entry.kind !== "message" && entry.kind !== "work" && entry.kind !== "event") ||
        (entry.kind === "work" &&
          (entry.entry.tone === "error" ||
            (entry.entry.itemType !== undefined &&
              NEEDS_USER_ITEM_TYPES.has(entry.entry.itemType)))) ||
        (entry.kind === "event" && NEEDS_USER_ITEM_TYPES.has(entry.projectedItem.item.type))
      ) {
        eligible = false;
        break;
      }
      if (entry.kind === "message") {
        if (entry.message.streaming || replyNeedsPerson(entry.message.text)) {
          eligible = false;
          break;
        }
        if (entry.message.role === "assistant" && entry.message.text.trim() !== "") answered = true;
      }
    }
    if (!eligible || !answered) continue;
    plans.set(runId, {
      runId,
      ...found,
      createdAt: first.createdAt,
      endedAt: runEntries.reduce((latest, entry) => {
        const end = entryEnd(entry);
        return end > latest ? end : latest;
      }, first.createdAt),
      entries: runEntries,
    });
  }
  if (plans.size === 0) return null;

  const rest: TimelineEntry[] = [];
  const groups: EventGroupPlan[] = [];
  let span: TimelineEntry[] = [];
  const flush = () => {
    if (span.length === 0) return;
    const order: RunId[] = [];
    for (const entry of span) {
      const runId = entryRunId(entry)!;
      if (!order.includes(runId)) order.push(runId);
    }
    const events = order.map((runId) => plans.get(runId)!);
    const id = `${EVENT_GROUP_ID_PREFIX}${order[0]}`;
    const last = span[span.length - 1]!;
    const sentinel: EventGroupPlan["sentinel"] = {
      kind: "sent-message",
      id,
      createdAt: span[0]!.createdAt,
      runId: null,
      text: "",
      ...(last.historyOrdinal === undefined ? {} : { historyOrdinal: last.historyOrdinal }),
    };
    groups.push({ id, events, sentinel });
    rest.push(sentinel);
    span = [];
  };
  for (const entry of entries) {
    const runId = entryRunId(entry);
    if (runId !== null && plans.has(runId)) span.push(entry);
    else {
      flush();
      rest.push(entry);
    }
  }
  flush();
  return { rest, groups };
}
