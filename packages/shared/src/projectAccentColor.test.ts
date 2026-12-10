import { describe, expect, it } from "vite-plus/test";
import {
  nearestProjectIconColor,
  PROJECT_ICON_COLOR_HEX,
  resolveProjectAccentColor,
} from "./projectAccentColor.ts";

describe("resolveProjectAccentColor", () => {
  it("prefers the explicit project icon color", () => {
    const accent = resolveProjectAccentColor({
      title: "Any",
      projectIcon: { kind: "lucide", name: "folder", color: "orange" },
    });
    expect(accent).toEqual({ color: "orange", background: "#f97316", foreground: "#0a0a0a" });
  });

  it("darkens saturated hues so they keep white text", () => {
    const accent = resolveProjectAccentColor({
      title: "Any",
      projectIcon: { kind: "lucide", name: "folder", color: "purple" },
    });
    expect(accent).toEqual({ color: "purple", background: "#9333ea", foreground: "#ffffff" });
  });

  it("ranks accent color, icon color, image color, then the name", () => {
    const icon = { kind: "lucide", name: "folder", color: "orange" } as const;
    expect(
      resolveProjectAccentColor({
        title: "A",
        projectIcon: icon,
        accentColor: "blue",
        imageColor: "red",
      }).color,
    ).toBe("blue");
    expect(
      resolveProjectAccentColor({ title: "A", projectIcon: icon, imageColor: "red" }).color,
    ).toBe("orange");
    expect(resolveProjectAccentColor({ title: "A", imageColor: "red" }).color).toBe("red");
    expect(
      resolveProjectAccentColor({ title: "A", accentColor: null, imageColor: null }).color,
    ).toBe(resolveProjectAccentColor({ title: "A" }).color);
  });

  it("maps a hex to the nearest project icon color", () => {
    expect(nearestProjectIconColor("#ee3333")).toBe("red");
    expect(nearestProjectIconColor("#3355ee")).toBe("blue");
    expect(nearestProjectIconColor(PROJECT_ICON_COLOR_HEX.teal)).toBe("teal");
  });

  it("derives a stable color from the title", () => {
    const first = resolveProjectAccentColor({ title: "RenanCode" });
    expect(resolveProjectAccentColor({ title: "RenanCode", projectIcon: null })).toEqual(first);
  });

  it("keeps text contrast at 4.5:1 or better for every color", () => {
    const luminance = (hex: string) => {
      const channel = (offset: number) => {
        const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
        return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
    };
    for (const color of Object.keys(PROJECT_ICON_COLOR_HEX) as Array<
      keyof typeof PROJECT_ICON_COLOR_HEX
    >) {
      const accent = resolveProjectAccentColor({
        title: "Any",
        projectIcon: { kind: "lucide", name: "folder", color },
      });
      const [lighter, darker] = [luminance(accent.background), luminance(accent.foreground)].sort(
        (a, b) => b - a,
      );
      expect((lighter! + 0.05) / (darker! + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
