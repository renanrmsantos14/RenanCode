import { describe, expect, it } from "@effect/vitest";

import {
  fitScreenshot,
  parseKeyCombo,
  screenshotToScreen,
  screenToScreenshot,
} from "./ComputerBackend.ts";
import { detectSession, pngSize, xdotoolKeyName } from "./LinuxComputerBackend.ts";

describe("fitScreenshot", () => {
  it("keeps screens that already fit at scale 1", () => {
    expect(fitScreenshot({ width: 1280, height: 800 })).toEqual({
      screen: { width: 1280, height: 800 },
      shot: { width: 1280, height: 800 },
      scale: 1,
    });
  });

  it("shrinks the longest side to the limit and keeps the aspect ratio", () => {
    const fit = fitScreenshot({ width: 3840, height: 2160 });
    expect(fit.shot).toEqual({ width: 1568, height: 882 });
    expect(fit.scale).toBeCloseTo(1568 / 3840);
  });

  it("handles portrait screens", () => {
    expect(fitScreenshot({ width: 1440, height: 2560 }).shot).toEqual({ width: 882, height: 1568 });
  });
});

describe("screenshot ↔ screen coordinates", () => {
  const fit = fitScreenshot({ width: 3136, height: 1764 });

  it("maps screenshot pixels onto the real screen", () => {
    expect(fit.scale).toBe(0.5);
    expect(screenshotToScreen({ x: 100, y: 50 }, fit)).toEqual({ x: 200, y: 100 });
    expect(screenshotToScreen({ x: 100.4, y: 0.2 }, fit)).toEqual({ x: 201, y: 0 });
  });

  it("clamps points outside the screenshot to the screen edge", () => {
    expect(screenshotToScreen({ x: -5, y: 5000 }, fit)).toEqual({ x: 0, y: 1763 });
  });

  it("maps the pointer back into screenshot pixels", () => {
    expect(screenToScreenshot({ x: 3135, y: 201 }, fit)).toEqual({ x: 1567, y: 101 });
  });

  it("round-trips at scale 1", () => {
    const same = fitScreenshot({ width: 1024, height: 768 });
    expect(screenshotToScreen({ x: 512, y: 384 }, same)).toEqual({ x: 512, y: 384 });
  });
});

describe("parseKeyCombo", () => {
  it.each([
    ["enter", { modifiers: [], key: "enter" }],
    ["Return", { modifiers: [], key: "enter" }],
    ["esc", { modifiers: [], key: "escape" }],
    ["ctrl+s", { modifiers: ["ctrl"], key: "s" }],
    ["Ctrl+Shift+T", { modifiers: ["ctrl", "shift"], key: "t" }],
    ["cmd+c", { modifiers: ["super"], key: "c" }],
    ["control + alt + delete", { modifiers: ["ctrl", "alt"], key: "delete" }],
    ["alt+F4", { modifiers: ["alt"], key: "f4" }],
    ["pgdn", { modifiers: [], key: "pagedown" }],
    ["ctrl++", { modifiers: ["ctrl"], key: "+" }],
    ["ctrl+plus", { modifiers: ["ctrl"], key: "+" }],
    ["ctrl+/", { modifiers: ["ctrl"], key: "/" }],
    ["shift", { modifiers: [], key: "shift" }],
  ])("parses %j", (combo, expected) => {
    expect(parseKeyCombo(combo)).toEqual(expected);
  });

  it.each([
    ["", "is not a key combo"],
    ["ctrl+", "is not a key combo"],
    ["ctrl+shift", "has only modifiers"],
    ["a+b", "presses 2 keys"],
    ["ctrl+hyper", 'Unknown key "hyper"'],
    ["f25", 'Unknown key "f25"'],
  ])("rejects %j", (combo, message) => {
    const parsed = parseKeyCombo(combo);
    expect("error" in parsed && parsed.error).toContain(message);
  });
});

describe("xdotoolKeyName", () => {
  it.each([
    ["ctrl+s", "ctrl+s"],
    ["enter", "Return"],
    ["ctrl+shift+pageup", "ctrl+shift+Page_Up"],
    ["alt+f4", "alt+F4"],
    ["ctrl++", "ctrl+plus"],
    ["super+l", "super+l"],
  ])("maps %j to %j", (combo, expected) => {
    const parsed = parseKeyCombo(combo);
    if ("error" in parsed) throw new Error(parsed.error);
    expect(xdotoolKeyName(parsed)).toBe(expected);
  });
});

describe("detectSession", () => {
  it("prefers Wayland when its display is set", () => {
    expect(detectSession({ DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" }).kind).toBe("wayland");
    expect(detectSession({ XDG_SESSION_TYPE: "wayland" }).kind).toBe("wayland");
  });

  it("uses X11 with only DISPLAY, and reports headless hosts", () => {
    expect(detectSession({ DISPLAY: ":1" }).kind).toBe("x11");
    expect(detectSession({}).kind).toBe("none");
  });
});

describe("pngSize", () => {
  it("reads the IHDR size and ignores other formats", () => {
    const header = new Uint8Array(24);
    header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    new DataView(header.buffer).setUint32(16, 2560);
    new DataView(header.buffer).setUint32(20, 1440);
    expect(pngSize(header)).toEqual({ width: 2560, height: 1440 });
    expect(pngSize(new Uint8Array([0xff, 0xd8, 0xff]))).toBeUndefined();
  });
});
