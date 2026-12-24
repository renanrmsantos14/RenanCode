import { createMemoryHistory } from "@tanstack/react-router";
import type { ActionsJob, ActionsRun } from "@t3tools/contracts/actions";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { answerRpc, installFakeEnvironment, type FakeDriver } from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const AT = "2026-01-01T10:00:00.000Z";
const END = "2026-01-01T10:02:00.000Z";

const run: ActionsRun = {
  id: 501,
  host: "github.com",
  repository: "acme/app",
  workflowName: "CI",
  path: ".github/workflows/ci.yml",
  title: "Fix the build",
  runNumber: 42,
  attempt: 1,
  event: "push",
  branch: "main",
  headSha: "0123456789abcdef0123456789abcdef01234567",
  status: "failure",
  createdAt: AT,
  startedAt: AT,
  updatedAt: END,
  url: "https://github.com/acme/app/actions/runs/501",
  actor: "renan",
  commitMessage: "Fix the build",
  workflowId: 7,
};

const job = (
  id: number,
  key: string,
  status: ActionsJob["status"],
  needs: ReadonlyArray<string>,
): ActionsJob => ({
  id,
  name: key,
  status,
  startedAt: AT,
  completedAt: END,
  runnerName: null,
  url: null,
  steps: [{ number: 1, name: `Run ${key} step`, status, startedAt: AT, completedAt: END }],
  key,
  matrixGroup: null,
  needs,
});

it("lists runs, opens one with its jobs and annotations and shows a failed step's log", async () => {
  await page.viewport(1400, 900);
  using _environment = installFakeEnvironment([]);
  using _runs = answerRpc(WS_METHODS.actionsListRuns, () =>
    Effect.succeed({
      runs: [run],
      repositories: [{ host: "github.com", repository: "acme/app", nextPage: null, error: null }],
    }),
  );
  using _detail = answerRpc(WS_METHODS.actionsRunDetail, () =>
    Effect.succeed({
      run,
      jobs: [
        job(1, "build", "success", []),
        job(2, "test", "failure", ["build"]),
        job(3, "deploy", "skipped", ["test"]),
      ],
      graph: "resolved" as const,
      annotations: [
        {
          jobId: 2,
          jobName: "test",
          level: "failure" as const,
          message: "Process completed with exit code 1.",
          title: null,
          path: ".github/workflows/ci.yml",
          startLine: 12,
        },
      ],
    }),
  );
  using _log = answerRpc(WS_METHODS.actionsStepLog, () =>
    Effect.succeed({
      state: "ready" as const,
      lines: ["##[group]Run npm test", "npm test", "##[endgroup]", "##[error]npm test failed"],
      truncated: false,
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/actions"] }));
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });

  await expect.element(screen.getByRole("button", { name: "Open run CI #42" })).toBeVisible();
  await expect.element(screen.getByText("CI #42: Commit 0123456 pushed by renan")).toBeVisible();
  await expect.element(screen.getByText("1 run")).toBeVisible();
  await screen.getByRole("button", { name: "Open run CI #42" }).click();

  await expect.element(screen.getByRole("button", { name: "build, Success" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "test, Failed" })).toBeVisible();
  await expect
    .poll(() => document.querySelectorAll('[data-testid="actions-graph-edges"] path').length)
    .toBe(2);

  await expect.element(screen.getByText("Process completed with exit code 1.")).toBeVisible();
  await expect.element(screen.getByText(".github/workflows/ci.yml:12")).toBeVisible();

  await screen.getByRole("button", { name: "test, Failed" }).click();
  await expect.element(screen.getByTestId("actions-job-screen")).toBeVisible();
  await expect.element(screen.getByText("Run test step")).toBeVisible();
  // The failed step opens by itself; its group stays folded until opened.
  await expect.element(screen.getByText("npm test failed")).toBeVisible();
  await expect.element(screen.getByText("Run npm test")).toBeVisible();
  await screen.getByRole("button", { name: "Run npm test" }).click();
  await screen.getByRole("searchbox", { name: "Search logs" }).fill("failed");
  await expect.element(screen.getByText("1 of 1")).toBeVisible();
});
