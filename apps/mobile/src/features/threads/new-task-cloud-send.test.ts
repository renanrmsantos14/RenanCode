import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";

import { sendNewTaskToClaudeCloud } from "./new-task-cloud-send";

const cloudThreadId = ThreadId.make("claude-cloud:session-1");

type Placement = {
  readonly placement: "cloud" | "local";
  readonly reason: string;
  readonly pushRequired: boolean;
};

function setup(options: {
  readonly placement?: AtomCommandResult<Placement, unknown>;
  readonly started?: AtomCommandResult<{ readonly threadId: ThreadId }, unknown>;
}) {
  const suggestPlacement = vi.fn(
    async () =>
      options.placement ??
      AsyncResult.success({ placement: "cloud" as const, reason: "", pushRequired: false }),
  );
  const startSession = vi.fn(
    async (_options: { readonly pushBranch: boolean }) =>
      options.started ?? AsyncResult.success({ threadId: cloudThreadId }),
  );
  const onStarted = vi.fn();
  const onFailure = vi.fn();
  return { suggestPlacement, startSession, onStarted, onFailure };
}

describe("sendNewTaskToClaudeCloud", () => {
  it("opens the cloud thread when a Claude cloud pick starts", async () => {
    const calls = setup({});
    await expect(
      sendNewTaskToClaudeCloud({ destination: { kind: "cloud" }, ...calls }),
    ).resolves.toBe("started");
    expect(calls.suggestPlacement).not.toHaveBeenCalled();
    expect(calls.startSession).toHaveBeenCalledWith({ pushBranch: false });
    expect(calls.onStarted).toHaveBeenCalledWith(cloudThreadId);
    expect(calls.onFailure).not.toHaveBeenCalled();
  });

  it("keeps the draft when a Claude cloud pick fails to start", async () => {
    const error = new Error("cloud down");
    const calls = setup({ started: AsyncResult.failure(Cause.fail(error)) });
    await expect(
      sendNewTaskToClaudeCloud({ destination: { kind: "cloud" }, ...calls }),
    ).resolves.toBe("stopped");
    expect(calls.onStarted).not.toHaveBeenCalled();
    expect(calls.onFailure).toHaveBeenCalledWith({ error, fallsBackToMachine: false });
  });

  it("starts an automatic task in the cloud with the push the placement asks for", async () => {
    const calls = setup({
      placement: AsyncResult.success({ placement: "cloud", reason: "", pushRequired: true }),
    });
    await expect(
      sendNewTaskToClaudeCloud({ destination: { kind: "suggest-placement" }, ...calls }),
    ).resolves.toBe("started");
    expect(calls.startSession).toHaveBeenCalledWith({ pushBranch: true });
    expect(calls.onStarted).toHaveBeenCalledWith(cloudThreadId);
  });

  it("runs an automatic task on the machine when the placement is local or fails", async () => {
    const placements: Array<AtomCommandResult<Placement, unknown>> = [
      AsyncResult.success({ placement: "local", reason: "", pushRequired: false }),
      AsyncResult.failure(Cause.fail(new Error("timeout"))),
    ];
    for (const placement of placements) {
      const calls = setup({ placement });
      await expect(
        sendNewTaskToClaudeCloud({ destination: { kind: "suggest-placement" }, ...calls }),
      ).resolves.toBe("machine");
      expect(calls.startSession).not.toHaveBeenCalled();
      expect(calls.onFailure).not.toHaveBeenCalled();
    }
  });

  it("falls back to the machine with a notice when an automatic cloud start fails", async () => {
    const error = new Error("cloud down");
    const calls = setup({ started: AsyncResult.failure(Cause.fail(error)) });
    await expect(
      sendNewTaskToClaudeCloud({ destination: { kind: "suggest-placement" }, ...calls }),
    ).resolves.toBe("machine");
    expect(calls.onStarted).not.toHaveBeenCalled();
    expect(calls.onFailure).toHaveBeenCalledWith({ error, fallsBackToMachine: true });
  });

  it("stops quietly when the start is interrupted", async () => {
    const calls = setup({ started: AsyncResult.failure(Cause.interrupt()) });
    await expect(
      sendNewTaskToClaudeCloud({ destination: { kind: "suggest-placement" }, ...calls }),
    ).resolves.toBe("stopped");
    expect(calls.onFailure).not.toHaveBeenCalled();
  });

  it("leaves machine tasks alone", async () => {
    const calls = setup({});
    await expect(
      sendNewTaskToClaudeCloud({ destination: { kind: "machine" }, ...calls }),
    ).resolves.toBe("machine");
    expect(calls.suggestPlacement).not.toHaveBeenCalled();
    expect(calls.startSession).not.toHaveBeenCalled();
  });
});
