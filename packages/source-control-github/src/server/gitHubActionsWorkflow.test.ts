import { describe, expect, it } from "@effect/vitest";

import { normalizeActionsStatus, resolveWorkflowGraph } from "./gitHubActionsWorkflow.ts";

const place = (yaml: string, names: ReadonlyArray<string>) =>
  resolveWorkflowGraph(
    yaml,
    names.map((name, index) => ({ id: index + 1, name })),
  );

describe("resolveWorkflowGraph", () => {
  it("reads a single needs", () => {
    const result = place(
      `jobs:
  build:
    runs-on: ubuntu-latest
  test:
    needs: build
    runs-on: ubuntu-latest
`,
      ["build", "test"],
    );
    expect(result.graph).toBe("resolved");
    expect(result.jobs).toEqual([
      { id: 1, key: "build", matrixGroup: null, needs: [] },
      { id: 2, key: "test", matrixGroup: null, needs: ["build"] },
    ]);
  });

  it("reads an array of needs and matches the job's own name over its key", () => {
    const result = place(
      `jobs:
  lint:
    name: Lint code
  unit:
    name: Unit tests
  ship:
    name: Ship it
    needs: [lint, unit]
`,
      ["Lint code", "Unit tests", "Ship it"],
    );
    expect(result.jobs.map((job) => job.key)).toEqual(["lint", "unit", "ship"]);
    expect(result.jobs[2]?.needs).toEqual(["lint", "unit"]);
  });

  it("matches a matrix job named by a template and by its default name", () => {
    const result = place(
      `jobs:
  build:
    runs-on: ubuntu-latest
  test:
    name: Test on \${{ matrix.os }}
    needs: build
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest]
  e2e:
    needs: build
    strategy:
      matrix:
        shard: [1, 2]
`,
      ["build", "Test on ubuntu-latest", "Test on windows-latest", "e2e (1)", "e2e 2/2"],
    );
    expect(result.jobs.map((job) => [job.key, job.matrixGroup])).toEqual([
      ["build", null],
      ["test", "test"],
      ["test", "test"],
      ["e2e", "e2e"],
      ["e2e", "e2e"],
    ]);
    expect(result.jobs[1]?.needs).toEqual(["build"]);
  });

  it("matches a job by its key before a name that is only an expression", () => {
    const result = place(
      `jobs:
  lint:
    runs-on: ubuntu-latest
  test:
    name: \${{ matrix.label }}
    needs: lint
    strategy:
      matrix:
        label: [a, b]
`,
      ["lint", "a", "unknown"],
    );
    expect(result.jobs.map((job) => job.key)).toEqual(["lint", null, null]);
  });

  it("prefers the template with the longest literal text", () => {
    const result = place(
      `jobs:
  wide:
    name: Test \${{ matrix.a }}
    strategy:
      matrix:
        a: [1]
  narrow:
    name: Test on \${{ matrix.os }} with node \${{ matrix.node }}
    strategy:
      matrix:
        os: [linux]
`,
      ["Test on linux with node 22"],
    );
    expect(result.jobs.map((job) => job.key)).toEqual(["narrow"]);
  });

  it("matches the jobs of a reusable workflow to the caller's key", () => {
    const result = place(
      `jobs:
  setup:
    runs-on: ubuntu-latest
  call:
    uses: ./.github/workflows/reusable.yml
    needs: setup
`,
      ["setup", "call / build", "call / deploy"],
    );
    expect(result.graph).toBe("resolved");
    expect(result.jobs.map((job) => job.key)).toEqual(["setup", "call", "call"]);
    expect(result.jobs[1]?.needs).toEqual(["setup"]);
  });

  it("leaves a job the file does not name without a key", () => {
    const result = place(`jobs:\n  build:\n    runs-on: ubuntu-latest\n`, ["Unknown job"]);
    expect(result.graph).toBe("resolved");
    expect(result.jobs).toEqual([{ id: 1, key: null, matrixGroup: null, needs: [] }]);
  });

  it("is unresolved for invalid YAML and for a file without jobs", () => {
    for (const text of ["jobs: [unclosed\n  build: {", "name: only a name\n", ""]) {
      const result = place(text, ["build"]);
      expect(result.graph).toBe("unresolved");
      expect(result.jobs).toEqual([{ id: 1, key: null, matrixGroup: null, needs: [] }]);
    }
  });
});

describe("normalizeActionsStatus", () => {
  it.each([
    ["queued", null, "queued"],
    ["pending", null, "queued"],
    ["in_progress", null, "in_progress"],
    ["waiting", null, "waiting"],
    ["completed", "success", "success"],
    ["completed", "failure", "failure"],
    ["completed", "timed_out", "failure"],
    ["completed", "startup_failure", "failure"],
    ["completed", "cancelled", "cancelled"],
    ["completed", "skipped", "skipped"],
    ["completed", "action_required", "neutral"],
    ["completed", "neutral", "neutral"],
    ["completed", null, "neutral"],
    ["something_new", null, "neutral"],
  ] as const)("maps %s/%s to %s", (status, conclusion, expected) => {
    expect(normalizeActionsStatus(status, conclusion)).toBe(expected);
  });
});
