import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  EnvironmentHttpApi,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  failEnvironmentInvalidRequest,
  failEnvironmentNotFound,
  requireEnvironmentScope,
} from "../auth/http.ts";
import { traceLocalHandlerWork } from "../cloud/traceRelayRequest.ts";
import { isProviderSignOutPrompt } from "../orchestration-v2/CommandPolicy.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as WatchService from "./WatchService.ts";

const commandErrors = {
  WatchReadError: (error: WatchService.WatchReadError) =>
    failEnvironmentInternal("watch_command_failed", error.cause),
  WatchThreadNotFoundError: () => failEnvironmentNotFound("thread_not_found"),
  WatchDispatchError: (error: WatchService.WatchDispatchError) =>
    failEnvironmentInternal(
      "watch_command_failed",
      error.cause,
      userFacingDispatchErrorMessage(error.cause),
    ),
};

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "watch",
  Effect.fnUntraced(function* (handlers) {
    const watch = yield* WatchService.WatchService;

    return handlers
      .handle(
        "digest",
        Effect.fn("environment.watch.digest")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* watch.digest().pipe(
            traceLocalHandlerWork,
            Effect.catch((error) => failEnvironmentInternal("watch_digest_failed", error.cause)),
          );
        }),
      )
      .handle(
        "respond",
        Effect.fn("environment.watch.respond")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* watch.respond(args.payload).pipe(
            traceLocalHandlerWork,
            Effect.catchTags({
              ...commandErrors,
              WatchRequestNotPendingError: () =>
                failEnvironmentInvalidRequest("request_not_pending"),
              WatchRequestNotAnswerableError: () =>
                failEnvironmentInvalidRequest("request_not_answerable"),
              WatchInvalidResponseError: () => failEnvironmentInvalidRequest("invalid_command"),
            }),
          );
        }),
      )
      .handle(
        "reply",
        Effect.fn("environment.watch.reply")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          // Mirrors RpcAuthorization: signing a provider out needs the provider scope too.
          if (isProviderSignOutPrompt({ text: args.payload.text, attachments: [] })) {
            yield* requireEnvironmentScope(AuthProvidersManageScope);
          }
          return yield* watch
            .reply(args.payload)
            .pipe(traceLocalHandlerWork, Effect.catchTags(commandErrors));
        }),
      );
  }),
);
