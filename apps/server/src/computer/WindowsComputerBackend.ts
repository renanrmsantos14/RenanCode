import { ComputerToolUnavailableError, type ComputerMouseButton } from "@t3tools/contracts";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import * as Effect from "effect/Effect";

import type { ProcessRunInput, ProcessRunner } from "../processRunner.ts";
import type { CapturedScreen, ComputerBackend, KeyCombo, ScreenPoint } from "./ComputerBackend.ts";

type Runner = ProcessRunner["Service"];

// Inputs travel in T3_CU_* environment variables, so the script stays a constant and agent text
// is never parsed as PowerShell. SetProcessDPIAware makes every size and point physical pixels.
// Progress off and UTF-8 out: otherwise stderr carries a CLIXML progress record and OEM-encoded text.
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
  public static void Click(int x, int y, int button, bool twice) {
    SetCursorPos(x, y);
    uint down = button == 3 ? 0x8u : button == 2 ? 0x20u : 0x2u;
    for (int n = 0; n < (twice ? 2 : 1); n++) { Mouse(down, 0); Mouse(down << 1, 0); Thread.Sleep(60); }
  }
  public static void Scroll(int x, int y, int dx, int dy) {
    SetCursorPos(x, y);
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
[void][T3Computer]::SetProcessDPIAware()
switch ($env:T3_CU_OP) {
  'geometry' { [Console]::Out.Write("$([T3Computer]::GetSystemMetrics(0)) $([T3Computer]::GetSystemMetrics(1))") }
  'cursor' { $p = New-Object T3Computer+POINT; [void][T3Computer]::GetCursorPos([ref]$p); [Console]::Out.Write("$($p.X) $($p.Y)") }
  'click' { [T3Computer]::Click([int]$env:T3_CU_X, [int]$env:T3_CU_Y, [int]$env:T3_CU_BUTTON, $env:T3_CU_DOUBLE -eq '1') }
  'scroll' { [T3Computer]::Scroll([int]$env:T3_CU_X, [int]$env:T3_CU_Y, [int]$env:T3_CU_DX, [int]$env:T3_CU_DY) }
  'type' { [T3Computer]::Type([string]$env:T3_CU_TEXT) }
  'key' { [T3Computer]::Press([int[]]@(([string]$env:T3_CU_MODS) -split ',' | Where-Object { $_ }), [int]$env:T3_CU_VK, [string]$env:T3_CU_CHAR, $env:T3_CU_EXT -eq '1') }
  'screenshot' {
    Add-Type -AssemblyName System.Drawing
    $sw = [int]$env:T3_CU_SW; $sh = [int]$env:T3_CU_SH; $tw = [int]$env:T3_CU_TW; $th = [int]$env:T3_CU_TH
    $shot = [System.Drawing.Bitmap]::new($sw, $sh)
    $g = [System.Drawing.Graphics]::FromImage($shot)
    $g.CopyFromScreen(0, 0, 0, 0, $shot.Size)
    $g.Dispose()
    if ($tw -ne $sw -or $th -ne $sh) {
      $small = [System.Drawing.Bitmap]::new($tw, $th)
      $g = [System.Drawing.Graphics]::FromImage($small)
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g.DrawImage($shot, 0, 0, $tw, $th)
      $g.Dispose(); $shot.Dispose(); $shot = $small
    }
    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
    $params = [System.Drawing.Imaging.EncoderParameters]::new(1)
    $params.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new([System.Drawing.Imaging.Encoder]::Quality, [long]75)
    $stream = [System.IO.MemoryStream]::new()
    $shot.Save($stream, $codec, $params)
    [Console]::Out.Write([Convert]::ToBase64String($stream.ToArray()))
  }
  default { throw "Unknown computer operation: $env:T3_CU_OP" }
}
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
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
 * Environment for a key press. Letters, digits and punctuation go as characters so Windows maps
 * them through the active keyboard layout (ABNT2 and US differ).
 */
export function windowsKeyEnv(combo: KeyCombo): Record<string, string> {
  const named = Object.hasOwn(NAMED_VKS, combo.key) ? NAMED_VKS[combo.key] : undefined;
  const fn = /^f(\d+)$/.exec(combo.key);
  const modifier = Object.hasOwn(MODIFIER_VKS, combo.key)
    ? MODIFIER_VKS[combo.key as keyof typeof MODIFIER_VKS]
    : undefined;
  const vk = named?.vk ?? modifier ?? (fn ? 0x6f + Number(fn[1]) : 0);
  return {
    T3_CU_MODS: combo.modifiers.map((modifier) => MODIFIER_VKS[modifier]).join(","),
    T3_CU_VK: String(vk),
    T3_CU_CHAR: vk === 0 ? combo.key : "",
    T3_CU_EXT: named?.extended ? "1" : "0",
  };
}

const BUTTONS: Readonly<Record<ComputerMouseButton, string>> = {
  left: "1",
  middle: "2",
  right: "3",
};

const pointEnv = (point: ScreenPoint) => ({ T3_CU_X: String(point.x), T3_CU_Y: String(point.y) });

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

export function makeWindowsComputerBackend(
  runner: Runner,
  env: NodeJS.ProcessEnv,
): ComputerBackend {
  const powershell = windowsPowerShellPath(env);

  const run = (
    op: string,
    values: Record<string, string> = {},
    options: Pick<ProcessRunInput, "maxOutputBytes" | "timeout"> = {},
  ) =>
    runner
      .run({
        command: powershell,
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-EncodedCommand",
          ENCODED_SCRIPT,
        ],
        env: { ...env, T3_CU_OP: op, ...values },
        timeout: "30 seconds",
        ...options,
      })
      .pipe(
        Effect.mapError((error) =>
          error._tag === "ProcessSpawnError"
            ? unavailable(
                `Computer use could not start Windows PowerShell at ${powershell}.`,
                error,
              )
            : unavailable(`PowerShell failed: ${error.message}`, error),
        ),
        Effect.flatMap((output) => {
          if (output.code === 0) return Effect.succeed(output.stdout);
          const detail = windowsErrorDetail(output.stderr);
          return Effect.fail(
            unavailable(
              NO_DESKTOP.test(detail)
                ? `Windows has no unlocked desktop for this T3 Code server (${detail}). Unlock the screen, and run the server in the signed-in user's session rather than as a service.`
                : `Computer ${op} failed on Windows: ${detail}`,
            ),
          );
        }),
      );

  const pair = (op: string, what: string) =>
    Effect.suspend(() => run(op)).pipe(
      Effect.flatMap((out) => {
        const values = parsePair(out);
        return values === undefined
          ? Effect.fail(unavailable(`Windows reported an unreadable ${what}: "${out.trim()}".`))
          : Effect.succeed(values);
      }),
    );

  return {
    geometry: pair("geometry", "screen size").pipe(
      Effect.flatMap(([width, height]) =>
        width > 0 && height > 0
          ? Effect.succeed({ width, height })
          : Effect.fail(unavailable("Windows reported an empty screen.")),
      ),
    ),
    screenshot: (screen, target) =>
      run(
        "screenshot",
        {
          T3_CU_SW: String(screen.width),
          T3_CU_SH: String(screen.height),
          T3_CU_TW: String(target.width),
          T3_CU_TH: String(target.height),
        },
        { maxOutputBytes: 64 * 1024 * 1024 },
      ).pipe(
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
      run("click", {
        ...pointEnv(point),
        T3_CU_BUTTON: BUTTONS[button],
        T3_CU_DOUBLE: double ? "1" : "0",
      }).pipe(Effect.asVoid),
    type: (text) =>
      run(
        "type",
        { T3_CU_TEXT: text },
        { timeout: `${30 + Math.ceil(text.length * 0.015)} seconds` },
      ).pipe(Effect.asVoid),
    key: (combo) => run("key", windowsKeyEnv(combo)).pipe(Effect.asVoid),
    scroll: (point, dx, dy) =>
      run("scroll", { ...pointEnv(point), T3_CU_DX: String(dx), T3_CU_DY: String(dy) }).pipe(
        Effect.asVoid,
      ),
    cursor: pair("cursor", "pointer position").pipe(Effect.map(([x, y]) => ({ x, y }))),
  };
}
