import { describe, expect, it } from "@effect/vitest";

import { readSenderDevice } from "./ws.ts";

const device = (params: Record<string, string>) =>
  readSenderDevice(new URL(`ws://host/ws?${new URLSearchParams(params)}`));

describe("readSenderDevice", () => {
  it.each([
    [
      { clientSurface: "desktop", clientDeviceName: "Studio-Mac", clientOs: "macOS" },
      'the desktop app on computer "Studio-Mac" (macOS)',
    ],
    [
      {
        clientSurface: "mobile",
        clientDeviceName: "Galaxy do Renan",
        clientDeviceModel: "SM-S911B",
        clientOs: "Android",
      },
      'the mobile app on device "Galaxy do Renan" (SM-S911B, Android)',
    ],
    [
      { clientSurface: "mobile", clientDeviceModel: "iPhone 15 Pro", clientOs: "iOS" },
      "the mobile app on device (iPhone 15 Pro, iOS)",
    ],
    [
      { clientSurface: "web", clientBrowser: "Chrome", clientOs: "Windows" },
      "a web browser (Chrome on Windows)",
    ],
    [
      { clientSurface: "desktop", clientDeviceName: 'Mac"\n]' },
      'the desktop app on computer "Mac\\"]"',
    ],
    [{ clientSurface: "desktop", clientDeviceName: "x".repeat(65) }, "the desktop app on computer"],
  ])("names %j", (params, expected) => {
    expect(device(params)).toBe(expected);
  });

  it("names nothing for a client that does not say what it is", () => {
    expect(device({ clientDeviceName: "Studio-Mac" })).toBeUndefined();
  });
});
