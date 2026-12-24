import { ComputerToolUnavailableError } from "@t3tools/contracts/computer";
import * as Effect from "effect/Effect";

import * as ComputerService from "../../../computer/ComputerService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ComputerScreenshotToolkit, ComputerStandardToolkit, ComputerToolkit } from "./tools.ts";

const requireComputerAccess = McpInvocationContext.requireThreadMcpCapability("computer").pipe(
  Effect.mapError(
    (cause) =>
      new ComputerToolUnavailableError({
        cause,
        reason:
          "Computer use is turned off for this environment. Ask the user to turn on Computer use in Settings > Integrations > Devices; it applies when the agent session next starts, such as in a new thread.",
      }),
  ),
);

const withComputer = Effect.fn("ComputerTools.withComputer")(function* <A>(
  use: (
    computer: ComputerService.ComputerService["Service"],
  ) => Effect.Effect<A, ComputerToolUnavailableError>,
) {
  yield* requireComputerAccess;
  return yield* use(yield* ComputerService.ComputerService);
});

const handlers = {
  computer_screenshot: McpToolAccess.readsAsCaller(() =>
    withComputer((computer) => computer.screenshot),
  ),
  computer_click: McpToolAccess.actsAsCaller((input) =>
    withComputer((computer) =>
      computer.click({ x: input.x, y: input.y }, input.button ?? "left", input.double ?? false),
    ),
  ),
  computer_type: McpToolAccess.actsAsCaller((input) =>
    withComputer((computer) => computer.type(input.text)),
  ),
  computer_key: McpToolAccess.actsAsCaller((input) =>
    withComputer((computer) => computer.key(input.combo)),
  ),
  computer_scroll: McpToolAccess.actsAsCaller((input) =>
    withComputer((computer) =>
      computer.scroll({ x: input.x, y: input.y }, input.dx ?? 0, input.dy ?? 0),
    ),
  ),
  computer_cursor: McpToolAccess.readsAsCaller(() => withComputer((computer) => computer.cursor)),
} satisfies McpToolAccess.Handlers<typeof ComputerToolkit.tools>;

const { computer_screenshot, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(ComputerStandardToolkit, standardHandlers);

export const layerScreenshot = McpToolAccess.toLayer(ComputerScreenshotToolkit, {
  computer_screenshot,
});
