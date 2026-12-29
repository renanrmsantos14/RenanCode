import { resolveBrowserViewportLayout } from "./browserViewportLayout";
import { describe, expect, it } from "vite-plus/test";

import {
  resizeBrowserViewportFromRail,
  resolveHiddenBrowserViewportFitScale,
  resolveResponsiveBrowserViewportSize,
} from "./browserViewportLayout";

describe("resolveBrowserViewportLayout", () => {
  it("keeps an inset clear around the viewport without changing its aspect ratio", () => {
    const setting = { _tag: "preset", presetId: "iphone-12-pro", width: 390, height: 844 } as const;
    const inset = 28;
    const container = { width: 600, height: 700 };
    const layout = resolveBrowserViewportLayout(container, setting, 1.25, inset);
    const scaledInset = inset * 1.25 * layout.viewportScale;

    expect(layout.viewportWidth / layout.viewportHeight).toBeCloseTo(390 / 844, 5);
    expect(layout.viewportWidth / layout.viewportScale).toBeCloseTo(390 * 1.25, 5);
    expect(Number.isInteger(layout.viewportX) && Number.isInteger(layout.viewportY)).toBe(true);
    expect(layout.viewportY).toBeGreaterThanOrEqual(scaledInset);
    expect(layout.viewportY + layout.viewportHeight + scaledInset).toBeLessThanOrEqual(
      container.height + 1,
    );
  });

  it("keeps the grabbed rail under the pointer across centered layout boundaries", () => {
    const available = { width: 1120, height: 818 };
    expect(
      resizeBrowserViewportFromRail(
        { width: 1120, height: 818 },
        { x: -100, y: -50 },
        available,
        1,
        "southeast",
      ),
    ).toEqual({ width: 920, height: 718 });
    expect(
      resizeBrowserViewportFromRail(
        { width: 800, height: 600 },
        { x: 300, y: 0 },
        { width: 1200, height: 800 },
        1,
        "east",
      ),
    ).toEqual({ width: 1300, height: 600 });
    expect(
      resizeBrowserViewportFromRail(
        { width: 560, height: 409 },
        { x: -100, y: 0 },
        available,
        2,
        "east",
      ),
    ).toEqual({ width: 460, height: 409 });
  });

  it.each([
    { hidden: { width: 1440, height: 900 }, window: { width: 1840, height: 1016 }, scale: 1 },
    { hidden: { width: 3440, height: 1440 }, window: { width: 1720, height: 1016 }, scale: 0.5 },
  ])(
    "fits a $hidden.width x $hidden.height hidden guest in a $window.width x $window.height window",
    ({ hidden, window, scale }) => {
      expect(resolveHiddenBrowserViewportFitScale(hidden, window)).toBe(scale);
    },
  );

  it.each([
    ["dimension", { width: 1920, height: 1080 }, { width: 3840, height: 2086 }],
    ["area", { width: 1280, height: 800 }, { width: 3727, height: 2225 }],
  ])("keeps the panel's shape at the %s limit when zoomed out", (_limit, container, expected) => {
    expect(resolveResponsiveBrowserViewportSize(container, 0.25)).toEqual(expected);
  });
});
