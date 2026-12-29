import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { msg, type Msg } from "gt-i18n";

import type { EnvironmentPresentation } from "./connection/presentation.ts";

/** The SF Symbol of each kind of machine, which both mobile apps draw on Android too. */
export const MACHINE_SYMBOLS = {
  server: "server.rack",
  cloud: "cloud",
  linux: "terminal",
  desktop: "desktopcomputer",
  laptop: "laptopcomputer",
  "mac-mini": "macmini",
  "mac-studio": "macstudio",
} as const satisfies Record<EnvironmentMachineKind, string>;

export const MACHINE_KIND_LABELS: Record<EnvironmentMachineKind, string | Msg> = {
  server: msg({ context: "machine type" })`Server`,
  cloud: msg("Cloud VM"),
  linux: msg("Linux/WSL"),
  desktop: msg({ context: "machine type" })`Desktop`,
  laptop: msg("Laptop"),
  "mac-mini": msg("Mini PC"),
  "mac-studio": msg("Workstation"),
};

/** The symbol of an environment, for a menu that lists several. */
export const environmentSymbol = (
  presentations: ReadonlyMap<EnvironmentId, Pick<EnvironmentPresentation, "serverConfig">>,
  environmentId: EnvironmentId,
) =>
  MACHINE_SYMBOLS[
    resolveEnvironmentMachineKind(presentations.get(environmentId)?.serverConfig ?? null)
  ];
