import type { ActionsGraphState, ActionsJob, ActionsStatus } from "@t3tools/contracts";

import { aggregateActionsStatus } from "./actionsRun.logic";

export const NODE_SIZE = 56;
export const COLUMN_GAP = 120;
export const ROW_GAP = 64;
export const CANVAS_PADDING = 48;
/** Room under a node for its label and duration. */
export const LABEL_HEIGHT = 36;

const COLUMN_STEP = NODE_SIZE + COLUMN_GAP;
const ROW_STEP = NODE_SIZE + LABEL_HEIGHT + ROW_GAP;
/** Jobs of an unresolved graph that start this close together share a column. */
const SAME_START_WINDOW_MS = 5_000;

export interface ActionsGraphNode {
  readonly id: string;
  readonly label: string;
  readonly status: ActionsStatus;
  readonly jobs: ReadonlyArray<ActionsJob>;
  readonly matrix: { readonly done: number; readonly failed: number; readonly total: number } | null;
  readonly layer: number;
  readonly x: number;
  readonly y: number;
}

export interface ActionsGraphEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly path: string;
}

export interface ActionsGraphLayout {
  readonly nodes: ReadonlyArray<ActionsGraphNode>;
  readonly edges: ReadonlyArray<ActionsGraphEdge>;
  readonly width: number;
  readonly height: number;
}

interface DraftNode {
  readonly id: string;
  readonly label: string;
  readonly jobs: ActionsJob[];
  readonly needs: Set<string>;
}

const nodeIdOf = (job: ActionsJob) => job.matrixGroup ?? job.key ?? `job:${job.id}`;

function groupJobs(jobs: ReadonlyArray<ActionsJob>): DraftNode[] {
  const drafts = new Map<string, DraftNode>();
  for (const job of jobs) {
    const id = nodeIdOf(job);
    const existing = drafts.get(id);
    if (existing === undefined) {
      drafts.set(id, {
        id,
        label: job.matrixGroup ?? job.name,
        jobs: [job],
        needs: new Set(job.needs),
      });
    } else {
      existing.jobs.push(job);
      for (const need of job.needs) existing.needs.add(need);
    }
  }
  return [...drafts.values()];
}

export function edgePath(
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
): string {
  const startX = from.x + NODE_SIZE;
  const startY = from.y + NODE_SIZE / 2;
  const endX = to.x;
  const endY = to.y + NODE_SIZE / 2;
  const reach = Math.max(32, Math.abs(endX - startX) / 2);
  return `M ${startX} ${startY} C ${startX + reach} ${startY}, ${endX - reach} ${endY}, ${endX} ${endY}`;
}

/** Longest path from a root, so every job sits right of everything it waits for. */
function layersByNeeds(
  drafts: ReadonlyArray<DraftNode>,
  edges: ReadonlyArray<readonly [string, string]>,
): Map<string, number> {
  const predecessors = new Map<string, string[]>();
  for (const [from, to] of edges) predecessors.set(to, [...(predecessors.get(to) ?? []), from]);
  const layers = new Map<string, number>();
  const visiting = new Set<string>();
  const layerOf = (id: string): number => {
    const known = layers.get(id);
    if (known !== undefined) return known;
    // A cycle cannot come from a valid workflow; cut it rather than loop.
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const layer = Math.max(-1, ...(predecessors.get(id) ?? []).map(layerOf)) + 1;
    visiting.delete(id);
    layers.set(id, layer);
    return layer;
  };
  for (const draft of drafts) layerOf(draft.id);
  return layers;
}

function layersByStart(drafts: ReadonlyArray<DraftNode>): Map<string, number> {
  const startOf = (draft: DraftNode) => {
    const starts = draft.jobs.flatMap((job) =>
      job.startedAt === null ? [] : [Date.parse(job.startedAt)],
    );
    return starts.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...starts);
  };
  const ordered = drafts.toSorted((a, b) => startOf(a) - startOf(b));
  const layers = new Map<string, number>();
  let layer = 0;
  let anchor: number | null = null;
  for (const draft of ordered) {
    const start = startOf(draft);
    if (anchor !== null && start - anchor > SAME_START_WINDOW_MS) {
      layer += 1;
      anchor = start;
    } else if (anchor === null) {
      anchor = start;
    }
    layers.set(draft.id, layer);
  }
  return layers;
}

/**
 * Columns by longest path over `needs` (by start time when the graph is unresolved, with no
 * edges), rows by the average row of each job's predecessors, at a fixed spacing.
 */
export function layoutActionsGraph(
  jobs: ReadonlyArray<ActionsJob>,
  graph: ActionsGraphState,
): ActionsGraphLayout {
  const drafts = groupJobs(jobs);
  const ids = new Set(drafts.map((draft) => draft.id));
  const edgePairs =
    graph === "resolved"
      ? drafts.flatMap((draft) =>
          [...draft.needs]
            .filter((need) => need !== draft.id && ids.has(need))
            .map((need) => [need, draft.id] as const),
        )
      : [];
  const layers = graph === "resolved" ? layersByNeeds(drafts, edgePairs) : layersByStart(drafts);
  const layerCount = Math.max(-1, ...layers.values()) + 1;

  const rowOf = new Map<string, number>();
  const columns: DraftNode[][] = [];
  for (let layer = 0; layer < layerCount; layer += 1) {
    const members = drafts.filter((draft) => layers.get(draft.id) === layer);
    const barycenter = (draft: DraftNode) => {
      const rows = edgePairs.flatMap(([from, to]) =>
        to === draft.id ? [rowOf.get(from) ?? 0] : [],
      );
      return rows.length === 0 ? null : rows.reduce((sum, row) => sum + row, 0) / rows.length;
    };
    // Array.prototype.sort is stable, so equal or unrelated nodes keep the workflow's order.
    const sorted = members.toSorted((a, b) => {
      const left = barycenter(a);
      const right = barycenter(b);
      return left === null || right === null ? 0 : left - right;
    });
    sorted.forEach((draft, row) => rowOf.set(draft.id, row));
    columns.push(sorted);
  }

  const tallest = Math.max(1, ...columns.map((column) => column.length));
  const nodes = columns.flatMap((column, layer) =>
    column.map((draft, row): ActionsGraphNode => {
      const statuses = draft.jobs.map((job) => job.status);
      const grouped = draft.jobs.length > 1 || draft.jobs.some((job) => job.matrixGroup !== null);
      return {
        id: draft.id,
        label: draft.label,
        status: aggregateActionsStatus(statuses),
        jobs: draft.jobs,
        matrix: grouped
          ? {
              done: statuses.filter((status) => status === "success").length,
              failed: statuses.filter((status) => status === "failure").length,
              total: statuses.length,
            }
          : null,
        layer,
        x: CANVAS_PADDING + layer * COLUMN_STEP,
        y: CANVAS_PADDING + (row + (tallest - column.length) / 2) * ROW_STEP,
      };
    }),
  );
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges = edgePairs.flatMap(([from, to]) => {
    const source = byId.get(from);
    const target = byId.get(to);
    return source === undefined || target === undefined
      ? []
      : [{ id: `${from}->${to}`, from, to, path: edgePath(source, target) }];
  });
  return {
    nodes,
    edges,
    width: CANVAS_PADDING * 2 + Math.max(0, layerCount - 1) * COLUMN_STEP + NODE_SIZE,
    height: CANVAS_PADDING * 2 + (tallest - 1) * ROW_STEP + NODE_SIZE + LABEL_HEIGHT,
  };
}
