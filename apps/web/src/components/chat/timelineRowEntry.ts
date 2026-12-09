import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

const FRESH_WINDOW_MS = 15_000;

/**
 * Decides which message rows play the one-shot entry animation. The timeline is
 * virtualized, so a row mounting is not proof it is new: only rows that appear
 * after the baseline captured for a thread, below the last row already known,
 * and created moments ago animate. `done` forgets a row once it has played so
 * a remount never replays it.
 */
export function createTimelineRowEntryTracker() {
  let identity: string | null = null;
  let known = new Set<string>();
  const entering = new Map<string, "user" | "assistant">();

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
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index]!;
        if (known.has(row.id)) continue;
        known.add(row.id);
        const rowSide = side(row);
        if (rowSide === null || index < lastKnown) continue;
        const created = row.kind === "message" ? Date.parse(row.createdAt) : Number.NaN;
        if (Math.abs(now - created) <= FRESH_WINDOW_MS) entering.set(row.id, rowSide);
      }
    },
    entering: (id: string) => entering.get(id),
    done: (id: string) => {
      entering.delete(id);
    },
  };
}
