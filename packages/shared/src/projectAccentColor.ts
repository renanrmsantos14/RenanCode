import type { ProjectIconColor, ProjectIconOverride } from "@t3tools/contracts";

/** Tailwind 500-level hex values for each project icon color. */
export const PROJECT_ICON_COLOR_HEX: Readonly<Record<ProjectIconColor, string>> = {
  gray: "#6b7280",
  red: "#ef4444",
  orange: "#f97316",
  amber: "#f59e0b",
  yellow: "#eab308",
  lime: "#84cc16",
  green: "#22c55e",
  emerald: "#10b981",
  teal: "#14b8a6",
  cyan: "#06b6d4",
  sky: "#0ea5e9",
  blue: "#3b82f6",
  indigo: "#6366f1",
  violet: "#8b5cf6",
  purple: "#a855f7",
  fuchsia: "#d946ef",
  pink: "#ec4899",
  rose: "#f43f5e",
};

// Same order and hash as the web sidebar monogram, so the bubble matches the project icon.
const DERIVED_COLORS = Object.keys(PROJECT_ICON_COLOR_HEX) as ProjectIconColor[];

export interface ProjectAccentColor {
  readonly color: ProjectIconColor;
  readonly background: string;
  readonly foreground: string;
}

function relativeLuminance(hex: string): number {
  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** Picks the better-contrasting of near-white and near-black for text over `background`. */
export function contrastForeground(background: string): "#ffffff" | "#0a0a0a" {
  const luminance = relativeLuminance(background);
  return 1.05 / (luminance + 0.05) >= (luminance + 0.05) / 0.053 ? "#ffffff" : "#0a0a0a";
}

export function resolveProjectAccentColor(input: {
  readonly title: string;
  readonly projectIcon?: ProjectIconOverride | null | undefined;
}): ProjectAccentColor {
  const explicit =
    input.projectIcon && "color" in input.projectIcon ? input.projectIcon.color : undefined;
  let color: ProjectIconColor;
  if (explicit) {
    color = explicit;
  } else {
    let index = 0;
    for (const char of input.title.normalize("NFKC").trim().toLocaleLowerCase("en-US") || "project") {
      index = (index * 31 + (char.codePointAt(0) ?? 0)) % DERIVED_COLORS.length;
    }
    color = DERIVED_COLORS[index] ?? "blue";
  }
  const background = PROJECT_ICON_COLOR_HEX[color];
  return { color, background, foreground: contrastForeground(background) };
}
