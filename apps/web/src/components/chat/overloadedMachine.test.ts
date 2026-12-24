import { CALM_HOST_PRESSURE } from "@t3tools/contracts/resourceTelemetry";
import { describe, expect, it } from "vite-plus/test";

import { isMachineOverloaded } from "./overloadedMachine";

describe("isMachineOverloaded", () => {
  it.each(["memory", "io", "disk"] as const)("is true for severe %s", (kind) => {
    expect(isMachineOverloaded({ ...CALM_HOST_PRESSURE, [kind]: "severe" })).toBe(true);
  });

  it("ignores severe cpu, elevated pressure and a missing reading", () => {
    expect(isMachineOverloaded({ ...CALM_HOST_PRESSURE, cpu: "severe" })).toBe(false);
    expect(isMachineOverloaded({ ...CALM_HOST_PRESSURE, memory: "elevated" })).toBe(false);
    expect(isMachineOverloaded(undefined)).toBe(false);
  });
});
