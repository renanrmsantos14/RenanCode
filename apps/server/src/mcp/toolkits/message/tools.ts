import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { TASK_PLAN_MAX_ITEMS, UPDATE_PLAN_TOOL_NAME } from "@t3tools/shared/taskPlan";
import {
  MESSAGE_USER_TOOL_NAME,
  SEND_TO_USER_MAX_LENGTH,
  SEND_TO_USER_TOOL_NAME,
  USER_STATUS_UPDATE_TOOL_NAME,
} from "@t3tools/shared/toolOutput";
import {
  UI_CARD_FIELD_TYPES,
  UI_CARD_KINDS,
  UI_CARD_MAX_ACTIONS,
  UI_CARD_MAX_DESCRIPTION_LENGTH,
  UI_CARD_MAX_FIELDS,
  UI_CARD_MAX_ITEMS,
  UI_CARD_MAX_LABEL_LENGTH,
  UI_CARD_MAX_OPTION_DESCRIPTION_LENGTH,
  UI_CARD_MAX_OPTIONS,
  UI_CARD_MAX_TITLE_LENGTH,
  UI_CARD_MAX_VALUE_LENGTH,
  UI_CARD_MIN_OPTIONS,
  UI_CARD_TOOL_NAME,
} from "@t3tools/shared/uiCard";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

// Claude 5.1+ returns text written before a tool call only as a short summary; tool input arrives intact.
// It affects only the caller's thread, so read-only sandboxes and plan mode may use it.
const SendToUserTool = Tool.make(SEND_TO_USER_TOOL_NAME, {
  description:
    "Show the user a Markdown message in this thread, exactly as written, before your turn ends. Use it for content the user must read in full mid-turn, such as a draft, a code block, or what a question you are about to ask refers to. Don't repeat it in your reply.",
  parameters: Schema.Struct({
    message: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(SEND_TO_USER_MAX_LENGTH),
    ).annotate({ description: "Markdown, shown verbatim." }),
  }),
  success: Schema.Struct({
    sentMessage: Schema.String,
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Send a message to the user")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
  // Claude Code defers MCP tools behind ToolSearch; Anthropic says to declare this from the first request.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

const TaskPlanStatus = Schema.Literals(["pending", "in_progress", "completed"]);
const TaskPlanItem = Schema.Struct({
  content: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)).annotate({
    description: "At most 7 words, imperative.",
  }),
  status: TaskPlanStatus,
});
const StepNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

// One object with optional fields: Claude requires an object at the top of a tool's input schema.
const UpdatePlanTool = Tool.make(UPDATE_PLAN_TOOL_NAME, {
  description:
    "Pins the task plan in T3 Code's chat. If you also have a built-in update_plan tool, use that one instead. Every task that edits files or runs more than one command has a plan. Send the full plan with the FIRST tool call of the turn (in parallel, never alone). Use advance: true with the call that starts the next step. If the plan changes, send items again. Don't repeat the plan in text. Send exactly one form: items (replaces the plan), advance: true (completes the in_progress step and starts the next pending one), or done/start (1-based step numbers, any order). At most one step is in_progress.",
  parameters: Schema.Struct({
    items: Schema.optional(
      Schema.Array(TaskPlanItem).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(TASK_PLAN_MAX_ITEMS),
      ),
    ).annotate({ description: `The whole plan, 1 to ${TASK_PLAN_MAX_ITEMS} steps.` }),
    scope: Schema.optional(Schema.Literals(["first_task", "continuation", "new_task"])),
    advance: Schema.optional(Schema.Literal(true)),
    done: Schema.optional(Schema.Array(StepNumber)).annotate({
      description: "Steps now completed.",
    }),
    start: Schema.optional(StepNumber).annotate({ description: "The step now in progress." }),
  }),
  success: Schema.Struct({
    plan: Schema.Array(TaskPlanItem),
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Update the task plan")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClientsAndSubagents)
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

const boundedText = (max: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max));
const CardLabel = boundedText(UI_CARD_MAX_LABEL_LENGTH);

// One object with optional lists, like update_plan; the handler checks the list `kind` needs.
const uiCardFields = {
  kind: Schema.Literals(UI_CARD_KINDS).annotate({
    description:
      "actions: up to 4 buttons. choice: pick one (or several with multiSelect). checklist: tick items. form: up to 5 fields.",
  }),
  title: boundedText(UI_CARD_MAX_TITLE_LENGTH).annotate({
    description: "The question or decision, short.",
  }),
  description: Schema.optional(boundedText(UI_CARD_MAX_DESCRIPTION_LENGTH)),
  actions: Schema.optional(
    Schema.Array(
      Schema.Struct({ label: CardLabel, primary: Schema.optional(Schema.Boolean) }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(UI_CARD_MAX_ACTIONS)),
  ).annotate({ description: "For kind actions." }),
  options: Schema.optional(
    Schema.Array(
      Schema.Struct({
        label: CardLabel,
        description: Schema.optional(boundedText(UI_CARD_MAX_OPTION_DESCRIPTION_LENGTH)),
      }),
    ).check(Schema.isMinLength(UI_CARD_MIN_OPTIONS), Schema.isMaxLength(UI_CARD_MAX_OPTIONS)),
  ).annotate({ description: "For kind choice." }),
  multiSelect: Schema.optional(Schema.Boolean),
  items: Schema.optional(
    Schema.Array(
      Schema.Struct({ label: CardLabel, checked: Schema.optional(Schema.Boolean) }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(UI_CARD_MAX_ITEMS)),
  ).annotate({ description: "For kind checklist." }),
  fields: Schema.optional(
    Schema.Array(
      Schema.Struct({
        label: CardLabel,
        type: Schema.Literals(UI_CARD_FIELD_TYPES),
        options: Schema.optional(
          Schema.Array(CardLabel).check(
            Schema.isMinLength(UI_CARD_MIN_OPTIONS),
            Schema.isMaxLength(UI_CARD_MAX_OPTIONS),
          ),
        ).annotate({ description: "Required for type select." }),
        required: Schema.optional(Schema.Boolean),
        initial: Schema.optional(boundedText(UI_CARD_MAX_VALUE_LENGTH)),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(UI_CARD_MAX_FIELDS)),
  ).annotate({ description: "For kind form." }),
};

// Returns at once like html_variants; the click arrives later as an ordinary user message.
const UiCardTool = Tool.make(UI_CARD_TOOL_NAME, {
  description:
    "Show the user a clickable card in this thread for a quick, bounded answer: a go/no-go, picking among a few known options, ticking items, or filling a few short fields. Returns at once; their answer arrives later as a normal user message ending with [card:<id>]. After calling it, end your turn unless other work remains. Don't use it for open-ended questions, long explanations, or when you can decide yourself.",
  parameters: Schema.Struct(uiCardFields),
  success: Schema.Struct({
    t3UiCard: Schema.Struct({ id: Schema.String, ...uiCardFields }),
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Show the user a card")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  // A subagent's caller can't click, so only the top thread gets it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClientsAndSubagents)
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

const MessageUserTool = Tool.make(MESSAGE_USER_TOOL_NAME, {
  description:
    "Send a Markdown message to the user, shown verbatim; all other text, tool calls, and thread reports are hidden. Use for user replies, combined results, urgent findings, or blocking questions, not per-step updates. Put any question in `question`; `message` takes brief context or results, not a repeat of it. If the user wrote meanwhile, this fails and returns their message; account for it and call again.",
  parameters: Schema.Struct({
    ...SendToUserTool.parametersSchema.fields,
    question: Schema.optional(
      Schema.Struct({
        text: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(500)).annotate({
          description:
            "Must stand alone for someone who forgot everything above: name the thing in plain words, why it matters, and what happens for each choice.",
        }),
        choices: Schema.optional(
          Schema.Array(Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(120)))
            .check(Schema.isMaxLength(6))
            .annotate({
              description:
                "Up to 6 short options, your recommendation first. The user can always type their own answer. Omit for open-ended questions.",
            }),
        ),
      }),
    ).annotate({
      description:
        "Ask the user without pausing your turn. Shows an alert card; their answer arrives as a message, and anything else they write closes it. Put related open questions in one message when you can.",
    }),
  }),
  success: SendToUserTool.successSchema,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Message the user")
  // Plan mode and read-only sandboxes must not silence a captain.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.captainsOnly)
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

const UserStatusUpdateTool = Tool.make(USER_STATUS_UPDATE_TOOL_NAME, {
  description: `Set the one-line status under this captain's title on its sidebar card as work moves on. Each call replaces the last and stays when idle, so never leave it claiming work that ended. The user may see only the latest one hours later, so each status must stand alone: name the work in words they know and where it stands, never thread counts or tool names (the card shows working state and thread count). Sends no message and does not answer the user: put anything they must know in \`${MESSAGE_USER_TOOL_NAME}\`, and call that one first when they write.`,
  parameters: Schema.Struct({
    status: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(80)).annotate({
      description:
        'One-line plain text, no Markdown, 35 characters or fewer (cuts off near 36; max 80). Name the work and state, not thread counts or tool names. Good: "PR triage: 2 fixes in review", "Login PR merged". Bad: "Final review", "CI queued".',
    }),
  }),
  success: Schema.Struct({ message: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Update sidebar status")
  // Like `message_user`, it changes nothing but what the user reads.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.captainsOnly)
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

export const MessageToolkit = Toolkit.make(
  SendToUserTool,
  UpdatePlanTool,
  UiCardTool,
  MessageUserTool,
  UserStatusUpdateTool,
);
