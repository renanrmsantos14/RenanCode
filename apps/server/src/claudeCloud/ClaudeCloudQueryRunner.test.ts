import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { SENT_FILES_OUTPUT_KEY, type SentFilesReference } from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type { ClaudeAgentSdkQueryRunnerShape } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import {
  downloadSentFiles,
  forCloudVm,
  isClaudeSdkFrame,
  routeClaudeQueryRunner,
  sentFileImages,
  sentFileVideos,
  withNativeSessionId,
  withSentFiles,
} from "./ClaudeCloudQueryRunner.ts";
import { isCanUseToolRequest } from "./ClaudeCloudPermissions.ts";

describe("Claude cloud query runner", () => {
  it("forwards SDK frames and drops the cloud's own housekeeping", () => {
    expect(isClaudeSdkFrame({ type: "assistant", message: {} })).toBe(true);
    expect(isClaudeSdkFrame({ type: "result", subtype: "success" })).toBe(true);
    expect(isClaudeSdkFrame({ type: "env_manager_log" })).toBe(false);
    expect(isClaudeSdkFrame({ type: "autocompact_state" })).toBe(false);
    expect(isClaudeSdkFrame({ type: "control_request" })).toBe(false);
    expect(isClaudeSdkFrame(null)).toBe(false);
    const init = { type: "system", subtype: "init", session_id: "cli-uuid" } as never;
    expect(withNativeSessionId(init, "native-1")).toMatchObject({ session_id: "native-1" });
    expect(withNativeSessionId(init, "cli-uuid")).toBe(init);
  });

  it("answers only tool permission requests", () => {
    const request = (subtype: string) => ({
      type: "control_request",
      request_id: "req-1",
      request: { subtype, tool_name: "Bash", input: { command: "ls" } },
    });
    expect(isCanUseToolRequest(request("can_use_tool"))).toBe(true);
    expect(isCanUseToolRequest(request("interrupt"))).toBe(false);
    expect(isCanUseToolRequest({ type: "control_request", request: {} })).toBe(false);
  });

  it("sends images inline without the local path the cloud VM cannot read", () => {
    const image = {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "iVBOR" },
    } as const;
    const message = forCloudVm({
      type: "user",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [
          image,
          {
            type: "text",
            text: 'olha isso\n\n[Attached image "tela.png" is saved at: /home/renan/.t3/userdata/attachments/a.png]',
          },
        ],
      },
    });
    expect(message.message.content).toEqual([
      image,
      {
        type: "text",
        text: 'olha isso\n\n[Attached image "tela.png" is included in this message.]',
      },
    ]);
  });

  it("tells the cloud VM the account's reply language, except on slash commands", () => {
    const user = (content: string) =>
      ({
        type: "user",
        parent_tool_use_id: null,
        message: { role: "user", content },
      }) as const;
    expect(forCloudVm(user("oi"), "português").message.content).toEqual([
      { type: "text", text: "oi" },
      { type: "text", text: "<system-reminder>Always respond in português.</system-reminder>" },
    ]);
    expect(forCloudVm(user("/compact"), "português").message.content).toBe("/compact");
    expect(forCloudVm(user("/home/x.ts falha"), "português").message.content).toHaveLength(2);
    expect(forCloudVm(user("oi")).message.content).toBe("oi");
    const blockCommand: Parameters<typeof forCloudVm>[0] = {
      type: "user",
      parent_tool_use_id: null,
      message: { role: "user", content: [{ type: "text", text: "/review" }] },
    };
    expect(forCloudVm(blockCommand, "português").message.content).toEqual([
      { type: "text", text: "/review" },
    ]);
  });

  const sendUserFileFrame = (attachments: ReadonlyArray<object>) =>
    ({
      type: "user",
      parent_tool_use_id: null,
      session_id: "s",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "t1", content: "Sent 4 files" }],
      },
      tool_use_result: { attachments },
    }) as unknown as Parameters<typeof sentFileImages>[0];
  const mixedSend = sendUserFileFrame([
    { file_uuid: "v1", path: "demo.webm", isImage: false, media_type: "video/webm", size: 656_000 },
    { file_uuid: "i1", path: "a.png", isImage: true, media_type: "image/png", size: 10 },
    { file_uuid: "i2", path: "b.png", isImage: true, media_type: "image/png", size: 10 },
    { file_uuid: "i3", path: "c.png", isImage: true, media_type: "image/png", size: 10 },
  ]);

  it("keeps the images of a SendUserFile call that also sent a video", () => {
    expect(sentFileImages(mixedSend)).toEqual([
      { fileUuid: "i1", mediaType: "image/png", path: "a.png" },
      { fileUuid: "i2", mediaType: "image/png", path: "b.png" },
      { fileUuid: "i3", mediaType: "image/png", path: "c.png" },
    ]);
    expect(sentFileVideos(mixedSend)).toEqual([
      { fileUuid: "v1", mediaType: "video/webm", path: "demo.webm" },
    ]);
    expect(
      sentFileImages(
        sendUserFileFrame([
          { file_uuid: "big", isImage: true, media_type: "image/png", size: 50_000_000 },
          { file_uuid: "i1", isImage: true, media_type: "image/png", size: 10 },
        ]),
      ).map((image) => image.fileUuid),
    ).toEqual(["i1"]);
  });

  it("adds sent images to the tool result and records image paths and stored videos", () => {
    const withFiles = withSentFiles(
      mixedSend,
      [{ fileUuid: "i2", mediaType: "image/png", path: "b.png", base64: "iVBOR" }],
      [{ fileUuid: "v1", mediaType: "video/webm", path: "demo.webm", attachmentId: "t-1-webm" }],
    );
    expect(withFiles.type === "user" && withFiles.message.content).toEqual([
      {
        type: "tool_result",
        tool_use_id: "t1",
        content: [
          { type: "text", text: "Sent 4 files" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBOR" } },
        ],
      },
    ]);
    expect(withFiles.type === "user" && withFiles.tool_use_result).toMatchObject({
      [SENT_FILES_OUTPUT_KEY]: {
        imagePaths: ["b.png"],
        videos: [{ path: "demo.webm", attachmentId: "t-1-webm", mimeType: "video/webm" }],
      },
    });
  });

  it.effect("stores the sent video and skips only the image that fails to download", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-sent-" });
      const fileBytes = (_account: unknown, fileUuid: string): Effect.Effect<ArrayBuffer, string> =>
        fileUuid === "i2"
          ? Effect.fail("unavailable")
          : Effect.succeed(new TextEncoder().encode(fileUuid).buffer as ArrayBuffer);
      const frame = yield* downloadSentFiles(fileBytes, {} as never, mixedSend, {
        attachmentsDir,
        threadId: "claude-cloud:cse_1",
      });
      const sent = frame.type === "user" ? frame.tool_use_result : undefined;
      const { imagePaths, videos } = (sent as Record<string, SentFilesReference>)[
        SENT_FILES_OUTPUT_KEY
      ]!;
      expect(imagePaths).toEqual(["a.png", "c.png"]);
      expect(videos).toHaveLength(1);
      expect(videos[0]).toMatchObject({ path: "demo.webm", mimeType: "video/webm" });
      expect(videos[0]!.attachmentId).toMatch(/-webm$/);
      expect(
        yield* fileSystem.readFileString(`${attachmentsDir}/${videos[0]!.attachmentId}.webm`),
      ).toBe("v1");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("opens cloud threads on the cloud runner and others locally", () =>
    Effect.gen(function* () {
      const opened: Array<string> = [];
      const runner = (name: string) =>
        ({
          open: () => Effect.sync(() => opened.push(name)),
        }) as unknown as ClaudeAgentSdkQueryRunnerShape;
      const routed = routeClaudeQueryRunner(runner("local"), runner("cloud"));
      const open = (threadId: string) =>
        routed.open({
          threadId: ThreadId.make(threadId),
        } as Parameters<ClaudeAgentSdkQueryRunnerShape["open"]>[0]);
      yield* open("claude-cloud:cse_1");
      yield* open("thread-local");
      expect(opened).toEqual(["cloud", "local"]);
    }),
  );
});
