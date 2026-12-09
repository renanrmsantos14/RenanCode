import { describe, expect, it } from "vite-plus/test";
import { resolveProjectAccentColor } from "./projectAccentColor.ts";

describe("resolveProjectAccentColor", () => {
  it("prefers the explicit project icon color", () => {
    const accent = resolveProjectAccentColor({
      title: "Any",
      projectIcon: { kind: "lucide", name: "folder", color: "orange" },
    });
    expect(accent).toEqual({ color: "orange", background: "#f97316", foreground: "#0a0a0a" });
  });

  it("derives a stable non-gray color from the title", () => {
    const first = resolveProjectAccentColor({ title: "RenanCode" });
    expect(resolveProjectAccentColor({ title: "RenanCode", projectIcon: null })).toEqual(first);
    expect(first.color).not.toBe("gray");
  });
});
