import {
  ComputerToolUnavailableError,
  type ComputerMouseButton,
  type ComputerScreenGeometry,
  type ComputerToolActionResult,
  type ComputerToolCursorResult,
  type ComputerToolScreenshotResult,
} from "@t3tools/contracts/computer";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

import { ProcessRunner } from "../processRunner.ts";
import {
  fitScreenshot,
  parseKeyCombo,
  screenshotToScreen,
  screenToScreenshot,
  type ComputerBackend,
  type ScreenPoint,
  type ScreenshotFit,
} from "./ComputerBackend.ts";
import { makeLinuxComputerBackend } from "./LinuxComputerBackend.ts";
import { makeWindowsComputerBackend, makeWindowsHost } from "./WindowsComputerBackend.ts";

/** Points agents send and receive are in screenshot pixels; the service maps them to the screen. */
export class ComputerService extends Context.Service<
  ComputerService,
  {
    readonly screenshot: Effect.Effect<ComputerToolScreenshotResult, ComputerToolUnavailableError>;
    readonly click: (
      point: ScreenPoint,
      button: ComputerMouseButton,
      double: boolean,
    ) => Effect.Effect<ComputerToolActionResult, ComputerToolUnavailableError>;
    readonly type: (
      text: string,
    ) => Effect.Effect<ComputerToolActionResult, ComputerToolUnavailableError>;
    readonly key: (
      combo: string,
    ) => Effect.Effect<ComputerToolActionResult, ComputerToolUnavailableError>;
    readonly scroll: (
      point: ScreenPoint,
      dx: number,
      dy: number,
    ) => Effect.Effect<ComputerToolActionResult, ComputerToolUnavailableError>;
    readonly cursor: Effect.Effect<ComputerToolCursorResult, ComputerToolUnavailableError>;
  }
>()("t3/computer/ComputerService") {}

const unsupportedBackend = (platform: string): ComputerBackend => {
  const fail = Effect.fail(
    new ComputerToolUnavailableError({
      reason: `Computer use is not available on ${platform} hosts yet; it currently supports Linux and Windows.`,
    }),
  );
  return {
    geometry: fail,
    screenshot: () => fail,
    click: () => fail,
    type: () => fail,
    key: () => fail,
    scroll: () => fail,
    cursor: fail,
  };
};

const geometryOf = (fit: ScreenshotFit): ComputerScreenGeometry => ({
  screen: { width: fit.screen.width, height: fit.screen.height },
  scale: fit.scale,
});

export const make = Effect.fn("ComputerService.make")(function* (backend: ComputerBackend) {
  // One input stream per host: interleaved clicks from two threads would race.
  const lock = yield* Semaphore.make(1);
  const exclusive = lock.withPermits(1);
  const fit = backend.geometry.pipe(Effect.map((screen) => fitScreenshot(screen)));

  const act = <A>(
    run: (fit: ScreenshotFit) => Effect.Effect<A, ComputerToolUnavailableError>,
    done: string,
  ) =>
    exclusive(
      Effect.gen(function* () {
        const current = yield* fit;
        yield* run(current);
        return { ...geometryOf(current), done } satisfies ComputerToolActionResult;
      }),
    );

  return ComputerService.of({
    screenshot: exclusive(
      Effect.gen(function* () {
        const current = yield* fit;
        const shot = yield* backend.screenshot(current.screen, current.shot);
        return {
          ...geometryOf(current),
          screenshot: {
            mimeType: shot.mimeType,
            data: Buffer.from(shot.bytes).toString("base64"),
            width: shot.width,
            height: shot.height,
          },
        } satisfies ComputerToolScreenshotResult;
      }),
    ),
    click: Effect.fn("ComputerService.click")(function* (point, button, double) {
      return yield* act(
        (current) => backend.click(screenshotToScreen(point, current), button, double),
        `${double ? "Double-clicked" : "Clicked"} ${button} at ${Math.round(point.x)},${Math.round(point.y)}.`,
      );
    }),
    type: Effect.fn("ComputerService.type")(function* (text) {
      return yield* act(() => backend.type(text), `Typed ${text.length} characters.`);
    }),
    key: Effect.fn("ComputerService.key")(function* (combo) {
      const parsed = parseKeyCombo(combo);
      if ("error" in parsed) {
        return yield* new ComputerToolUnavailableError({ reason: parsed.error });
      }
      return yield* act(() => backend.key(parsed), `Pressed ${combo}.`);
    }),
    scroll: Effect.fn("ComputerService.scroll")(function* (point, dx, dy) {
      return yield* act(
        (current) => backend.scroll(screenshotToScreen(point, current), dx, dy),
        `Scrolled dx=${dx} dy=${dy} at ${Math.round(point.x)},${Math.round(point.y)}.`,
      );
    }),
    cursor: exclusive(
      Effect.gen(function* () {
        const current = yield* fit;
        const point = screenToScreenshot(yield* backend.cursor, current);
        return { ...geometryOf(current), ...point } satisfies ComputerToolCursorResult;
      }),
    ),
  });
});

export const layer = Layer.effect(
  ComputerService,
  Effect.gen(function* () {
    const runner = yield* ProcessRunner;
    const platform = yield* HostProcess.Platform;
    const backend =
      platform === "linux"
        ? makeLinuxComputerBackend(runner, process.env)
        : platform === "win32"
          ? makeWindowsComputerBackend(yield* makeWindowsHost(process.env))
          : unsupportedBackend(platform === "darwin" ? "macOS" : platform);
    return yield* make(backend);
  }),
);
