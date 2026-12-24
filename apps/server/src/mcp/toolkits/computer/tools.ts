import {
  ComputerToolActionResult,
  ComputerToolClickInput,
  ComputerToolCursorInput,
  ComputerToolCursorResult,
  ComputerToolKeyInput,
  ComputerToolScreenshotInput,
  ComputerToolScreenshotResult,
  ComputerToolScrollInput,
  ComputerToolTypeInput,
  ComputerToolUnavailableError,
} from "@t3tools/contracts/computer";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Schema from "effect/Schema";

import * as ComputerService from "../../../computer/ComputerService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ComputerService.ComputerService,
];

const ComputerToolFailure = Schema.Union([ComputerToolUnavailableError, OrchestratorMcpFailure]);

const NATIVE_ONLY =
  "Only for native desktop apps on the T3 Code host; for web pages use the preview_* tools, and for simulators the device tools.";

export const ComputerScreenshotTool = Tool.make("computer_screenshot", {
  description: `See the host computer's whole screen as a JPEG, scaled down so its longest side is at most 1568 px. ${NATIVE_ONLY} Take one before every click or scroll and after actions to check what happened; every computer_* coordinate is in this screenshot's pixels, never screen pixels.`,
  parameters: ComputerToolScreenshotInput,
  success: ComputerToolScreenshotResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Screenshot computer")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerClickTool = Tool.make("computer_click", {
  description:
    "Move the pointer and click on the host computer's screen. Pass x and y from your latest computer_screenshot. The user sees the pointer move.",
  parameters: ComputerToolClickInput,
  success: ComputerToolActionResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Click on computer")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerTypeTool = Tool.make("computer_type", {
  description:
    "Type text into whatever has keyboard focus on the host computer. Click the field first. Never type passwords or secrets the user did not give you for this.",
  parameters: ComputerToolTypeInput,
  success: ComputerToolActionResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Type on computer")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerKeyTool = Tool.make("computer_key", {
  description:
    "Press one key or shortcut on the host computer, such as enter, esc or ctrl+s. Send one combo per call.",
  parameters: ComputerToolKeyInput,
  success: ComputerToolActionResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Press key on computer")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerScrollTool = Tool.make("computer_scroll", {
  description:
    "Scroll the mouse wheel over a point on the host computer's screen. Pass x and y from your latest computer_screenshot.",
  parameters: ComputerToolScrollInput,
  success: ComputerToolActionResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Scroll on computer")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerCursorTool = Tool.make("computer_cursor", {
  description:
    "Read where the pointer is on the host computer's screen, in screenshot pixels, plus the screen size and scale.",
  parameters: ComputerToolCursorInput,
  success: ComputerToolCursorResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Read computer pointer")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ComputerStandardToolkit = Toolkit.make(
  ComputerClickTool,
  ComputerTypeTool,
  ComputerKeyTool,
  ComputerScrollTool,
  ComputerCursorTool,
);

export const ComputerScreenshotToolkit = Toolkit.make(ComputerScreenshotTool);

export const ComputerToolkit = Toolkit.make(
  ComputerScreenshotTool,
  ComputerClickTool,
  ComputerTypeTool,
  ComputerKeyTool,
  ComputerScrollTool,
  ComputerCursorTool,
);
