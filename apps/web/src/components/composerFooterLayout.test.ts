import { shouldUseCompactComposerFooter } from "./composerFooterLayout";
import { shouldUseCompactComposerUsage } from "./composerFooterLayout";
import { describe, expect, it } from "vite-plus/test";
import { resolveRestingComposerControlsLayout } from "./composerFooterLayout";

describe("progressive composer controls", () => {
  const measurement = {
    gap: 4,
    naturalFixedWidth: 140,
    minimumFixedWidth: 80,
    blockWidths: [80, 140],
    iconOnlyBlockWidths: [40, 60],
    overflowWidth: 24,
  };

  it("settles through fractional label-width changes at each threshold", () => {
    for (const hostWidth of [368, 288, 248]) {
      let previous = resolveRestingComposerControlsLayout({ ...measurement, hostWidth });
      for (let index = 0; index < 10; index += 1) {
        const next = resolveRestingComposerControlsLayout({
          ...measurement,
          hostWidth,
          previous,
          naturalFixedWidth: 140 + (index % 2) * 0.5,
        });
        if (index > 1) expect(next).toEqual(previous);
        previous = next;
      }
    }
  });
});

describe("shouldUseCompactComposerUsage", () => {
  it("keeps the usage meters where only the footer as a whole goes compact", () => {
    expect(shouldUseCompactComposerFooter(548)).toBe(true);
    expect(shouldUseCompactComposerUsage(548)).toBe(false);
    expect(shouldUseCompactComposerUsage(480)).toBe(false);
  });

  it("collapses to the icon only on narrow composers or when wide actions need the room", () => {
    expect(shouldUseCompactComposerUsage(479)).toBe(true);
    expect(shouldUseCompactComposerUsage(336)).toBe(true);
    expect(shouldUseCompactComposerUsage(700, { hasWideActions: true })).toBe(true);
    expect(shouldUseCompactComposerUsage(800, { hasWideActions: true })).toBe(false);
    expect(shouldUseCompactComposerUsage(null)).toBe(false);
  });
});
