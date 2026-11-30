// @effect-diagnostics nodeBuiltinImport:off processEnvInEffect:off - probes for Windows PowerShell and reads the real screen.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeChildProcess from "node:child_process";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";

import * as ProcessRunner from "../processRunner.ts";
import * as ComputerService from "./ComputerService.ts";
import { makeWindowsComputerBackend } from "./WindowsComputerBackend.ts";

// Only Windows has this PowerShell; the probe also gates the platform.
const supported =
  NodeChildProcess.spawnSync(windowsPowerShellPath(process.env), [
    "-NoProfile",
    "-Command",
    "exit 0",
  ]).status === 0;

const runnerLayer = ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer));

// Read-only on purpose: Windows has no private display, so these never click or type.
describe("Windows computer backend", () => {
  it.live.skipIf(!supported)("measures, captures and reads the pointer on the real screen", () =>
    Effect.gen(function* () {
      const runner = yield* ProcessRunner.ProcessRunner;
      const computer = yield* ComputerService.make(makeWindowsComputerBackend(runner, process.env));
      const shot = yield* computer.screenshot;
      expect(shot.screen.width).toBeGreaterThan(0);
      expect(Math.max(shot.screenshot.width, shot.screenshot.height)).toBeLessThanOrEqual(1568);
      const bytes = Buffer.from(shot.screenshot.data, "base64");
      expect([...bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
      const cursor = yield* computer.cursor;
      expect(cursor.x).toBeLessThanOrEqual(shot.screenshot.width);
      expect(cursor.y).toBeLessThanOrEqual(shot.screenshot.height);
    }).pipe(Effect.provide(runnerLayer)),
  );
});
