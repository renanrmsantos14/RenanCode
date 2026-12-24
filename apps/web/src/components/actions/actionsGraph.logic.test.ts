import type { ActionsJob } from "@t3tools/contracts/actions";
import { describe, expect, it } from "vite-plus/test";

import { layoutActionsGraph } from "./actionsGraph.logic";

let nextId = 1;
const job = (overrides: Partial<ActionsJob> & Pick<ActionsJob, "name">): ActionsJob => ({
  id: nextId++ as ActionsJob["id"],
  status: "success",
  startedAt: null,
  completedAt: null,
  runnerName: null,
  url: null,
  steps: [],
  key: overrides.name,
  matrixGroup: null,
  needs: [],
  ...overrides,
});

describe("layoutActionsGraph", () => {
  it("puts a job right of everything it needs, by longest path", () => {
    const layout = layoutActionsGraph(
      [
        job({ name: "deploy", needs: ["build", "test"] }),
        job({ name: "build" }),
        job({ name: "test", needs: ["build"] }),
      ],
      "resolved",
    );
    const layerOf = (id: string) => layout.nodes.find((node) => node.id === id)?.layer;
    expect([layerOf("build"), layerOf("test"), layerOf("deploy")]).toEqual([0, 1, 2]);
    expect(layout.edges.map((edge) => edge.id).toSorted()).toEqual([
      "build->deploy",
      "build->test",
      "test->deploy",
    ]);
    expect(layout.edges[0]?.path).toMatch(/^M [\d.]+ [\d.]+ C /);
  });

  it("orders a layer by the average row of its predecessors", () => {
    const layout = layoutActionsGraph(
      [
        job({ name: "a" }),
        job({ name: "b" }),
        job({ name: "after-b", needs: ["b"] }),
        job({ name: "after-a", needs: ["a"] }),
      ],
      "resolved",
    );
    const y = (id: string) => layout.nodes.find((node) => node.id === id)?.y ?? 0;
    expect(y("after-a")).toBeLessThan(y("after-b"));
  });

  it("groups matrix instances into one node with a counter", () => {
    const layout = layoutActionsGraph(
      [
        job({ name: "test (1)", key: "test", matrixGroup: "test" }),
        job({ name: "test (2)", key: "test", matrixGroup: "test", status: "failure" }),
        job({ name: "test (3)", key: "test", matrixGroup: "test" }),
        job({ name: "ship", needs: ["test"] }),
      ],
      "resolved",
    );
    const matrix = layout.nodes.find((node) => node.id === "test");
    expect(layout.nodes).toHaveLength(2);
    expect(matrix).toMatchObject({ status: "failure", matrix: { done: 2, failed: 1, total: 3 } });
    expect(layout.edges.map((edge) => edge.id)).toEqual(["test->ship"]);
  });

  it("ignores needs that name no job and survives a cycle", () => {
    const layout = layoutActionsGraph(
      [job({ name: "a", needs: ["ghost", "b"] }), job({ name: "b", needs: ["a"] })],
      "resolved",
    );
    expect(layout.nodes).toHaveLength(2);
    expect(layout.edges.every((edge) => edge.from !== "ghost")).toBe(true);
  });

  it("lays out an unresolved graph by start time with no edges", () => {
    const layout = layoutActionsGraph(
      [
        job({ name: "late", key: null, startedAt: "2026-12-04T10:05:00.000Z" }),
        job({ name: "first", key: null, startedAt: "2026-12-04T10:00:00.000Z" }),
        job({ name: "same", key: null, startedAt: "2026-12-04T10:00:02.000Z" }),
        job({ name: "queued", key: null, status: "queued" }),
      ],
      "unresolved",
    );
    const layerOf = (label: string) => layout.nodes.find((node) => node.label === label)?.layer;
    expect(layout.edges).toEqual([]);
    expect([layerOf("first"), layerOf("same"), layerOf("late"), layerOf("queued")]).toEqual([
      0, 0, 1, 2,
    ]);
  });

  it("returns an empty canvas for no jobs", () => {
    expect(layoutActionsGraph([], "resolved")).toMatchObject({ nodes: [], edges: [] });
  });
});
