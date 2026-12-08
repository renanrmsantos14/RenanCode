export interface GlassMaterial {
  readonly frost: number;
  readonly depth: number;
  readonly saturation: number;
  readonly tintAlpha: number;
  readonly gain: number;
  readonly contrast: number;
  readonly rim: number;
  readonly rimFrost: number;
}

export type AndroidGlassTier = "refraction" | "blur" | "solid";

const BASE = { frost: 6, depth: 2, saturation: 1.8, rim: 0.32, rimFrost: 0.08 } as const;

export const GLASS_MATERIAL_DARK: GlassMaterial = {
  ...BASE,
  tintAlpha: 0.06,
  gain: 0.86,
  contrast: 1,
};
export const GLASS_MATERIAL_LIGHT: GlassMaterial = {
  ...BASE,
  tintAlpha: 0.5,
  gain: 1,
  contrast: 0.9,
};
export const GLASS_ACCENT_TINT_ALPHA = 0.6;
// Lists of labels need a calmer backdrop than a bar: heavier frost, a weaker lens, and no sharp rim.
const PANEL = { frost: 16, depth: 1, rimFrost: 1 } as const;
const PANEL_TINT_ALPHA_DARK = 0.34;
const PANEL_TINT_ALPHA_LIGHT = 0.64;
export const GLASS_DARK_TINT = "#141418";
export const GLASS_LIGHT_TINT = "#ffffff";

export type GlassVariant = "regular" | "accent" | "panel";

export function glassMaterial(dark: boolean, variant: GlassVariant): GlassMaterial {
  const base = dark ? GLASS_MATERIAL_DARK : GLASS_MATERIAL_LIGHT;
  if (variant === "accent") return { ...base, tintAlpha: GLASS_ACCENT_TINT_ALPHA };
  if (variant === "panel") {
    return {
      ...base,
      ...PANEL,
      tintAlpha: dark ? PANEL_TINT_ALPHA_DARK : PANEL_TINT_ALPHA_LIGHT,
    };
  }
  return base;
}

export function androidGlassTier(apiLevel: number): AndroidGlassTier {
  if (apiLevel >= 33) return "refraction";
  if (apiLevel >= 31) return "blur";
  return "solid";
}
