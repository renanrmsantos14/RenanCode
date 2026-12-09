import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

const FRESH_WINDOW_MS = 15_000;
// A bit longer than the entry animation: a row that mounts later, such as one scrolled into view, stays still.
const ENTER_LIFETIME_MS = 1_000;

// The timeline is virtualized, so mounting is not proof a row is new: only rows
// after the thread's baseline, below the last known row, and created moments ago
// animate, once; `done` forgets them so a remount never replays.
export function createTimelineRowEntryTracker() {
  let identity: string | null = null;
  let known = new Set<string>();
  const entering = new Map<string, { side: "user" | "assistant"; at: number }>();

  const side = (row: MessagesTimelineRow) =>
    row.kind !== "message"
      ? null
      : row.message.role === "user"
        ? "user"
        : row.message.role === "assistant"
          ? "assistant"
          : null;

  return {
    sync(nextIdentity: string, rows: ReadonlyArray<MessagesTimelineRow>) {
      if (nextIdentity !== identity) {
        identity = nextIdentity;
        known = new Set(rows.map((row) => row.id));
        entering.clear();
        return;
      }
      let lastKnown = -1;
      for (let index = rows.length - 1; index >= 0; index--) {
        if (known.has(rows[index]!.id)) {
          lastKnown = index;
          break;
        }
      }
      const now = Date.now();
      for (const [id, entry] of entering) {
        if (now - entry.at > ENTER_LIFETIME_MS) entering.delete(id);
      }
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index]!;
        if (known.has(row.id)) continue;
        known.add(row.id);
        const rowSide = side(row);
        if (rowSide === null || index < lastKnown) continue;
        const created = row.kind === "message" ? Date.parse(row.createdAt) : Number.NaN;
        if (Math.abs(now - created) <= FRESH_WINDOW_MS)
          entering.set(row.id, { side: rowSide, at: now });
      }
    },
    entering: (id: string) => {
      const entry = entering.get(id);
      if (entry === undefined) return undefined;
      if (Date.now() - entry.at > ENTER_LIFETIME_MS) {
        entering.delete(id);
        return undefined;
      }
      return entry.side;
    },
    done: (id: string) => {
      entering.delete(id);
    },
  };
}
