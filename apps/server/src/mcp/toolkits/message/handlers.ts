import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { applyTaskPlanUpdate, formatTaskPlan, type TaskPlanItem } from "@t3tools/shared/taskPlan";
import { readUiCard, uiCardAnswerTag } from "@t3tools/shared/uiCard";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { MessageToolkit } from "./tools.ts";

// The plan the caller last sent, so advance and done/start apply to it. The client's copy
// comes from the adapter's plan events; after a restart the model resends items.
const plans = new Map<ThreadId, ReadonlyArray<TaskPlanItem>>();
// Nothing tells this module a thread was deleted, so the oldest entries go first.
const MAX_TRACKED_PLANS = 256;

const handlers = {
  send_to_user: McpToolAccess.actsAsCaller((input) =>
    Effect.succeed({
      sentMessage: input.message,
      message: "Shown to the user. Don't repeat it.",
    }),
  ),
  ui_card: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const random = yield* SecureRandom.SecureRandom;
      const id = (yield* random.uuidV4()).slice(0, 8);
      const card = readUiCard({ ...input, id });
      if (card === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "Invalid card: kind needs its matching list (actions, options, items or fields) within the limits, with non-blank text, distinct labels, and options on every select field.",
        });
      }
      return {
        t3UiCard: card,
        message: `Shown to the user as a card. Their answer will arrive as a user message ending with ${uiCardAnswerTag(id)}. Don't repeat the card; end your turn unless other work remains.`,
      };
    }),
  ),
  update_plan: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
        Effect.flatMap((context) =>
          McpInvocationContext.requireThreadScope(context, "update_plan"),
        ),
      );
      const threadId = scope.thread.threadId;
      const result = applyTaskPlanUpdate(plans.get(threadId), input);
      if (!result.ok) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: result.error,
        });
      }
      plans.delete(threadId);
      plans.set(threadId, result.items);
      if (plans.size > MAX_TRACKED_PLANS) {
        const oldest = plans.keys().next();
        if (!oldest.done) plans.delete(oldest.value);
      }
      return { plan: result.items, message: formatTaskPlan(result.items) };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof MessageToolkit.tools>;

export const layer = McpToolAccess.toLayer(MessageToolkit, handlers);
