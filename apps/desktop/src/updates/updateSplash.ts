// oxlint-disable effecttsgo/node-builtin-import -- Must finish synchronously before quitAndInstall, which ends the process.
// Fork-only (RenanCode): the window shown while a Windows update is applied.
//
// The NSIS installer closes every process that runs from the install folder, so the splash
// cannot be an Electron window: it runs in a detached Windows PowerShell (WinForms) process
// instead. It closes when the new version's window appears, on click or Esc, or after 2 minutes.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { UPDATE_SPLASH_SPRITE_PNG_BASE64 } from "./updateSplashSprite.ts";

// Keep this free of "${": it is a template literal.
const SPLASH_SCRIPT = String.raw`param([string]$Sprite, [string]$From, [string]$To, [string]$ProcessName, [int]$OldPid)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
try {
  Add-Type -Namespace RenanCodeSplash -Name Dpi -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
  [void][RenanCodeSplash.Dpi]::SetProcessDPIAware()
} catch {}

$form = New-Object System.Windows.Forms.Form
# Read the DPI from the screen: CreateGraphics() on the form makes its handle and breaks CenterScreen.
$probe = [System.Drawing.Graphics]::FromHwnd([IntPtr]::Zero); $s = $probe.DpiX / 96; $probe.Dispose()
$W = [int](360 * $s); $H = [int](236 * $s)
$form.FormBorderStyle = 'None'
$form.StartPosition = 'CenterScreen'
$form.ClientSize = New-Object System.Drawing.Size($W, $H)
$form.TopMost = $true
$form.ShowInTaskbar = $false
$form.KeyPreview = $true
$form.Text = 'RenanCode'
$form.BackColor = [System.Drawing.Color]::FromArgb(17, 17, 20)
$form.GetType().GetProperty('DoubleBuffered', [Reflection.BindingFlags]'NonPublic,Instance').SetValue($form, $true, $null)

$r = [int](14 * $s)
$shape = New-Object System.Drawing.Drawing2D.GraphicsPath
$shape.AddArc(0, 0, 2 * $r, 2 * $r, 180, 90)
$shape.AddArc($W - 2 * $r, 0, 2 * $r, 2 * $r, 270, 90)
$shape.AddArc($W - 2 * $r, $H - 2 * $r, 2 * $r, 2 * $r, 0, 90)
$shape.AddArc(0, $H - 2 * $r, 2 * $r, 2 * $r, 90, 90)
$shape.CloseFigure()
$form.Region = New-Object System.Drawing.Region($shape)

$sheet = [System.Drawing.Image]::FromFile($Sprite)
$cell = $sheet.Height
$frames = [int]($sheet.Width / $cell)
$titleFont = New-Object System.Drawing.Font('Segoe UI Semibold', 15)
$subFont = New-Object System.Drawing.Font('Segoe UI', 9)
$white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(244, 244, 246))
$grey = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(143, 144, 161))
$track = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(36, 36, 42))
$accent = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(233, 135, 83))
$center = New-Object System.Drawing.StringFormat
$center.Alignment = 'Center'
$versions = 'v' + $From + '  ' + [char]0x2192 + '  v' + $To
$clock = [Diagnostics.Stopwatch]::StartNew()
$script:nextCheck = 1.0

$form.Add_Paint({
  param($sender, $e)
  $g = $e.Graphics
  $t = $clock.Elapsed.TotalSeconds
  $g.InterpolationMode = 'NearestNeighbor'
  $g.PixelOffsetMode = 'Half'
  $g.TextRenderingHint = 'AntiAliasGridFit'
  $size = [int](128 * $s)
  $i = [int][Math]::Floor($t * 6) % $frames
  $g.DrawImage($sheet, (New-Object System.Drawing.Rectangle([int](($W - $size) / 2), [int](24 * $s), $size, $size)), (New-Object System.Drawing.Rectangle(($i * $cell), 0, $cell, $cell)), [System.Drawing.GraphicsUnit]::Pixel)
  $g.DrawString('RenanCode', $titleFont, $white, (New-Object System.Drawing.RectangleF(0, (158 * $s), $W, (32 * $s))), $center)
  $g.DrawString($versions, $subFont, $grey, (New-Object System.Drawing.RectangleF(0, (190 * $s), $W, (20 * $s))), $center)
  $bh = [int][Math]::Max(3, 3 * $s)
  $g.FillRectangle($track, 0, ($H - $bh), $W, $bh)
  $seg = $W * 0.3
  $x = -$seg + (($t % 1.4) / 1.4) * ($W + $seg)
  $g.FillRectangle($accent, [single]$x, [single]($H - $bh), [single]$seg, [single]$bh)
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 33
$timer.Add_Tick({
  $form.Invalidate()
  $t = $clock.Elapsed.TotalSeconds
  if ($t -gt 120) { $form.Close(); return }
  if ($t -lt $script:nextCheck) { return }
  $script:nextCheck = $t + 0.5
  foreach ($p in [Diagnostics.Process]::GetProcessesByName($ProcessName)) {
    if ($p.Id -ne $OldPid -and $p.MainWindowHandle -ne [IntPtr]::Zero) { $form.Close(); return }
  }
})
$form.Add_MouseDown({ $form.Close() })
$form.Add_KeyDown({ param($sender, $e) if ($e.KeyCode -eq 'Escape') { $form.Close() } })
$form.Add_Shown({ $timer.Start(); $form.Activate() })
try {
  [System.Windows.Forms.Application]::Run($form)
} finally {
  $timer.Stop(); $sheet.Dispose()
  Remove-Item -LiteralPath (Split-Path -Parent $PSCommandPath) -Recurse -Force -ErrorAction SilentlyContinue
}
`;

/** Starts the splash; false when it could not, so the caller keeps the installer's own window. */
export function showWindowsUpdateSplash(input: {
  readonly fromVersion: string;
  readonly toVersion: string;
}): boolean {
  try {
    const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
    const powershell = NodePath.join(
      systemRoot,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    if (!NodeFS.existsSync(powershell)) return false;
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "renancode-update-splash-"));
    const scriptPath = NodePath.join(dir, "splash.ps1");
    const spritePath = NodePath.join(dir, "sprite.png");
    NodeFS.writeFileSync(scriptPath, SPLASH_SCRIPT, "utf8");
    NodeFS.writeFileSync(spritePath, Buffer.from(UPDATE_SPLASH_SPRITE_PNG_BASE64, "base64"));
    const quote = (value: string) => `'"${value.replaceAll("'", "''")}"'`;
    const args = [
      "'-NoProfile'",
      "'-NonInteractive'",
      "'-ExecutionPolicy'",
      "'Bypass'",
      "'-File'",
      quote(scriptPath),
      "'-Sprite'",
      quote(spritePath),
      "'-From'",
      quote(input.fromVersion),
      "'-To'",
      quote(input.toVersion),
      "'-ProcessName'",
      quote(NodePath.parse(process.execPath).name),
      "'-OldPid'",
      `'${process.pid}'`,
    ];
    // A detached PowerShell spawned from Node exits at once without running the script, so a
    // short-lived one hands the splash to Start-Process, which outlives both of them.
    const launcher = `Start-Process -FilePath '${powershell.replaceAll("'", "''")}' -WindowStyle Hidden -ArgumentList @(${args.join(",")})`;
    // Waits for the launcher (about a second): killed with the app, it would never reach Start-Process.
    const launched = NodeChildProcess.spawnSync(
      powershell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        Buffer.from(launcher, "utf16le").toString("base64"),
      ],
      { stdio: "ignore", windowsHide: true, timeout: 10_000 },
    );
    if (launched.status === 0) return true;
    NodeFS.rmSync(dir, { recursive: true, force: true });
    return false;
  } catch {
    return false;
  }
}
