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
export const GLASS_DARK_TINT = "#141418";
export const GLASS_LIGHT_TINT = "#ffffff";

export function glassMaterial(dark: boolean, variant: "regular" | "accent"): GlassMaterial {
  const base = dark ? GLASS_MATERIAL_DARK : GLASS_MATERIAL_LIGHT;
  return variant === "accent" ? { ...base, tintAlpha: GLASS_ACCENT_TINT_ALPHA } : base;
}

export function androidGlassTier(apiLevel: number): AndroidGlassTier {
  if (apiLevel >= 33) return "refraction";
  if (apiLevel >= 31) return "blur";
  return "solid";
}
