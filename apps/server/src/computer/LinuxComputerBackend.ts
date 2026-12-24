import {
  ComputerToolUnavailableError,
  type ComputerMouseButton,
} from "@t3tools/contracts/computer";
import * as Effect from "effect/Effect";

import type { ProcessRunInput, ProcessRunner } from "../processRunner.ts";
import type {
  CapturedScreen,
  ComputerBackend,
  KeyCombo,
  ScreenPoint,
  ScreenSize,
} from "./ComputerBackend.ts";

type Runner = ProcessRunner["Service"];

const INSTALL_HINT = {
  xdotool: "xdotool (sudo apt install xdotool)",
  import: "ImageMagick (sudo apt install imagemagick)",
  grim: "grim (sudo apt install grim)",
} as const;

const XDOTOOL_KEYS: Readonly<Record<string, string>> = {
  enter: "Return",
  escape: "Escape",
  tab: "Tab",
  backspace: "BackSpace",
  delete: "Delete",
  insert: "Insert",
  space: "space",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  home: "Home",
  end: "End",
  pageup: "Page_Up",
  pagedown: "Page_Down",
  capslock: "Caps_Lock",
  printscreen: "Print",
  menu: "Menu",
  "`": "grave",
  "-": "minus",
  "=": "equal",
  "[": "bracketleft",
  "]": "bracketright",
  "\\": "backslash",
  ";": "semicolon",
  "'": "apostrophe",
  ",": "comma",
  ".": "period",
  "/": "slash",
  "+": "plus",
};

const XDOTOOL_BUTTONS: Readonly<Record<ComputerMouseButton, string>> = {
  left: "1",
  middle: "2",
  right: "3",
};

export function xdotoolKeyName(combo: KeyCombo): string {
  const key =
    XDOTOOL_KEYS[combo.key] ?? (/^f\d+$/.test(combo.key) ? combo.key.toUpperCase() : combo.key);
  return [...combo.modifiers, key].join("+");
}

/** Reads width and height from a PNG's IHDR chunk. */
export function pngSize(bytes: Uint8Array): ScreenSize | undefined {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

type Session = { readonly kind: "x11" } | { readonly kind: "wayland" } | { readonly kind: "none" };

export function detectSession(env: NodeJS.ProcessEnv): Session {
  if (env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === "wayland") return { kind: "wayland" };
  if (env.DISPLAY) return { kind: "x11" };
  return { kind: "none" };
}

const unavailable = (reason: string, cause?: unknown) =>
  new ComputerToolUnavailableError({ reason, ...(cause === undefined ? {} : { cause }) });

export function makeLinuxComputerBackend(runner: Runner, env: NodeJS.ProcessEnv): ComputerBackend {
  const session = detectSession(env);

  const run = (
    tool: keyof typeof INSTALL_HINT,
    args: ReadonlyArray<string>,
    options: Pick<ProcessRunInput, "onStdoutChunk" | "maxOutputBytes" | "timeout"> = {},
  ) =>
    runner.run({ command: tool, args, env, timeout: "15 seconds", ...options }).pipe(
      Effect.mapError((error) =>
        error._tag === "ProcessSpawnError"
          ? unavailable(`Computer use needs ${INSTALL_HINT[tool]} on the host.`, error)
          : unavailable(`${tool} failed: ${error.message}`, error),
      ),
      Effect.flatMap((output) =>
        output.code === 0
          ? Effect.succeed(output.stdout)
          : Effect.fail(
              unavailable(
                `${tool} exited with code ${output.code}: ${output.stderr.trim().slice(0, 400) || "no output"}`,
              ),
            ),
      ),
    );

  const capture = (tool: "import" | "grim", args: ReadonlyArray<string>) =>
    Effect.suspend(() => {
      const chunks: Uint8Array[] = [];
      return run(tool, args, {
        onStdoutChunk: (chunk) => chunks.push(chunk),
        maxOutputBytes: 64 * 1024 * 1024,
      }).pipe(Effect.map(() => Buffer.concat(chunks)));
    });

  const requireSession = (needsInput: boolean) => {
    switch (session.kind) {
      case "none":
        return Effect.fail(
          unavailable(
            "This T3 Code server has no graphical display (DISPLAY and WAYLAND_DISPLAY are unset), so there is no screen to see or control.",
          ),
        );
      case "wayland":
        return needsInput
          ? Effect.fail(
              unavailable(
                "Mouse and keyboard control is not supported on Wayland sessions yet; only computer_screenshot works. Log in with an X11 session to use it.",
              ),
            )
          : Effect.void;
      case "x11":
        return Effect.void;
    }
  };

  const xdotool = (args: ReadonlyArray<string>, timeout?: ProcessRunInput["timeout"]) =>
    requireSession(true).pipe(
      Effect.andThen(run("xdotool", args, timeout === undefined ? {} : { timeout })),
    );

  const geometry: ComputerBackend["geometry"] = Effect.gen(function* () {
    yield* requireSession(false);
    if (session.kind === "wayland") {
      const png = yield* capture("grim", ["-t", "png", "-l", "0", "-"]);
      const size = pngSize(png);
      if (size === undefined)
        return yield* unavailable("grim returned an image that is not a PNG.");
      return size;
    }
    const out = yield* run("xdotool", ["getdisplaygeometry"]);
    const [width, height] = out.trim().split(/\s+/).map(Number);
    if (!width || !height) {
      return yield* unavailable(`xdotool reported an unreadable screen size: "${out.trim()}".`);
    }
    return { width, height };
  });

  const screenshot: ComputerBackend["screenshot"] = Effect.fn("LinuxComputerBackend.screenshot")(
    function* (screen, target) {
      yield* requireSession(false);
      const resized = target.width !== screen.width || target.height !== screen.height;
      const bytes =
        session.kind === "wayland"
          ? yield* capture("grim", [
              "-t",
              "jpeg",
              "-q",
              "75",
              ...(resized ? ["-s", String(target.width / screen.width)] : []),
              "-",
            ])
          : yield* capture("import", [
              "-silent",
              "-window",
              "root",
              ...(resized ? ["-resize", `${target.width}x${target.height}!`] : []),
              "-quality",
              "75",
              "jpeg:-",
            ]);
      if (bytes.length === 0) return yield* unavailable("The screen capture came back empty.");
      return {
        bytes,
        mimeType: "image/jpeg",
        width: target.width,
        height: target.height,
      } satisfies CapturedScreen;
    },
  );

  const moveTo = (point: ScreenPoint) => ["mousemove", String(point.x), String(point.y)];

  return {
    geometry,
    screenshot,
    click: (point, button, double) =>
      xdotool([
        ...moveTo(point),
        "click",
        ...(double ? ["--repeat", "2", "--delay", "80"] : []),
        XDOTOOL_BUTTONS[button],
      ]).pipe(Effect.asVoid),
    type: (text) =>
      xdotool(
        ["type", "--clearmodifiers", "--delay", "8", "--", text],
        `${10 + Math.ceil(text.length * 0.015)} seconds`,
      ).pipe(Effect.asVoid),
    key: (combo) => xdotool(["key", "--clearmodifiers", xdotoolKeyName(combo)]).pipe(Effect.asVoid),
    scroll: (point, dx, dy) => {
      const wheel = (button: string, clicks: number) =>
        clicks === 0 ? [] : ["click", "--repeat", String(clicks), "--delay", "20", button];
      return xdotool([
        ...moveTo(point),
        ...wheel(dy > 0 ? "5" : "4", Math.abs(dy)),
        ...wheel(dx > 0 ? "7" : "6", Math.abs(dx)),
      ]).pipe(Effect.asVoid);
    },
    cursor: xdotool(["getmouselocation", "--shell"]).pipe(
      Effect.flatMap((out) => {
        const x = Number(/^X=(\d+)/m.exec(out)?.[1]);
        const y = Number(/^Y=(\d+)/m.exec(out)?.[1]);
        return Number.isFinite(x) && Number.isFinite(y)
          ? Effect.succeed({ x, y })
          : Effect.fail(
              unavailable(`xdotool reported an unreadable pointer position: "${out.trim()}".`),
            );
      }),
    ),
  };
}
