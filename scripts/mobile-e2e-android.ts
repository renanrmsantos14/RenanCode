#!/usr/bin/env node
/**
 * Android E2E for CI (`pnpm e2e:mobile:android`). Runs inside the emulator-runner script with the
 * emulator already booted: starts one fixture server with the free `Replay (dev)` provider,
 * builds the debug APK, serves it from Metro, then plays the Maestro flow while recording the screen.
 * Artifacts land in `artifacts/mobile-e2e-android/`; the exit code is the flow's.
 * CI runs `--build-only` before booting the emulator and `--skip-build` inside it: building next to
 * a running emulator starves its vCPUs on hosted runners and the emulator dies mid-build.
 */
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - Host-side emulator automation uses Node subprocess and timing APIs directly.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import {
  buildShowcasePairingUrl,
  issuePairingCredential,
  resolveAndroidSdkRoot,
  startShowcaseEnvironments,
  stopProcess,
  waitForPort,
} from "./mobile-showcase.ts";
import { SHOWCASE_ENVIRONMENTS } from "./mobile-showcase-environment.ts";

const REPO_ROOT = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const MOBILE_ROOT = NodePath.join(REPO_ROOT, "apps/mobile");
const OUTPUT_DIR = NodePath.join(REPO_ROOT, "artifacts/mobile-e2e-android");
const FLOW_PATH = NodePath.join(MOBILE_ROOT, ".maestro/thread-enviar-mensagem.yaml");
const ANDROID_PACKAGE = "com.t3tools.t3code";
const APP_SCHEME = "t3code";
const DEV_CLIENT_LAUNCH_FLAGS = "disableOnboarding=1&disableFab=1&disableAutoLaunch=1";
const METRO_PORT = 8199;
const ANDROID_ABI = "x86_64";
const APK_PATH = NodePath.join(MOBILE_ROOT, "android/app/build/outputs/apk/debug/app-debug.apk");
const REMOTE_VIDEO_PATH = "/sdcard/fluxo.mp4";
const REPLAY_AGENT_PATH = NodePath.join(REPO_ROOT, "apps/server/scripts/dev-replay-agent.ts");
const DEV_REPLAY_INSTANCE_ID = "devReplay";
const ARGS = new Set(NodeProcess.argv.slice(2));

const ANDROID_SDK_ROOT = resolveAndroidSdkRoot(NodeProcess.env);
const ADB = NodePath.join(ANDROID_SDK_ROOT, "platform-tools/adb");
const MOBILE_BUILD_ENV = {
  ...NodeProcess.env,
  ANDROID_HOME: ANDROID_SDK_ROOT,
  APP_VARIANT: "production",
  EXPO_NO_GIT_STATUS: "1",
  NODE_ENV: "development",
};

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function log(message: string): void {
  NodeProcess.stdout.write(`[mobile-e2e-android] ${message}\n`);
}

function exited(child: NodeChildProcess.ChildProcess): Promise<number> {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => {
    child.once("exit", (code) => resolve(code ?? 1));
  });
}

async function runCommand(
  command: string,
  args: ReadonlyArray<string>,
  options: NodeChildProcess.SpawnOptions = {},
): Promise<void> {
  const child = NodeChildProcess.spawn(command, args, {
    cwd: REPO_ROOT,
    env: NodeProcess.env,
    stdio: "inherit",
    ...options,
  });
  const code = await new Promise<number | string>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (exitCode, signal) => resolve(exitCode ?? signal ?? "unknown"));
  });
  if (code !== 0) throw new Error(`${command} ${args.join(" ")} failed with ${String(code)}.`);
}

async function adb(args: ReadonlyArray<string>): Promise<void> {
  await runCommand(ADB, args);
}

/** The server only seeds `Replay (dev)` when it has a dev URL, so the fixture registers it itself. */
async function registerDevReplayProvider(baseDir: string): Promise<void> {
  const stateDir = NodePath.join(baseDir, "userdata");
  await NodeFSP.mkdir(stateDir, { recursive: true });
  const settings = {
    providerInstances: {
      [DEV_REPLAY_INSTANCE_ID]: {
        displayName: "Replay (dev)",
        driver: "acpRegistry",
        config: {
          source: "local",
          commandPath: NodeProcess.execPath,
          commandArgs: [REPLAY_AGENT_PATH],
        },
      },
    },
  };
  await NodeFSP.writeFile(
    NodePath.join(stateDir, "settings.json"),
    `${JSON.stringify(settings, null, 2)}\n`,
  );
}

async function buildApk(): Promise<void> {
  await runCommand("pnpm", ["exec", "expo", "prebuild", "--clean", "--platform", "android"], {
    cwd: MOBILE_ROOT,
    env: MOBILE_BUILD_ENV,
  });
  await runCommand(
    "./gradlew",
    ["app:assembleDebug", `-PreactNativeArchitectures=${ANDROID_ABI}`],
    { cwd: NodePath.join(MOBILE_ROOT, "android"), env: MOBILE_BUILD_ENV },
  );
}

function startMetro(logFd: number): NodeChildProcess.ChildProcess {
  return NodeChildProcess.spawn(
    "pnpm",
    ["exec", "expo", "start", "--dev-client", "--port", String(METRO_PORT)],
    {
      cwd: MOBILE_ROOT,
      env: { ...MOBILE_BUILD_ENV, CI: "1" },
      stdio: ["ignore", logFd, logFd],
    },
  );
}

async function prepareApp(): Promise<void> {
  const preferences = `<?xml version="1.0" encoding="utf-8" standalone="yes" ?>
<map>
  <boolean name="motionGestureEnabled" value="false" />
  <boolean name="touchGestureEnabled" value="false" />
  <boolean name="keyCommandsEnabled" value="false" />
</map>`;
  const encoded = Buffer.from(preferences).toString("base64");
  await adb(["install", "-r", "-t", APK_PATH]);
  await adb(["shell", "pm", "grant", ANDROID_PACKAGE, "android.permission.POST_NOTIFICATIONS"]);
  await adb([
    "shell",
    `run-as ${ANDROID_PACKAGE} sh -c 'mkdir -p shared_prefs && printf %s ${encoded} | base64 -d > shared_prefs/expo.modules.devmenu.sharedpreferences.xml'`,
  ]);
  await adb(["reverse", `tcp:${METRO_PORT}`, `tcp:${METRO_PORT}`]);
}

async function openDevClient(): Promise<void> {
  const metroUrl = encodeURIComponent(`http://127.0.0.1:${METRO_PORT}?disableOnboarding=1`);
  await adb([
    "shell",
    "am",
    "start",
    "-W",
    "-a",
    "android.intent.action.VIEW",
    "-d",
    `'${APP_SCHEME}://expo-development-client/?url=${metroUrl}&${DEV_CLIENT_LAUNCH_FLAGS}'`,
    ANDROID_PACKAGE,
  ]);
}

async function runMaestro(pairingLink: string): Promise<number> {
  const logStream = NodeFS.createWriteStream(NodePath.join(OUTPUT_DIR, "maestro.log"));
  const child = NodeChildProcess.spawn(
    "maestro",
    [
      "test",
      "--test-output-dir",
      NodePath.join(OUTPUT_DIR, "maestro"),
      "--debug-output",
      NodePath.join(OUTPUT_DIR, "maestro-debug"),
      "-e",
      `PAIRING_LINK=${pairingLink}`,
      "-e",
      `SCREENSHOT_DIR=${OUTPUT_DIR}`,
      FLOW_PATH,
    ],
    { cwd: REPO_ROOT, env: NodeProcess.env, stdio: ["ignore", "pipe", "pipe"] },
  );
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk: Buffer) => {
      logStream.write(chunk);
      NodeProcess.stdout.write(chunk);
    });
  }
  const code = await exited(child);
  await new Promise<void>((resolve) => logStream.end(resolve));
  return code;
}

async function main(): Promise<void> {
  if (ARGS.has("--build-only")) {
    log("Building the debug APK.");
    await buildApk();
    return;
  }
  await NodeFSP.mkdir(OUTPUT_DIR, { recursive: true });

  const servers: NodeChildProcess.ChildProcess[] = [];
  const metroLogFd = NodeFS.openSync(NodePath.join(OUTPUT_DIR, "metro.log"), "w");
  let metro: NodeChildProcess.ChildProcess | null = null;
  let recorder: NodeChildProcess.ChildProcess | null = null;
  let exitCode = 1;

  try {
    const rootDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-mobile-e2e-"));
    const environment = SHOWCASE_ENVIRONMENTS[0];
    await registerDevReplayProvider(NodePath.join(rootDir, "environments", environment.id));

    log("Starting the fixture server.");
    const [started] = await startShowcaseEnvironments(rootDir, (server) => servers.push(server), [
      environment,
    ]);
    if (!started) throw new Error("The fixture server did not start.");
    const credential = await issuePairingCredential(started.baseDir);
    const pairingUrl = buildShowcasePairingUrl("127.0.0.1", started.port, credential);
    const pairingLink = `${APP_SCHEME}://connections/new?${new URLSearchParams({
      pairingUrl,
      autoConnect: "1",
    })}`;

    if (!ARGS.has("--skip-build")) {
      log("Building the debug APK.");
      await buildApk();
    }

    log("Starting Metro.");
    metro = startMetro(metroLogFd);
    await waitForPort(METRO_PORT, "Metro", 120_000);
    await runCommand("curl", [
      "--fail",
      "--silent",
      "--show-error",
      "--output",
      "/dev/null",
      `http://127.0.0.1:${METRO_PORT}/apps/mobile/index.bundle?platform=android&dev=true&minify=false`,
    ]);

    log("Installing and opening the app.");
    await prepareApp();
    await adb(["reverse", `tcp:${started.port}`, `tcp:${started.port}`]);
    await openDevClient();

    recorder = NodeChildProcess.spawn(
      ADB,
      ["shell", "screenrecord", "--time-limit", "180", "--bit-rate", "6000000", REMOTE_VIDEO_PATH],
      { stdio: "ignore" },
    );
    log("Running the Maestro flow.");
    exitCode = await runMaestro(pairingLink);
  } catch (error) {
    NodeProcess.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    exitCode = 1;
  } finally {
    if (recorder) {
      await runCommand(ADB, ["shell", "pkill", "-2", "screenrecord"]).catch(() => undefined);
      await Promise.race([exited(recorder), delay(10_000)]);
      await delay(2_000);
      await runCommand(ADB, [
        "pull",
        REMOTE_VIDEO_PATH,
        NodePath.join(OUTPUT_DIR, "fluxo.mp4"),
      ]).catch((error: unknown) => log(`Could not pull the recording: ${String(error)}`));
      await stopProcess(recorder);
    }
    if (metro) await stopProcess(metro);
    for (const server of servers) await stopProcess(server);
    NodeFS.closeSync(metroLogFd);
  }
  NodeProcess.exit(exitCode);
}

void main();
