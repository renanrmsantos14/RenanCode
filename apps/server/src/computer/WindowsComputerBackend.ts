import {
  ComputerToolUnavailableError,
  type ComputerMouseButton,
} from "@t3tools/contracts/computer";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { CapturedScreen, ComputerBackend, KeyCombo, ScreenPoint } from "./ComputerBackend.ts";

// One long-lived PowerShell answers one base64 UTF-8 JSON request per line, so agent text is only
// data and an action costs milliseconds instead of a process and a C# compile. Points are physical
// pixels on the whole virtual screen, shifted so its top-left is 0,0 (monitors can sit above or left).
const SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
try {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class T3Computer {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint data; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] static extern short VkKeyScan(char c);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  static void Send(INPUT input) {
    if (SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT))) != 1)
      throw new InvalidOperationException("Windows blocked the input (SendInput error " + Marshal.GetLastWin32Error() + "). The lock screen, a UAC prompt and windows running as administrator ignore input from normal apps.");
  }
  static void Mouse(uint flags, int data) { var i = new INPUT { type = 0 }; i.u.mi.flags = flags; i.u.mi.data = unchecked((uint)data); Send(i); }
  static void Key(ushort vk, ushort scan, uint flags) { var i = new INPUT { type = 1 }; i.u.ki.vk = vk; i.u.ki.scan = scan; i.u.ki.flags = flags; Send(i); }
  public static int Left { get { return GetSystemMetrics(76); } }
  public static int Top { get { return GetSystemMetrics(77); } }
  public static void Click(int x, int y, int button, bool twice) {
    SetCursorPos(x + Left, y + Top);
    uint down = button == 3 ? 0x8u : button == 2 ? 0x20u : 0x2u;
    for (int n = 0; n < (twice ? 2 : 1); n++) { Mouse(down, 0); Mouse(down << 1, 0); Thread.Sleep(60); }
  }
  public static void Scroll(int x, int y, int dx, int dy) {
    SetCursorPos(x + Left, y + Top);
    for (int n = 0; n < Math.Abs(dy); n++) { Mouse(0x800, dy > 0 ? -120 : 120); Thread.Sleep(20); }
    for (int n = 0; n < Math.Abs(dx); n++) { Mouse(0x1000, dx > 0 ? 120 : -120); Thread.Sleep(20); }
  }
  public static void Type(string text) {
    foreach (char c in text.Replace("\r\n", "\n")) {
      if (c == '\n') { Key(0x0D, 0, 0); Key(0x0D, 0, 2); }
      else { Key(0, c, 4); Key(0, c, 6); }
      Thread.Sleep(8);
    }
  }
  static uint Extended(int vk) { return vk == 0x5B ? 1u : 0u; }
  public static void Press(int[] modifiers, int vk, string ch, bool extended) {
    int key = ch.Length == 1 ? VkKeyScan(ch[0]) & 0xFF : vk;
    if (key == 0xFF) throw new ArgumentException("The current keyboard layout has no key for " + ch + ".");
    uint flags = extended ? 1u : 0u;
    int pressed = 0;
    try {
      foreach (int m in modifiers) { Key((ushort)m, 0, Extended(m)); pressed++; }
      Key((ushort)key, 0, flags);
      Key((ushort)key, 0, flags | 2);
    } finally {
      for (int n = pressed - 1; n >= 0; n--) Key((ushort)modifiers[n], 0, Extended(modifiers[n]) | 2);
    }
  }
}
'@
try { $aware = [T3Computer]::SetProcessDpiAwarenessContext([IntPtr]-4) } catch { $aware = $false }
if (-not $aware) { [void][T3Computer]::SetProcessDPIAware() }
Add-Type -AssemblyName System.Drawing
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $r = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
    $out = ''
    switch ($r.op) {
      'geometry' { $out = "$([T3Computer]::GetSystemMetrics(78)) $([T3Computer]::GetSystemMetrics(79))" }
      'cursor' { $p = New-Object T3Computer+POINT; [void][T3Computer]::GetCursorPos([ref]$p); $out = "$($p.X - [T3Computer]::Left) $($p.Y - [T3Computer]::Top)" }
      'click' { [T3Computer]::Click([int]$r.x, [int]$r.y, [int]$r.button, [bool]$r.double) }
      'scroll' { [T3Computer]::Scroll([int]$r.x, [int]$r.y, [int]$r.dx, [int]$r.dy) }
      'type' { [T3Computer]::Type([string]$r.text) }
      'key' { [T3Computer]::Press([int[]]@($r.mods), [int]$r.vk, [string]$r.char, [bool]$r.extended) }
      'screenshot' {
        $shot = [System.Drawing.Bitmap]::new([int]$r.sw, [int]$r.sh)
        $g = [System.Drawing.Graphics]::FromImage($shot)
        $g.CopyFromScreen([T3Computer]::Left, [T3Computer]::Top, 0, 0, $shot.Size)
        $g.Dispose()
        if ($r.tw -ne $r.sw -or $r.th -ne $r.sh) {
          $small = [System.Drawing.Bitmap]::new([int]$r.tw, [int]$r.th)
          $g = [System.Drawing.Graphics]::FromImage($small)
          $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
          $g.DrawImage($shot, 0, 0, [int]$r.tw, [int]$r.th)
          $g.Dispose(); $shot.Dispose(); $shot = $small
        }
        $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
        $params = [System.Drawing.Imaging.EncoderParameters]::new(1)
        $params.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new([System.Drawing.Imaging.Encoder]::Quality, [long]75)
        $stream = [System.IO.MemoryStream]::new()
        $shot.Save($stream, $codec, $params)
        $shot.Dispose()
        $out = [Convert]::ToBase64String($stream.ToArray())
      }
      default { throw "Unknown computer operation: $($r.op)" }
    }
    [Console]::Out.WriteLine("ok $out")
  } catch { [Console]::Out.WriteLine('err ' + ($_.Exception.Message -replace '\s+', ' ')) }
}
`;

const ENCODED_SCRIPT = Buffer.from(SCRIPT, "utf16le").toString("base64");

const NAMED_VKS: Readonly<Record<string, { readonly vk: number; readonly extended?: true }>> = {
  enter: { vk: 0x0d },
  escape: { vk: 0x1b },
  tab: { vk: 0x09 },
  backspace: { vk: 0x08 },
  delete: { vk: 0x2e, extended: true },
  insert: { vk: 0x2d, extended: true },
  space: { vk: 0x20 },
  up: { vk: 0x26, extended: true },
  down: { vk: 0x28, extended: true },
  left: { vk: 0x25, extended: true },
  right: { vk: 0x27, extended: true },
  home: { vk: 0x24, extended: true },
  end: { vk: 0x23, extended: true },
  pageup: { vk: 0x21, extended: true },
  pagedown: { vk: 0x22, extended: true },
  capslock: { vk: 0x14 },
  printscreen: { vk: 0x2c },
  menu: { vk: 0x5d, extended: true },
};

const MODIFIER_VKS = { ctrl: 0x11, alt: 0x12, shift: 0x10, super: 0x5b } as const;

/**
 * Request for a key press. Letters, digits and punctuation go as characters so Windows maps
 * them through the active keyboard layout (ABNT2 and US differ).
 */
export function windowsKeyRequest(combo: KeyCombo) {
  const named = Object.hasOwn(NAMED_VKS, combo.key) ? NAMED_VKS[combo.key] : undefined;
  const fn = /^f(\d+)$/.exec(combo.key);
  const modifier = Object.hasOwn(MODIFIER_VKS, combo.key)
    ? MODIFIER_VKS[combo.key as keyof typeof MODIFIER_VKS]
    : undefined;
  const vk = named?.vk ?? modifier ?? (fn ? 0x6f + Number(fn[1]) : 0);
  return {
    op: "key",
    mods: combo.modifiers.map((modifier) => MODIFIER_VKS[modifier]),
    vk,
    char: vk === 0 ? combo.key : "",
    extended: named?.extended === true,
  };
}

const BUTTONS: Readonly<Record<ComputerMouseButton, number>> = { left: 1, middle: 2, right: 3 };

type Request = { readonly op: string } & Readonly<Record<string, unknown>>;

/** Sends one request to the PowerShell host and resolves with its one-line reply. */
export type WindowsHost = (
  request: Request,
  timeout: Duration.Input,
) => Effect.Effect<string, ComputerToolUnavailableError>;

function parsePair(out: string): [number, number] | undefined {
  const [a, b] = out.trim().split(/\s+/).map(Number);
  return Number.isFinite(a) && Number.isFinite(b) ? [a!, b!] : undefined;
}

const unavailable = (reason: string, cause?: unknown) =>
  new ComputerToolUnavailableError({ reason, ...(cause === undefined ? {} : { cause }) });

// CopyFromScreen and SendInput fail this way with no interactive desktop to draw on.
const NO_DESKTOP = /handle is invalid|access is denied/i;

/** The readable part of PowerShell's stderr, without the CLIXML records it can prepend. */
export function windowsErrorDetail(stderr: string): string {
  const text = stderr
    .replace(/^#< CLIXML\r?\n?/m, "")
    .replace(/<Objs\b[\s\S]*?<\/Objs>/g, "")
    .trim();
  return text.slice(0, 400) || "no output";
}

// Requests only carry strings, numbers, booleans and number arrays, so stringify cannot throw.
const encodeRequest = (request: Request) =>
  Buffer.from(JSON.stringify(request), "utf8").toString("base64");

const IDLE_TIMEOUT = Duration.minutes(2);

interface Session {
  readonly scope: Scope.Closeable;
  readonly requests: Queue.Queue<string>;
  readonly replies: Queue.Queue<string, Cause.Done>;
  readonly stderr: Ref.Ref<string>;
}

/**
 * Starts PowerShell on first use and keeps it for the next request. A timeout or crash ends the
 * process and the next request starts a fresh one; two idle minutes end it to give back memory.
 */
export const makeWindowsHost = Effect.fn("WindowsComputerBackend.makeHost")(function* (
  env: NodeJS.ProcessEnv,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const parent = yield* Effect.scope;
  const powershell = windowsPowerShellPath(env);
  const lock = yield* Semaphore.make(1);
  const current = yield* Ref.make(Option.none<Session>());
  const idle = yield* Ref.make(Option.none<Fiber.Fiber<void>>());

  const stop = Effect.gen(function* () {
    const session = yield* Ref.getAndSet(current, Option.none());
    if (Option.isSome(session)) yield* Scope.close(session.value.scope, Exit.void);
  });

  const start = Effect.gen(function* () {
    const scope = yield* Scope.fork(parent, "sequential");
    return yield* Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(
          powershell,
          [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
            ENCODED_SCRIPT,
          ],
          {
            env,
            extendEnv: false,
            detached: false,
            shell: false,
            stdin: "pipe",
            stdout: "pipe",
            stderr: "pipe",
          },
        ),
      );
      const requests = yield* Queue.unbounded<string>();
      const replies = yield* Queue.unbounded<string, Cause.Done>();
      const stderr = yield* Ref.make("");
      yield* Stream.fromQueue(requests).pipe(
        Stream.map((line) => `${line}\n`),
        Stream.encodeText,
        Stream.run(child.stdin),
        Effect.ignore,
        Effect.forkScoped,
      );
      yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach((line) => Queue.offer(replies, line)),
        Effect.ignore,
        Effect.ensuring(Queue.end(replies)),
        Effect.forkScoped,
      );
      yield* child.stderr.pipe(
        Stream.decodeText(),
        Stream.runForEach((text) => Ref.update(stderr, (seen) => (seen + text).slice(-4000))),
        Effect.ignore,
        Effect.forkScoped,
      );
      return { scope, requests, replies, stderr } satisfies Session;
    }).pipe(
      Effect.provideService(Scope.Scope, scope),
      Effect.onError(() => Scope.close(scope, Exit.void)),
      Effect.mapError((cause) =>
        unavailable(`Computer use could not start Windows PowerShell at ${powershell}.`, cause),
      ),
    );
  });

  const exchange = Effect.fn("WindowsComputerBackend.exchange")(function* (
    request: Request,
    timeout: Duration.Input,
  ) {
    const existing = yield* Ref.get(current);
    const session = Option.isSome(existing) ? existing.value : yield* start;
    yield* Ref.set(current, Option.some(session));
    yield* Queue.offer(session.requests, encodeRequest(request));
    const reply = yield* Queue.take(session.replies).pipe(
      Effect.timeoutOption(timeout),
      Effect.exit,
    );
    if (Exit.isFailure(reply) || Option.isNone(reply.value)) {
      const detail = windowsErrorDetail(yield* Ref.get(session.stderr));
      yield* stop;
      return yield* unavailable(
        Exit.isFailure(reply)
          ? `Windows PowerShell stopped: ${detail}`
          : `Computer ${request.op} timed out on Windows after ${Duration.format(Duration.fromInputUnsafe(timeout))}.`,
      );
    }
    const line = reply.value.value;
    if (line.startsWith("ok ")) return line.slice(3);
    const detail = line.replace(/^err /, "").slice(0, 400);
    return yield* unavailable(
      NO_DESKTOP.test(detail)
        ? `Windows has no unlocked desktop for this T3 Code server (${detail}). Unlock the screen, and run the server in the signed-in user's session rather than as a service.`
        : `Computer ${request.op} failed on Windows: ${detail}`,
    );
  });

  const restartIdleTimer = Effect.gen(function* () {
    const previous = yield* Ref.get(idle);
    if (Option.isSome(previous)) yield* Fiber.interrupt(previous.value);
    const timer = yield* Effect.sleep(IDLE_TIMEOUT).pipe(
      Effect.andThen(lock.withPermits(1)(stop)),
      Effect.forkIn(parent),
    );
    yield* Ref.set(idle, Option.some(timer));
  });

  // A reply left unread by an interrupted request would answer the next one, so start over.
  const host: WindowsHost = (request, timeout) =>
    lock.withPermits(1)(
      exchange(request, timeout).pipe(
        Effect.onInterrupt(() => stop),
        Effect.ensuring(restartIdleTimer),
      ),
    );
  return host;
});

const DEFAULT_TIMEOUT = Duration.seconds(30);

export function makeWindowsComputerBackend(host: WindowsHost): ComputerBackend {
  const run = (request: Request, timeout: Duration.Input = DEFAULT_TIMEOUT) =>
    Effect.suspend(() => host(request, timeout));

  const pair = (op: string, what: string) =>
    run({ op }).pipe(
      Effect.flatMap((out) => {
        const values = parsePair(out);
        return values === undefined
          ? Effect.fail(unavailable(`Windows reported an unreadable ${what}: "${out.trim()}".`))
          : Effect.succeed(values);
      }),
    );

  const at = (point: ScreenPoint) => ({ x: point.x, y: point.y });

  return {
    geometry: pair("geometry", "screen size").pipe(
      Effect.flatMap(([width, height]) =>
        width > 0 && height > 0
          ? Effect.succeed({ width, height })
          : Effect.fail(unavailable("Windows reported an empty screen.")),
      ),
    ),
    screenshot: (screen, target) =>
      run({
        op: "screenshot",
        sw: screen.width,
        sh: screen.height,
        tw: target.width,
        th: target.height,
      }).pipe(
        Effect.flatMap((out) => {
          const bytes = Buffer.from(out.trim(), "base64");
          return bytes.length === 0
            ? Effect.fail(unavailable("The screen capture came back empty."))
            : Effect.succeed({
                bytes,
                mimeType: "image/jpeg",
                width: target.width,
                height: target.height,
              } satisfies CapturedScreen);
        }),
      ),
    click: (point, button, double) =>
      run({ op: "click", ...at(point), button: BUTTONS[button], double }).pipe(Effect.asVoid),
    type: (text) =>
      run({ op: "type", text }, Duration.seconds(30 + Math.ceil(text.length * 0.015))).pipe(
        Effect.asVoid,
      ),
    key: (combo) => run(windowsKeyRequest(combo)).pipe(Effect.asVoid),
    scroll: (point, dx, dy) => run({ op: "scroll", ...at(point), dx, dy }).pipe(Effect.asVoid),
    cursor: pair("cursor", "pointer position").pipe(Effect.map(([x, y]) => ({ x, y }))),
  };
}
