// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/process-env-in-effect -- drives a private Xvfb display with real xdotool and polls its event log.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeChildProcess from "node:child_process";

import * as ProcessRunner from "../processRunner.ts";
import * as ComputerService from "./ComputerService.ts";
import { makeLinuxComputerBackend } from "./LinuxComputerBackend.ts";

const has = (command: string) =>
  NodeChildProcess.spawnSync("sh", ["-c", `command -v ${command}`]).status === 0;
// Xvfb and xdotool only exist on Linux hosts, so the tool probe also gates the platform.
const supported = ["Xvfb", "xdotool", "import", "xev"].every(has);

const runnerLayer = ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer));

/** Starts Xvfb on a free display it picks itself, so tests never touch the user's screen. */
function startXvfb(): Promise<{ display: string; process: NodeChildProcess.ChildProcess }> {
  return new Promise((resolve, reject) => {
    const xvfb = NodeChildProcess.spawn(
      "Xvfb",
      ["-displayfd", "3", "-screen", "0", "1600x1000x24", "-nolisten", "tcp"],
      { stdio: ["ignore", "ignore", "ignore", "pipe"] },
    );
    xvfb.once("error", reject);
    xvfb.stdio[3]!.once("data", (chunk: Buffer) =>
      resolve({ display: `:${chunk.toString().trim()}`, process: xvfb }),
    );
  });
}

describe("Linux computer backend on Xvfb", () => {
  let xvfb: NodeChildProcess.ChildProcess | undefined;
  let xev: NodeChildProcess.ChildProcess | undefined;
  let xevOutput = "";
  let env: NodeJS.ProcessEnv = {};

  beforeAll(async () => {
    if (!supported) return;
    const started = await startXvfb();
    xvfb = started.process;
    // Only DISPLAY reaches the backend; a stray WAYLAND_DISPLAY would switch it to Wayland.
    env = { PATH: process.env.PATH, HOME: process.env.HOME, DISPLAY: started.display };
    expect(env.DISPLAY).not.toBe(":0");
    xev = NodeChildProcess.spawn(
      "xev",
      ["-geometry", "400x300+100+100", "-event", "keyboard", "-event", "button"],
      {
        env,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    xev.stdout!.on("data", (chunk: Buffer) => {
      xevOutput += chunk.toString();
    });
    await new Promise<void>((resolve) => {
      const poll = () =>
        NodeChildProcess.spawnSync("xdotool", ["search", "--name", "Event Tester"], { env })
          .status === 0
          ? resolve()
          : setTimeout(poll, 50);
      poll();
    });
  });

  afterAll(() => {
    xev?.kill();
    xvfb?.kill();
  });

  const service = () =>
    Effect.gen(function* () {
      const runner = yield* ProcessRunner.ProcessRunner;
      return yield* ComputerService.make(makeLinuxComputerBackend(runner, env));
    });

  const waitForXev = (pattern: RegExp) =>
    Effect.promise(
      () =>
        new Promise<void>((resolve, reject) => {
          let attempts = 0;
          const poll = () =>
            pattern.test(xevOutput)
              ? resolve()
              : ++attempts > 200
                ? reject(new Error(`xev never printed ${pattern}:\n${xevOutput.slice(-2000)}`))
                : setTimeout(poll, 25);
          poll();
        }),
    );

  it.live.skipIf(!supported)("captures the screen scaled to the limit as JPEG", () =>
    Effect.gen(function* () {
      const computer = yield* service();
      const shot = yield* computer.screenshot;
      expect(shot.screen).toEqual({ width: 1600, height: 1000 });
      expect(shot.scale).toBeCloseTo(1568 / 1600);
      expect(shot.screenshot).toMatchObject({ mimeType: "image/jpeg", width: 1568, height: 980 });
      const bytes = Buffer.from(shot.screenshot.data, "base64");
      expect([...bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    }).pipe(Effect.provide(runnerLayer)),
  );

  it.live.skipIf(!supported)("clicks, types and presses keys in screenshot space", () =>
    Effect.gen(function* () {
      const computer = yield* service();
      const click = yield* computer.click({ x: 245, y: 245 }, "left", false);
      expect(click.done).toContain("Clicked left");
      const cursor = yield* computer.cursor;
      // 245 / 0.98 = 250 on screen, and back to 245 in the screenshot.
      expect({ x: cursor.x, y: cursor.y }).toEqual({ x: 245, y: 245 });
      yield* waitForXev(/ButtonPress[\s\S]*button 1/);

      yield* computer.type("hi");
      yield* waitForXev(/keysym 0x68, h\)[\s\S]*keysym 0x69, i\)/);

      yield* computer.key("ctrl+s");
      yield* waitForXev(/keysym 0xffe3, Control_L\)[\s\S]*keysym 0x73, s\)/);

      yield* computer.scroll({ x: 245, y: 245 }, 0, 2);
      yield* waitForXev(/button 5/);
    }).pipe(Effect.provide(runnerLayer)),
  );

  it.live.skipIf(!supported)("rejects combos it cannot press without touching the screen", () =>
    Effect.gen(function* () {
      const computer = yield* service();
      const error = yield* Effect.flip(computer.key("ctrl+a+b"));
      expect(error.reason).toContain("presses 2 keys");
    }).pipe(Effect.provide(runnerLayer)),
  );

  it.live.skipIf(!supported)("explains how to install a missing tool", () =>
    Effect.gen(function* () {
      const runner = yield* ProcessRunner.ProcessRunner;
      const computer = yield* ComputerService.make(
        makeLinuxComputerBackend(runner, { ...env, PATH: "/nonexistent" }),
      );
      const error = yield* Effect.flip(computer.cursor);
      expect(error.reason).toContain("sudo apt install xdotool");
    }).pipe(Effect.provide(runnerLayer)),
  );
});

describe("Linux computer backend without a display", () => {
  it.live("fails with a clear reason instead of hanging", () =>
    Effect.gen(function* () {
      const runner = yield* ProcessRunner.ProcessRunner;
      const computer = yield* ComputerService.make(
        makeLinuxComputerBackend(runner, { PATH: process.env.PATH }),
      );
      const error = yield* Effect.flip(computer.screenshot);
      expect(error.reason).toContain("no graphical display");
    }).pipe(Effect.provide(runnerLayer)),
  );
});
