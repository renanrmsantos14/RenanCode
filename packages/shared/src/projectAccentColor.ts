import type { ProjectIconColor, ProjectIconOverride } from "@t3tools/contracts/project";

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

/** Tailwind 600-level shades, for colors whose 500 shade reaches no 4.5:1 with white text. */
const PROJECT_ICON_COLOR_HEX_600: Readonly<Record<ProjectIconColor, string>> = {
  gray: "#4b5563",
  red: "#dc2626",
  orange: "#ea580c",
  amber: "#d97706",
  yellow: "#ca8a04",
  lime: "#65a30d",
  green: "#16a34a",
  emerald: "#059669",
  teal: "#0d9488",
  cyan: "#0891b2",
  sky: "#0284c7",
  blue: "#2563eb",
  indigo: "#4f46e5",
  violet: "#7c3aed",
  purple: "#9333ea",
  fuchsia: "#c026d3",
  pink: "#db2777",
  rose: "#e11d48",
};

const MIN_TEXT_CONTRAST = 4.5;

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

function whiteTextContrast(background: string): number {
  return 1.05 / (relativeLuminance(background) + 0.05);
}

/** The stable icon color a project gets from its name, shared by every client. */
export function deriveProjectIconColor(title: string): ProjectIconColor {
  // Same result as toLocaleLowerCase("en-US"), without Hermes routing it through Java.
  const seed = title.normalize("NFKC").trim().toLowerCase() || "project";
  let index = 0;
  for (const glyph of seed) {
    index = (index * 31 + (glyph.codePointAt(0) ?? 0)) % DERIVED_COLORS.length;
  }
  return DERIVED_COLORS[index] ?? "blue";
}

function parseHex(hex: string): readonly [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

/** The project icon color whose 500-level hex is closest (RGB distance) to the given `#rrggbb`. */
export function nearestProjectIconColor(hex: string): ProjectIconColor {
  const [r, g, b] = parseHex(hex);
  let best: ProjectIconColor = "gray";
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const color of DERIVED_COLORS) {
    const [cr, cg, cb] = parseHex(PROJECT_ICON_COLOR_HEX[color]);
    const distance = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;
    if (distance < bestDistance) {
      best = color;
      bestDistance = distance;
    }
  }
  return best;
}

/** Priority: chosen accent, icon color, color read from the image, then the name hash. */
export function resolveProjectAccentColor(input: {
  readonly title: string;
  readonly projectIcon?: ProjectIconOverride | null | undefined;
  readonly accentColor?: ProjectIconColor | null | undefined;
  readonly imageColor?: ProjectIconColor | null | undefined;
}): ProjectAccentColor {
  const iconColor =
    input.projectIcon && "color" in input.projectIcon ? input.projectIcon.color : undefined;
  const color =
    input.accentColor ?? iconColor ?? input.imageColor ?? deriveProjectIconColor(input.title);
  // White text reads best on saturated bubbles; dark text only for light hues (yellow, green, cyan).
  const base = PROJECT_ICON_COLOR_HEX[color];
  if (whiteTextContrast(base) >= MIN_TEXT_CONTRAST) {
    return { color, background: base, foreground: "#ffffff" };
  }
  const darker = PROJECT_ICON_COLOR_HEX_600[color];
  if (whiteTextContrast(darker) >= MIN_TEXT_CONTRAST) {
    return { color, background: darker, foreground: "#ffffff" };
  }
  return { color, background: base, foreground: "#0a0a0a" };
}
