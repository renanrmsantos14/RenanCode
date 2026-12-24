import { useAtomValue } from "@effect/atom-react";
import type { ProjectIconColor } from "@t3tools/contracts/project";
import { isProjectFaviconFallbackUrl } from "@t3tools/shared/projectFavicon";
import { nearestProjectIconColor } from "@t3tools/shared/projectAccentColor";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useSyncExternalStore } from "react";

import { projectFaviconUrlAtom } from "./state/assets";
import type { ProjectFaviconProject } from "./components/ProjectFavicon";

const SAMPLE_SIZE = 16;
const MIN_CHROMA = 40;
const MIN_BRIGHTNESS = 40;

const cache = new Map<string, ProjectIconColor | null>();
const pending = new Set<string>();
const listeners = new Set<() => void>();

function toHex(channels: readonly number[]): string {
  return `#${channels.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
}

function dominantColor(image: HTMLImageElement): ProjectIconColor | null {
  const canvas = document.createElement("canvas");
  canvas.width = SAMPLE_SIZE;
  canvas.height = SAMPLE_SIZE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  // Throws when the image is cross-origin without CORS headers.
  const { data } = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  let red = 0;
  let green = 0;
  let blue = 0;
  let count = 0;
  for (let index = 0; index < data.length; index += 4) {
    const [r = 0, g = 0, b = 0, a = 0] = [
      data[index],
      data[index + 1],
      data[index + 2],
      data[index + 3],
    ];
    const max = Math.max(r, g, b);
    if (a < 128 || max < MIN_BRIGHTNESS || max - Math.min(r, g, b) < MIN_CHROMA) continue;
    red += r;
    green += g;
    blue += b;
    count += 1;
  }
  return count === 0
    ? null
    : nearestProjectIconColor(toHex([red / count, green / count, blue / count]));
}

function settle(src: string, color: ProjectIconColor | null) {
  cache.set(src, color);
  pending.delete(src);
  for (const listener of listeners) listener();
}

function requestImageColor(src: string) {
  if (cache.has(src) || pending.has(src)) return;
  pending.add(src);
  const image = new Image();
  image.onload = () => {
    try {
      settle(src, dominantColor(image));
    } catch {
      settle(src, null);
    }
  };
  image.onerror = () => settle(src, null);
  image.src = src;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const noFaviconUrlAtom = Atom.make<string | null>(null);

/** The icon color closest to the project's favicon hue; null without an image or when unreadable. */
export function useProjectImageColor(
  project: ProjectFaviconProject | null | undefined,
): ProjectIconColor | null {
  const faviconUrl = useAtomValue(
    project && !project.projectIcon
      ? projectFaviconUrlAtom({
          environmentId: project.environmentId,
          cwd: project.workspaceRoot,
          faviconPath: project.faviconPath,
        })
      : noFaviconUrlAtom,
  );
  const src = faviconUrl && !isProjectFaviconFallbackUrl(faviconUrl) ? faviconUrl : null;
  const color = useSyncExternalStore(
    subscribe,
    () => (src ? (cache.get(src) ?? null) : null),
    () => null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Starts the one-time image decode per URL; the result is published through the external store above.
  useEffect(() => {
    if (src) requestImageColor(src);
  }, [src]);
  return color;
}
