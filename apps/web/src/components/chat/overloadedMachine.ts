import type { HostPressure } from "@t3tools/contracts/resourceTelemetry";

/** A stalling machine is worth leaving; CPU alone is not, since it recovers on its own. */
export function isMachineOverloaded(pressure: HostPressure | undefined): boolean {
  return (
    pressure !== undefined &&
    (pressure.memory === "severe" || pressure.io === "severe" || pressure.disk === "severe")
  );
}
