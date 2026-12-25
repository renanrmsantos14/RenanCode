import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { ProjectIconColor } from "@t3tools/contracts/project";
import { PROJECT_ICON_COLOR_HEX } from "@t3tools/shared/projectAccentColor";

import type { MessageResolver } from "./i18n/messages";
import { PROJECT_ICON_COLORS } from "./projectIconColors";

const PROJECT_COLOR_ACTION_PREFIX = "project-color:";
const PROJECT_COLOR_AUTOMATIC_ACTION = `${PROJECT_COLOR_ACTION_PREFIX}automatic`;

const swatchCache = new Map<ProjectIconColor, string>();

// 32px so Electron's native menu can show it at 16pt on Retina.
function swatchDataUrl(color: ProjectIconColor): string | undefined {
  const cached = swatchCache.get(color);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 32;
  const context = canvas.getContext("2d");
  if (!context) return undefined;
  context.fillStyle = PROJECT_ICON_COLOR_HEX[color];
  context.beginPath();
  context.arc(16, 16, 11, 0, Math.PI * 2);
  context.fill();
  const url = canvas.toDataURL("image/png");
  swatchCache.set(color, url);
  return url;
}

/** Submenu entries for choosing a project's accent color; ids start with `project-color:`. */
export function buildProjectColorMenuItems(input: {
  readonly current: ProjectIconColor | null | undefined;
  readonly automaticLabel: string;
  readonly resolve: MessageResolver;
}): ContextMenuItem[] {
  return [
    {
      id: PROJECT_COLOR_AUTOMATIC_ACTION,
      label: input.automaticLabel,
      checked: !input.current,
    },
    ...PROJECT_ICON_COLORS.map((option): ContextMenuItem => {
      const iconImage = swatchDataUrl(option.value);
      return {
        id: `${PROJECT_COLOR_ACTION_PREFIX}${option.value}`,
        label: input.resolve(option.label),
        checked: input.current === option.value,
        ...(iconImage === undefined ? {} : { iconImage }),
      };
    }),
  ];
}

export function parseProjectColorAction(id: string): ProjectIconColor | null | undefined {
  if (!id.startsWith(PROJECT_COLOR_ACTION_PREFIX)) return undefined;
  const value = id.slice(PROJECT_COLOR_ACTION_PREFIX.length);
  if (value === "automatic") return null;
  return PROJECT_ICON_COLORS.find((option) => option.value === value)?.value;
}
