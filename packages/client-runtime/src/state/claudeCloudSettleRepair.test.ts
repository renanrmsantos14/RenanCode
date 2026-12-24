import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { planCloudSettleRepairs } from "./claudeCloudSettleRepair.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";

const DESKTOP = EnvironmentId.make("desktop");
const NOTEBOOK = EnvironmentId.make("notebook");
const SESSION = ThreadId.make("claude-cloud:session_1");
const EARLIER = DateTime.makeUnsafe("2026-12-01T10:00:00.000Z");
const LATER = DateTime.makeUnsafe("2026-12-02T10:00:00.000Z");

const base = v2ThreadShell;
const copy = (patch: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell => ({
  ...base,
  id: SESSION,
  status: "idle",
  activeRunId: null,
  pendingRuntimeRequest: null,
  ...patch,
});
const settled = (at: DateTime.Utc) => copy({ settledOverride: "settled", settledAt: at });
const shell = (
  environmentId: EnvironmentId,
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  options: { readonly live?: boolean; readonly trimmed?: boolean } = {},
) => ({
  environmentId,
  live: options.live ?? true,
  snapshot: {
    threads,
    ...(options.trimmed
      ? {
          olderSettled: {
            before: DateTime.formatIso(LATER),
            asOfSequence: 1,
            counts: [{ projectId: base.projectId, count: 3 }],
          },
        }
      : {}),
  },
});

describe("planCloudSettleRepairs", () => {
  it("settles the copy left open while another environment lists the session settled", () => {
    const plan = planCloudSettleRepairs([
      shell(DESKTOP, [settled(LATER)]),
      shell(NOTEBOOK, [copy()]),
    ]);
    expect(plan.settle).toEqual([
      {
        environmentId: NOTEBOOK,
        threadId: SESSION,
        triagedAtMs: 0,
        settledAtMs: DateTime.toEpochMillis(LATER),
      },
    ]);
    expect(plan.lookups).toEqual([]);
  });

  it("keeps a copy reopened after the other one was settled", () => {
    const plan = planCloudSettleRepairs([
      shell(DESKTOP, [settled(EARLIER)]),
      shell(NOTEBOOK, [copy({ settledOverride: "active", unsettledAt: LATER })]),
    ]);
    expect(plan).toEqual({ settle: [], lookups: [] });
  });

  it("leaves a working copy and a disconnected environment alone", () => {
    expect(
      planCloudSettleRepairs([
        shell(DESKTOP, [settled(LATER)]),
        shell(NOTEBOOK, [copy({ status: "running" })]),
      ]),
    ).toEqual({ settle: [], lookups: [] });
    expect(
      planCloudSettleRepairs([
        shell(DESKTOP, [settled(LATER)]),
        shell(NOTEBOOK, [copy()], { live: false }),
      ]),
    ).toEqual({ settle: [], lookups: [] });
  });

  it("asks an environment whose shell leaves older settled threads out", () => {
    const plan = planCloudSettleRepairs([
      shell(DESKTOP, [], { trimmed: true }),
      shell(NOTEBOOK, [copy()]),
    ]);
    expect(plan.settle).toEqual([]);
    expect(plan.lookups).toEqual([
      {
        environmentId: DESKTOP,
        threadId: SESSION,
        copies: [{ environmentId: NOTEBOOK, threadId: SESSION, triagedAtMs: 0 }],
      },
    ]);
  });

  it("asks nobody when every shell is complete or the session is not a cloud one", () => {
    expect(planCloudSettleRepairs([shell(DESKTOP, []), shell(NOTEBOOK, [copy()])])).toEqual({
      settle: [],
      lookups: [],
    });
    expect(
      planCloudSettleRepairs([
        shell(DESKTOP, [], { trimmed: true }),
        shell(NOTEBOOK, [copy({ id: ThreadId.make("local-thread") })]),
      ]),
    ).toEqual({ settle: [], lookups: [] });
  });
});
