import type { PermissionResult, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import {
  CLAUDE_CLOUD_THREAD_ID_PREFIX,
  isClaudeCloudThreadId,
} from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { withInlineAttachmentNotices } from "@t3tools/provider-core/server/attachmentPrompt";
import {
  MAX_SENT_FILE_VIDEOS,
  MAX_TOOL_OUTPUT_IMAGES,
  SENT_FILES_OUTPUT_KEY,
  type SentFilesReference,
} from "@t3tools/shared/toolOutput";

import { resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import { createDeterministicAttachmentId } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import {
  ClaudeAgentSdkQueryRunnerError,
  type ClaudeAgentSdkQueryRunnerShape,
  type ClaudeAgentSdkQuerySession,
  ClaudeAnsweredElsewhere,
} from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import {
  API_BASE,
  eventsBody,
  makeClaudeCloudHttp,
  type ClaudeAccountRef,
} from "./ClaudeCloudHttp.ts";
import {
  cloudPermissionRequests,
  cloudResolutionOutcome,
  isCanUseToolRequest,
  type CloudControlRequest,
  type CloudLogEvent,
  type CloudPermissionRequest,
} from "./ClaudeCloudPermissions.ts";

const POLL_INTERVAL = Duration.seconds(1);
const EVENT_PAGE_LIMIT = 200;

// Frames the Claude adapter understands; the cloud also streams its own housekeeping
// (env_manager_log, autocompact_state, worker events) that a local SDK never emits.
const SDK_FRAME_TYPES = new Set([
  "system",
  "assistant",
  "user",
  "result",
  "stream_event",
  "rate_limit_event",
  "tool_progress",
  "tool_use_summary",
]);

const CloudEvent = Schema.Struct({
  sequence_num: Schema.Union([Schema.String, Schema.Number]),
  created_at: Schema.String,
  payload: Schema.optional(Schema.Unknown),
});
const CloudEventPage = Schema.Struct({
  data: Schema.Array(CloudEvent),
  next_cursor: Schema.optional(Schema.NullOr(Schema.String)),
});

const ClaudeSettingsLanguage = Schema.Struct({ language: Schema.optional(Schema.String) });

const runnerError = (method: string) => (cause: unknown) =>
  new ClaudeAgentSdkQueryRunnerError({ method, cause });

const notSupported = (method: string) =>
  Effect.fail(
    new ClaudeAgentSdkQueryRunnerError({
      method,
      cause: "Not available for Claude cloud sessions.",
    }),
  );

/** True for frames the adapter should translate, as opposed to cloud-only housekeeping. */
export function isClaudeSdkFrame(payload: unknown): payload is SDKMessage {
  const type = (payload as { readonly type?: unknown } | null)?.type;
  return typeof type === "string" && SDK_FRAME_TYPES.has(type);
}

/**
 * Cloud frames carry the CLI's own session id. The adapter adopts a different id as a /clear
 * and then cannot reuse this query, so the next send replaces it, which background agents block.
 */
export function withNativeSessionId(frame: SDKMessage, nativeSessionId: string): SDKMessage {
  return "session_id" in frame && frame.session_id !== nativeSessionId
    ? { ...frame, session_id: nativeSessionId }
    : frame;
}

export interface SentFile {
  readonly fileUuid: string;
  readonly mediaType: string;
  readonly path: string;
}

const SendUserFileResult = Schema.Struct({
  attachments: Schema.Array(
    Schema.Struct({
      file_uuid: Schema.String,
      isImage: Schema.optional(Schema.Boolean),
      media_type: Schema.String,
      path: Schema.optional(Schema.String),
      size: Schema.optional(Schema.Number),
    }),
  ),
});
const decodeSendUserFileResult = Schema.decodeUnknownOption(SendUserFileResult);

const SENT_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
const SENT_VIDEO_EXTENSIONS: Record<string, string> = {
  "video/webm": "webm",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
};

function sentAttachments(frame: SDKMessage) {
  if (frame.type !== "user") return [];
  const result = decodeSendUserFileResult(frame.tool_use_result);
  return result._tag === "None" ? [] : result.value.attachments;
}

const sentFile = (attachment: ReturnType<typeof sentAttachments>[number]): SentFile => ({
  fileUuid: attachment.file_uuid,
  mediaType: attachment.media_type,
  path: attachment.path?.trim() || attachment.file_uuid,
});

const videoMediaType = (mediaType: string) => (mediaType.split(";")[0] ?? "").trim().toLowerCase();

/** Images a SendUserFile result names; the cloud stores their bytes, not the tool result. */
export function sentFileImages(frame: SDKMessage): ReadonlyArray<SentFile> {
  return sentAttachments(frame)
    .filter(
      (attachment) =>
        attachment.isImage === true &&
        isProviderSendTurnSupportedImageMimeType(attachment.media_type) &&
        (attachment.size ?? 0) <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
    )
    .slice(0, MAX_TOOL_OUTPUT_IMAGES)
    .map(sentFile);
}

/** Videos a SendUserFile result names; the server stores them as attachments, never inline. */
export function sentFileVideos(frame: SDKMessage): ReadonlyArray<SentFile> {
  return sentAttachments(frame)
    .filter(
      (attachment) =>
        SENT_VIDEO_EXTENSIONS[videoMediaType(attachment.media_type)] !== undefined &&
        (attachment.size ?? 0) <= SENT_VIDEO_MAX_BYTES,
    )
    .slice(0, MAX_SENT_FILE_VIDEOS)
    .map((attachment) => ({
      ...sentFile(attachment),
      mediaType: videoMediaType(attachment.media_type),
    }));
}

/**
 * Puts the sent images into the tool result, where the Read tool's images already show, and
 * records which path each image is and where each video was stored, since a send can mix kinds.
 */
export function withSentFiles(
  frame: SDKMessage,
  images: ReadonlyArray<SentFile & { readonly base64: string }>,
  videos: ReadonlyArray<SentFile & { readonly attachmentId: string }> = [],
): SDKMessage {
  if (frame.type !== "user" || (images.length === 0 && videos.length === 0)) return frame;
  const content = frame.message.content;
  if (typeof content === "string" || typeof frame.tool_use_result !== "object") return frame;
  const blocks = images.map((image) => ({
    type: "image" as const,
    source: { type: "base64" as const, media_type: image.mediaType, data: image.base64 },
  }));
  const sentFiles: SentFilesReference = {
    imagePaths: images.map((image) => image.path),
    videos: videos.map((video) => ({
      path: video.path,
      attachmentId: video.attachmentId,
      mimeType: video.mediaType,
    })),
  };
  return {
    ...frame,
    tool_use_result: { ...frame.tool_use_result, [SENT_FILES_OUTPUT_KEY]: sentFiles },
    message: {
      ...frame.message,
      content:
        blocks.length === 0
          ? content
          : content.map((block) =>
              block.type !== "tool_result"
                ? block
                : {
                    ...block,
                    content: [
                      ...(typeof block.content === "string"
                        ? [{ type: "text" as const, text: block.content }]
                        : (block.content ?? [])),
                      ...blocks,
                    ],
                  },
            ),
    },
  } as SDKMessage;
}

export interface SentVideoStore {
  readonly attachmentsDir: string;
  readonly threadId: string;
}

// Keyed by the cloud file, so a later sync of the same call reuses the stored copy.
const storeSentVideo = Effect.fn("storeSentVideo")(function* <E, R>(
  fileBytes: (account: ClaudeAccountRef, fileUuid: string) => Effect.Effect<ArrayBuffer, E, R>,
  account: ClaudeAccountRef,
  store: SentVideoStore,
  video: SentFile,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const extension = SENT_VIDEO_EXTENSIONS[video.mediaType];
  const baseId = createDeterministicAttachmentId(
    store.threadId,
    `claude-cloud-file:${video.fileUuid}`,
  );
  const attachmentId = baseId === null ? null : `${baseId}-${extension}`;
  const filePath =
    attachmentId === null
      ? null
      : resolveAttachmentRelativePath({
          attachmentsDir: store.attachmentsDir,
          relativePath: `${attachmentId}.${extension}`,
        });
  if (attachmentId === null || filePath === null) {
    return yield* Effect.fail("Cannot store a sent video for this thread" as const);
  }
  if (!(yield* fileSystem.exists(filePath))) {
    const bytes = yield* fileBytes(account, video.fileUuid).pipe(
      Effect.filterOrFail((bytes) => bytes.byteLength <= SENT_VIDEO_MAX_BYTES),
    );
    const partialPath = `${filePath}.${process.pid}-${yield* Clock.currentTimeMillis}.tmp`;
    yield* fileSystem.makeDirectory(store.attachmentsDir, { recursive: true });
    yield* fileSystem.writeFile(partialPath, new Uint8Array(bytes));
    yield* fileSystem.rename(partialPath, filePath);
  }
  return { ...video, attachmentId };
});

const warnSkipped = (fileUuid: string) => (cause: unknown) =>
  Effect.logWarning("Could not download a Claude cloud sent file", { fileUuid, cause }).pipe(
    Effect.as<Array<never>>([]),
  );

// A file that fails to download is left out; the others still show.
export const downloadSentFiles = <E, R>(
  fileBytes: (account: ClaudeAccountRef, fileUuid: string) => Effect.Effect<ArrayBuffer, E, R>,
  account: ClaudeAccountRef,
  frame: SDKMessage,
  videoStore: SentVideoStore,
) =>
  Effect.all(
    [
      Effect.forEach(
        sentFileImages(frame),
        (image) =>
          fileBytes(account, image.fileUuid).pipe(
            Effect.filterOrFail((bytes) => bytes.byteLength <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES),
            Effect.map((bytes) => [{ ...image, base64: Buffer.from(bytes).toString("base64") }]),
            Effect.catch(warnSkipped(image.fileUuid)),
          ),
        { concurrency: 4 },
      ),
      Effect.forEach(
        sentFileVideos(frame),
        (video) =>
          storeSentVideo(fileBytes, account, videoStore, video).pipe(
            Effect.map((stored) => [stored]),
            Effect.catch(warnSkipped(video.fileUuid)),
          ),
        { concurrency: 2 },
      ),
    ],
    { concurrency: 2 },
  ).pipe(Effect.map(([images, videos]) => withSentFiles(frame, images.flat(), videos.flat())));

/** Why an ask ended in the log; a withdrawn or expired one carries no answer. */
function answeredElsewhere(
  request: CloudPermissionRequest,
  resolution: NonNullable<CloudPermissionRequest["resolution"]>,
) {
  return resolution.type === "cancel" || resolution.type === "expired"
    ? undefined
    : new ClaudeAnsweredElsewhere(cloudResolutionOutcome(request, resolution));
}

/**
 * Runs Claude cloud threads through the regular Claude adapter: the cloud session stands in
 * for the local SDK process, so runs, tool items, approvals and Stop work as they do locally.
 */
export const makeClaudeCloudQueryRunner = Effect.fn("makeClaudeCloudQueryRunner")(function* (
  account: ClaudeAccountRef,
) {
  const http = yield* makeClaudeCloudHttp;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;

  // The cloud VM has none of this machine's Claude settings, so it cannot know the reply language.
  const languageOf = fileSystem.readFileString(`${account.configDir}/settings.json`).pipe(
    Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(ClaudeSettingsLanguage))),
    Effect.map((settings) => settings.language?.trim() || undefined),
    Effect.orElseSucceed(() => undefined),
  );

  const latestSequence = (sessionId: string) =>
    http
      .getJson(
        account,
        `${API_BASE}/${encodeURIComponent(sessionId)}/events?sort_order=desc&limit=1`,
        CloudEventPage,
        "latest-event",
      )
      .pipe(Effect.map((page) => Number(page.data[0]?.sequence_num ?? 0)));

  const eventsAfter = Effect.fn("ClaudeCloudQueryRunner.eventsAfter")(function* (
    sessionId: string,
    afterSequence: number,
  ) {
    const events: Array<typeof CloudEvent.Type> = [];
    let cursor: string | null | undefined;
    let reachedSeen = false;
    do {
      const query = new URLSearchParams({ sort_order: "desc", limit: String(EVENT_PAGE_LIMIT) });
      if (cursor) query.set("cursor", cursor);
      const page = yield* http.getJson(
        account,
        `${API_BASE}/${encodeURIComponent(sessionId)}/events?${query}`,
        CloudEventPage,
        "list-events",
      );
      for (const event of page.data) {
        if (Number(event.sequence_num) <= afterSequence) {
          reachedSeen = true;
          break;
        }
        events.push(event);
      }
      cursor = reachedSeen || page.data.length === 0 ? null : page.next_cursor;
    } while (cursor);
    return events.reverse();
  });

  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const withDownloadedSentFiles = (threadId: string, frame: SDKMessage) =>
    downloadSentFiles(http.fileBytes, account, frame, { attachmentsDir, threadId }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );

  const postEvent = (sessionId: string, payload: unknown, operation: string) =>
    http.post(
      account,
      `${API_BASE}/${encodeURIComponent(sessionId)}/events`,
      eventsBody(payload),
      operation,
    );

  const open: ClaudeAgentSdkQueryRunnerShape["open"] = Effect.fn("ClaudeCloudQueryRunner.open")(
    function* (input) {
      const sessionId = input.threadId.startsWith(CLAUDE_CLOUD_THREAD_ID_PREFIX)
        ? input.threadId.slice(CLAUDE_CLOUD_THREAD_ID_PREFIX.length)
        : input.threadId;
      const messages = yield* Queue.unbounded<SDKMessage, ClaudeAgentSdkQueryRunnerError>();
      const language = yield* languageOf;
      const canUseTool = input.options.canUseTool;
      const nativeSessionId = input.options.resume ?? input.options.sessionId ?? sessionId;

      const answerPermission = (request: CloudControlRequest, signal: AbortSignal) =>
        random.uuidV4().pipe(
          Effect.flatMap((responseUuid) =>
            Effect.tryPromise({
              try: () =>
                canUseTool === undefined
                  ? Promise.resolve<PermissionResult>({
                      behavior: "deny",
                      message: "T3 cannot answer this request.",
                    })
                  : canUseTool(request.request.tool_name ?? "", request.request.input ?? {}, {
                      signal,
                      requestId: request.request_id,
                      toolUseID: request.request.tool_use_id ?? request.request_id,
                      ...(Array.isArray(request.request.permission_suggestions)
                        ? { suggestions: request.request.permission_suggestions }
                        : {}),
                    }),
              catch: runnerError("canUseTool"),
            }).pipe(
              Effect.flatMap((response) =>
                // An aborted ask already ended in the cloud, so it takes no answer from here.
                signal.aborted
                  ? Effect.void
                  : postEvent(
                      sessionId,
                      {
                        uuid: responseUuid,
                        type: "control_response",
                        response: { subtype: "success", request_id: request.request_id, response },
                      },
                      "permission-response",
                    ),
              ),
            ),
          ),
          Effect.catch((cause) =>
            Effect.logWarning("Could not answer a Claude cloud permission request", { cause }),
          ),
        );

      const openAsks = new Map<
        string,
        {
          readonly asked: CloudLogEvent;
          readonly controller: AbortController;
          readonly fiber: Fiber.Fiber<void>;
        }
      >();

      // Another client, such as the Claude app, can end an ask this turn is still waiting on.
      const closeAnsweredAsks = Effect.fnUntraced(function* (event: CloudLogEvent) {
        for (const [requestId, ask] of openAsks) {
          const [request] = cloudPermissionRequests([ask.asked, event]);
          if (request === undefined || request.resolution === null) continue;
          openAsks.delete(requestId);
          ask.controller.abort(answeredElsewhere(request, request.resolution));
          // The card has to close before a later frame can end the turn.
          yield* Fiber.join(ask.fiber);
        }
      });

      // Start after what already happened: history is the mirror's job, not this turn's.
      let seen = yield* latestSequence(sessionId).pipe(Effect.mapError(runnerError("open")));
      const poll = Effect.gen(function* () {
        const events = yield* eventsAfter(sessionId, seen);
        for (const event of events) {
          seen = Math.max(seen, Number(event.sequence_num));
          yield* closeAnsweredAsks(event);
          if (isCanUseToolRequest(event.payload)) {
            // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- The abort carries how the ask ended.
            const controller = new AbortController();
            const fiber = yield* Effect.forkDetach(
              answerPermission(event.payload, controller.signal),
            );
            openAsks.set(event.payload.request_id, { asked: event, controller, fiber });
          } else if (isClaudeSdkFrame(event.payload)) {
            const frame = yield* withDownloadedSentFiles(input.threadId, event.payload);
            yield* Queue.offer(messages, withNativeSessionId(frame, nativeSessionId));
          }
        }
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Claude cloud event poll failed", { sessionId, cause }),
        ),
        Effect.andThen(Effect.sleep(POLL_INTERVAL)),
        Effect.forever,
      );
      const poller = yield* Effect.forkDetach(poll);

      const session: ClaudeAgentSdkQuerySession = {
        messages: Stream.fromQueue(messages),
        offer: (message: SDKUserMessage, onQueued?: () => void) =>
          postEvent(
            sessionId,
            { ...forCloudVm(message, language), session_id: sessionId },
            "send-message",
          ).pipe(
            Effect.tap(() => Effect.sync(() => onQueued?.())),
            Effect.mapError(runnerError("offer")),
          ),
        interrupt: Effect.all([random.uuidV4(), random.uuidV4()]).pipe(
          Effect.flatMap(([uuid, requestId]) =>
            postEvent(
              sessionId,
              {
                uuid,
                type: "control_request",
                request_id: requestId,
                request: { subtype: "interrupt" },
              },
              "interrupt",
            ),
          ),
          Effect.mapError(runnerError("interrupt")),
        ),
        // The cloud session owns its model, settings and permission mode.
        setModel: () => Effect.void,
        applyFlagSettings: () => Effect.void,
        setPermissionMode: () => Effect.void,
        renameSession: () => Effect.void,
        hasListeningServer: Effect.succeed(false),
        mcpServerStatus: Effect.succeed([]),
        toggleMcpServer: () => notSupported("toggleMcpServer"),
        stopTask: () => notSupported("stopTask"),
        backgroundTasks: () => Effect.succeed(false),
        readMcpResource: () => notSupported("readMcpResource"),
        mcpAuthenticate: () => notSupported("mcpAuthenticate"),
        mcpSubmitOAuthCallbackUrl: () => notSupported("mcpSubmitOAuthCallbackUrl"),
        reconnectMcpServer: () => notSupported("reconnectMcpServer"),
        callMcpTool: () => notSupported("callMcpTool"),
        listPermissionRules: Effect.succeed([]),
        close: Fiber.interrupt(poller).pipe(Effect.andThen(Queue.shutdown(messages))),
      };
      return session;
    },
  );

  return { open };
});

export function forCloudVm(message: SDKUserMessage, language?: string): SDKUserMessage {
  const content = message.message.content;
  // A slash command must stay the message's only text to run as a command.
  const firstText =
    typeof content === "string" ? content : content.find((block) => block.type === "text")?.text;
  const isCommand = firstText !== undefined && /^\/[\w:-]+(\s|$)/.test(firstText);
  const reminderLanguage = isCommand ? undefined : language;
  if (typeof content === "string" && reminderLanguage === undefined) return message;
  const blocks =
    typeof content === "string"
      ? [{ type: "text" as const, text: content }]
      : content.map((block) =>
          block.type === "text"
            ? { ...block, text: withInlineAttachmentNotices(block.text) }
            : block,
        );
  const reminder = `<system-reminder>Always respond in ${reminderLanguage}.</system-reminder>`;
  return {
    ...message,
    message: {
      ...message.message,
      content:
        reminderLanguage === undefined ? blocks : [...blocks, { type: "text", text: reminder }],
    },
  };
}

/** Sends cloud threads to the cloud runner and every other thread to the local SDK runner. */
export function routeClaudeQueryRunner(
  local: ClaudeAgentSdkQueryRunnerShape,
  cloud: Pick<ClaudeAgentSdkQueryRunnerShape, "open">,
): ClaudeAgentSdkQueryRunnerShape {
  return {
    ...local,
    open: (input) =>
      isClaudeCloudThreadId(input.threadId) ? cloud.open(input) : local.open(input),
  };
}
