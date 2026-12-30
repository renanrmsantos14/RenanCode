import * as Application from "expo-application";
import Constants from "expo-constants";
import { File, Paths } from "expo-file-system";
import { getContentUriAsync } from "expo-file-system/legacy";
import * as IntentLauncher from "expo-intent-launcher";
import { getMessages, msg } from "gt-react-native";
import { AppState, Platform } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { type ApkRelease, apkReleasesFromFeed, pickNewerApkRelease } from "./apk-release";
import type { AppUpdateCheckState } from "./app-updates";

const FOREGROUND_RECHECK_AFTER_MS = 15 * 60 * 1000;
const FLAG_GRANT_READ_URI_PERMISSION = 1;

const apkUpdateRepo = Constants.expoConfig?.extra?.apkUpdateRepo as string | null | undefined;
let checkInFlight = false;
// Automatic checks stop asking about a version the user postponed this session.
let postponedVersionCode = 0;

export function isApkUpdateAvailable(): boolean {
  return Platform.OS === "android" && typeof apkUpdateRepo === "string";
}

async function getOk(url: string, accept: string): Promise<Response> {
  const response = await fetch(url, { headers: { Accept: accept } });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
  return response;
}

/** The public feed first: the anonymous API allows 60 calls an hour for the whole network. */
async function fetchNewerRelease(repo: string): Promise<ApkRelease | null> {
  const installed = Number(Application.nativeBuildVersion ?? 0);
  try {
    const feed = await getOk(`https://github.com/${repo}/releases.atom`, "application/atom+xml");
    const releases = apkReleasesFromFeed(await feed.text(), repo);
    if (releases.length > 0) {
      const newer = pickNewerApkRelease(releases, installed);
      if (!newer) return null;
      // The feed keeps listing the tag of a deleted release, whose APK is gone. One byte is enough to
      // tell; GitHub's signed download URL answers 401 to HEAD.
      const probe = await fetch(newer.apkUrl, { headers: { Range: "bytes=0-0" } });
      if (probe.ok) return newer;
    }
  } catch {
    // The API below may still answer, and reports its own failure.
  }
  const response = await getOk(
    `https://api.github.com/repos/${repo}/releases`,
    "application/vnd.github+json",
  );
  return pickNewerApkRelease(await response.json(), installed);
}

/** Checks GitHub for a newer APK and offers to install it; interactive checks also report "up to date" and errors. */
export async function runApkUpdateCheck({
  interactive,
  onStateChange,
}: {
  readonly interactive: boolean;
  readonly onStateChange?: (state: AppUpdateCheckState) => void;
}): Promise<void> {
  if (!isApkUpdateAvailable() || !apkUpdateRepo || checkInFlight) return;
  checkInFlight = true;
  onStateChange?.("checking");
  try {
    const release = await fetchNewerRelease(apkUpdateRepo);
    if (!release || (!interactive && release.versionCode <= postponedVersionCode)) {
      onStateChange?.(release ? "idle" : "current");
      return;
    }
    onStateChange?.("ready");
    const m = await getMessages();
    Dialog.confirm({
      title: m(msg("Update available")),
      message: m(msg`Version ${{ version: release.version }} is ready to install.`),
      cancelText: m(msg("Later")),
      confirmText: m(msg({ context: "verb, installs the app update" })`Update`),
      onCancel: () => {
        postponedVersionCode = release.versionCode;
        onStateChange?.("idle");
      },
      onConfirm: () => void installApk(release, onStateChange),
    });
  } catch (error) {
    onStateChange?.("idle");
    if (interactive) {
      await offerBrowserDownload(error, `https://github.com/${apkUpdateRepo}/releases`);
    }
  } finally {
    checkInFlight = false;
  }
}

async function installApk(
  release: ApkRelease,
  onStateChange: ((state: AppUpdateCheckState) => void) | undefined,
): Promise<void> {
  onStateChange?.("downloading");
  try {
    const file = await File.downloadFileAsync(
      release.apkUrl,
      new File(Paths.cache, `RenanCode-${release.version}.apk`),
      { idempotent: true },
    );
    await IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
      data: await getContentUriAsync(file.uri),
      flags: FLAG_GRANT_READ_URI_PERMISSION,
      type: "application/vnd.android.package-archive",
    });
    onStateChange?.("idle");
  } catch (error) {
    onStateChange?.("idle");
    await offerBrowserDownload(error, release.apkUrl);
  }
}

async function offerBrowserDownload(error: unknown, url: string): Promise<void> {
  const m = await getMessages();
  Dialog.confirm({
    title: m(msg("Update failed")),
    message: error instanceof Error ? error.message : String(error),
    confirmText: m(msg("Download in browser")),
    onConfirm: () => void tryOpenExternalUrl(url),
  });
}

/** Checks at launch and when the app is reopened after a long stay in the background; never on a timer. */
export function installApkUpdateChecks(): () => void {
  if (!isApkUpdateAvailable()) return () => undefined;
  void runApkUpdateCheck({ interactive: false });
  let backgroundedAtMs: number | null = null;
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "background") {
      backgroundedAtMs = Date.now();
      return;
    }
    if (state !== "active") return;
    const shouldCheck =
      backgroundedAtMs !== null && Date.now() - backgroundedAtMs >= FOREGROUND_RECHECK_AFTER_MS;
    backgroundedAtMs = null;
    if (shouldCheck) void runApkUpdateCheck({ interactive: false });
  });
  return () => subscription.remove();
}
