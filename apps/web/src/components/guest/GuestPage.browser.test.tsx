import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import {
  NodeId,
  RuntimeRequestId,
  GuestShareId,
  MessageId,
  RunId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  GUEST_COMMAND_OUTPUT_ROUTE,
  GUEST_HISTORY_ROUTE,
  GUEST_RENDER_ROUTE,
} from "@t3tools/contracts/guestShare";
import { GuestStreamEvent, type GuestShareView } from "@t3tools/contracts/guestStream";
import {
  type OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadHistoryPage,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { page } from "vite-plus/test/browser";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { GuestPage } from "./GuestPage";

vi.mock("./guestStream.logic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./guestStream.logic")>()),
  guestMediaUrl: (_shareId: string, path: string) =>
    `data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=#${path}`,
}));

const SHARE_ID = "share-1";
const encodeEvent = Schema.encodeSync(Schema.fromJsonString(Schema.toCodecJson(GuestStreamEvent)));
const encodeHistoryPage = Schema.encodeSync(
  Schema.fromJsonString(Schema.toCodecJson(OrchestrationV2ThreadHistoryPage)),
);

const fixture = makeThreadProjectionFixture();
const threadId = fixture.thread.id;
const started = DateTime.makeUnsafe("2026-10-23T10:00:00.000Z");
const finished = DateTime.makeUnsafe("2026-10-23T10:00:05.000Z");

const run = (id: string, ordinal: number, status: OrchestrationV2Run["status"]) =>
  ({
    id: RunId.make(id),
    threadId,
    ordinal,
    providerInstanceId: fixture.thread.providerInstanceId,
    modelSelection: fixture.thread.modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`user-${id}`),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: started,
    startedAt: started,
    completedAt: status === "running" ? null : finished,
    checkpointId: null,
    contextHandoffId: null,
  }) satisfies OrchestrationV2Run;

const itemBase = (id: string, ordinal: number, runId = "run-1") => ({
  id: TurnItemId.make(id),
  threadId,
  runId: RunId.make(runId),
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status: "completed" as const,
  title: null,
  startedAt: started,
  completedAt: finished,
  updatedAt: finished,
});

const reply = (id: string, ordinal: number, text: string, runId?: string) =>
  ({
    ...itemBase(id, ordinal, runId),
    type: "assistant_message",
    messageId: MessageId.make(id),
    text,
    streaming: false,
  }) satisfies OrchestrationV2TurnItem;

const items: ReadonlyArray<OrchestrationV2TurnItem> = [
  {
    ...itemBase("user", 0),
    type: "user_message",
    createdBy: "user",
    creationSource: "web",
    messageId: MessageId.make("user"),
    inputIntent: "turn_start",
    text: "Run the checks",
    attachments: [],
  },
  // As the owner's stream sends it: the output loads when the row expands.
  {
    ...itemBase("command", 1),
    type: "command_execution",
    input: "vp run check:changed",
    outputOmitted: true,
    exitCode: 0,
  },
  {
    ...itemBase("visual", 2),
    type: "dynamic_tool",
    toolName: "mcp__t3-code__html_render",
    input: null,
    output: { htmlRender: { attachmentId: "thread-a-1", title: "Chart", height: 200 } },
  },
  reply("reply", 3, "All checks pass."),
  // T3 Code sends this itself when a usage limit resets.
  {
    ...itemBase("resume", 4),
    type: "user_message",
    createdBy: "agent",
    creationSource: "server",
    messageId: MessageId.make("resume"),
    inputIntent: "turn_start",
    text: "Continue where you left off.",
    attachments: [],
  },
  {
    ...itemBase("secret", 5),
    status: "waiting",
    completedAt: null,
    type: "secret_request",
    label: "Stripe test key",
    reason: "",
    secretStatus: "pending",
  },
];

const variantLabels = ["Dense", "Airy", "Bold", "Calm", "Loud", "Quiet"];
const variantItems: ReadonlyArray<OrchestrationV2TurnItem> = [
  items[0]!,
  {
    ...itemBase("mockups", 1),
    type: "dynamic_tool",
    toolName: "mcp__t3-code__html_variants",
    input: null,
    output: {
      htmlRenders: variantLabels.map((label, index) => ({
        attachmentId: `thread-a-v${index}`,
        title: "Home",
        height: 300,
        label,
      })),
    },
  },
  reply("reply", 2, "Pick one."),
];

const view: GuestShareView = {
  shareId: GuestShareId.make(SHARE_ID),
  title: "Fix login",
  guestName: "Sam",
  expiresAt: "2026-10-24T10:00:00.000Z",
  messages: [],
  model: { driver: ProviderDriverKind.make("codex"), name: "GPT-5.4", shortName: "5.4" },
  canAnswer: false,
};

/** The stream's opening, as the server sends it: the share, then the owner's snapshot. */
const opening = (
  runs: ReadonlyArray<OrchestrationV2Run>,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  options: {
    readonly view?: GuestShareView;
    readonly runtimeRequests?: OrchestrationV2ThreadProjection["runtimeRequests"];
    readonly historyCursor?: string;
  } = {},
): ReadonlyArray<GuestStreamEvent> => [
  { type: "view", view: options.view ?? view },
  {
    type: "thread",
    item: {
      kind: "snapshot",
      snapshotSequence: 1,
      ...(options.historyCursor === undefined
        ? {}
        : { historyCursor: options.historyCursor, hasMoreHistory: true }),
      projection: {
        ...fixture,
        runs,
        turnItems,
        runtimeRequests: options.runtimeRequests ?? [],
        visibleTurnItems: turnItems.map((item, position) => ({
          position,
          visibility: "local",
          sourceThreadId: threadId,
          sourceItemId: item.id,
          item,
        })),
      },
    },
  },
];

const finalOutput = JSON.stringify({
  kind: "replace",
  text: "4 files checked\n",
  truncated: false,
  running: false,
});

/**
 * Delivers the opening as soon as the page subscribes, or a command's final output. `sources`
 * collects the streams, so a test can send more events.
 */
function fakeEventSource(
  events: ReadonlyArray<GuestStreamEvent>,
  sources: Array<EventTarget> = [],
) {
  return class extends EventTarget {
    static readonly CLOSED = 2;
    readyState = 1;
    constructor(readonly url: string) {
      super();
      sources.push(this);
      const frames = url.startsWith(GUEST_COMMAND_OUTPUT_ROUTE)
        ? [finalOutput]
        : events.map((event) => encodeEvent(event));
      queueMicrotask(() => {
        for (const data of frames) this.dispatchEvent(new MessageEvent("message", { data }));
      });
    }
    close() {
      this.readyState = 2;
    }
  };
}

function visit(path: string): Disposable {
  const previous = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState(window.history.state, "", path);
  return {
    [Symbol.dispose]: () => window.history.replaceState(window.history.state, "", previous),
  };
}

/** Three images across two replies, then a waiting question. */
const reviewStream = () =>
  fakeEventSource(
    opening(
      [run("run-1", 1, "completed"), run("run-2", 2, "running")],
      [
        items[0]!,
        reply("first", 1, "![alpha](/work/alpha.png) and ![beta](/work/beta.png)"),
        reply("second", 2, "![gamma](/work/gamma.png)"),
        {
          ...itemBase("question", 5, "run-2"),
          status: "waiting",
          completedAt: null,
          type: "user_input_request",
          requestId: REVIEW_REQUEST_ID,
          questions: [
            {
              id: "scope",
              header: "Scope",
              question: "How much should I change?",
              options: [{ label: "Everything", description: "Login and logout" }],
            },
          ],
        },
      ],
      {
        view: { ...view, canAnswer: true },
        runtimeRequests: [
          {
            id: REVIEW_REQUEST_ID,
            nodeId: NodeId.make("node-question"),
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "user_input",
            status: "pending",
            responseCapability: { type: "message" },
            createdAt: started,
            resolvedAt: null,
          },
        ],
      },
    ),
  ) as never;

const waitForImages = (container: Element) =>
  vi.waitFor(() => {
    const images = [...container.querySelectorAll<HTMLImageElement>("img[role=button]")];
    expect(images).toHaveLength(3);
  });

const REVIEW_REQUEST_ID = RuntimeRequestId.make("request-1");

describe("GuestPage", () => {
  it("shows the shared thread in the real timeline without opening an environment connection", async () => {
    using _page = visit(`/guest?share=${SHARE_ID}`);
    using _session = vi
      .spyOn(window, "fetch")
      .mockImplementation(async () => new Response(null, { status: 204 }));
    using _stream = vi
      .spyOn(window, "EventSource")
      .mockImplementation(fakeEventSource(opening([run("run-1", 1, "completed")], items)) as never);
    using socket = vi.spyOn(window, "WebSocket");
    const container = document.createElement("div");
    container.style.cssText = "height: 900px; width: 900px; display: flex; flex-direction: column;";
    await using screen = await render(<GuestPage />, { container });

    await expect.element(screen.getByText("All checks pass.")).toBeVisible();
    // Screen readers name who wrote each message: the owner, the agent, then T3 Code itself.
    await expect.element(screen.getByText("Continue where you left off.")).toBeInTheDocument();
    expect(
      screen
        .getByRole("heading", { level: 3 })
        .elements()
        .map((heading) => heading.textContent),
    ).toEqual(["Owner", "RenanCode", "T3 Code"]);
    // A finished turn folds its work, as it does for the owner; the command is inside.
    await userEvent.click(screen.getByRole("button", { name: /Worked for/ }));
    await expect.element(screen.getByText("vp run check:changed")).toBeVisible();
    // Expanding the command shows its output, read through the guest route.
    await userEvent.click(screen.getByText("vp run check:changed"));
    await expect.element(screen.getByText("4 files checked")).toBeVisible();
    await expect
      .element(screen.getByTitle("Chart"))
      .toHaveAttribute(
        "src",
        expect.stringContaining(`${GUEST_RENDER_ROUTE}?share=${SHARE_ID}&item=visual`),
      );
    // Guests cannot act on the thread, so no control offers to.
    expect(screen.container.querySelector('[aria-label="Fork from this response"]')).toBeNull();
    await expect
      .element(screen.getByText("Stripe test key · Waiting for an answer in the original thread"))
      .toBeVisible();
    expect(socket).not.toHaveBeenCalled();
    // The composer names the thread's model, as the owner's does, with nothing to pick.
    await expect.element(screen.getByLabelText("Model: GPT-5.4")).toBeVisible();
  });

  it("opens the live mockup viewer for the guest, without a choose button", async () => {
    using _page = visit(`/guest?share=${SHARE_ID}`);
    using _session = vi
      .spyOn(window, "fetch")
      .mockImplementation(async () => new Response(null, { status: 204 }));
    using _stream = vi
      .spyOn(window, "EventSource")
      .mockImplementation(
        fakeEventSource(opening([run("run-1", 1, "completed")], variantItems)) as never,
      );
    await page.viewport(1200, 900);
    await using screen = await render(<GuestPage />);

    await userEvent.click(screen.getByRole("button", { name: "Open Calm" }));
    const viewer = screen.getByRole("region", { name: "Mockup viewer" });
    await expect.element(viewer.getByText("D · Calm")).toBeVisible();
    await expect
      .element(viewer.getByTitle("Home"))
      .toHaveAttribute("src", expect.stringContaining("variant=3"));
    expect(viewer.getByRole("button", { name: /^Choose/ }).elements().length).toBe(0);

    await userEvent.click(viewer.getByRole("button", { name: "Show Quiet" }));
    await expect.element(viewer.getByText("F · Quiet")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(viewer).not.toBeInTheDocument();
  });

  it("lets the guest answer the agent's question on a link without approval", async () => {
    using _page = visit(`/guest?share=${SHARE_ID}`);
    using fetchSpy = vi
      .spyOn(window, "fetch")
      .mockImplementation(async () => new Response(null, { status: 204 }));
    const requestId = RuntimeRequestId.make("request-1");
    const question: OrchestrationV2TurnItem = {
      ...itemBase("question", 3),
      status: "waiting",
      completedAt: null,
      type: "user_input_request",
      requestId,
      questions: [
        {
          id: "scope",
          header: "Scope",
          question: "How much should I change?",
          options: [
            { label: "Only login", description: "Leave the rest" },
            { label: "Everything", description: "Login and logout" },
          ],
        },
      ],
    };
    using _stream = vi.spyOn(window, "EventSource").mockImplementation(
      fakeEventSource(
        opening([run("run-1", 1, "running")], [...items, question], {
          view: { ...view, canAnswer: true },
          runtimeRequests: [
            {
              id: requestId,
              nodeId: NodeId.make("node-question"),
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "message" },
              createdAt: started,
              resolvedAt: null,
            },
          ],
        }),
      ) as never,
    );
    await using screen = await render(<GuestPage />);

    await expect.element(screen.getByText("How much should I change?")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /Everything/ }));
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        `/api/guest/answer?share=${SHARE_ID}`,
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const body = fetchSpy.mock.calls.find(
      ([url]) => url === `/api/guest/answer?share=${SHARE_ID}`,
    )?.[1]?.body;
    expect(JSON.parse(String(body))).toEqual({
      shareId: SHARE_ID,
      requestId,
      answers: { scope: "Everything" },
    });
  });

  it("sends attached files with the message, as form data", async () => {
    using _page = visit(`/guest?share=${SHARE_ID}`);
    using fetchSpy = vi
      .spyOn(window, "fetch")
      .mockImplementation(async () => new Response(null, { status: 204 }));
    using _stream = vi
      .spyOn(window, "EventSource")
      .mockImplementation(fakeEventSource(opening([run("run-1", 1, "completed")], items)) as never);
    await using screen = await render(<GuestPage />);

    await expect.element(screen.getByLabelText("Attach files")).toBeVisible();
    const notes = new File(["hello"], "notes.txt", { type: "text/plain" });
    await userEvent.upload(screen.getByLabelText("Files to attach"), notes);
    await expect.element(screen.getByText("notes.txt")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        `/api/guest/messages?share=${SHARE_ID}`,
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const body = fetchSpy.mock.calls.find(
      ([url]) => url === `/api/guest/messages?share=${SHARE_ID}`,
    )?.[1]?.body;
    expect(body).toBeInstanceOf(FormData);
    const form = body as FormData;
    expect(form.get("shareId")).toBe(SHARE_ID);
    expect(form.get("text")).toBe("");
    expect((form.get("file") as File).name).toBe("notes.txt");
    // Sent files leave the composer.
    await expect.element(screen.getByText("notes.txt")).not.toBeInTheDocument();
  });

  it("reviews the thread's images beside the chat, which still takes the guest's answer", async () => {
    using _page = visit(`/guest?share=${SHARE_ID}`);
    using fetchSpy = vi
      .spyOn(window, "fetch")
      .mockImplementation(async () => new Response(null, { status: 204 }));
    using _stream = vi.spyOn(window, "EventSource").mockImplementation(reviewStream());
    await page.viewport(1200, 900);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <GuestPage />
      </AppAtomRegistryProvider>,
    );

    await waitForImages(screen.container);
    await userEvent.click(screen.getByRole("button", { name: "Preview beta" }));
    await expect.element(screen.getByRole("region", { name: "Media review" })).toBeVisible();
    await expect.element(screen.getByText("2 / 3")).toBeVisible();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(screen.getByText("3 / 3")).toBeVisible();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(screen.getByText("2 / 3")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: /Everything/ }));
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        `/api/guest/answer?share=${SHARE_ID}`,
        expect.objectContaining({ method: "POST" }),
      ),
    );

    await userEvent.keyboard("{Escape}");
    await expect
      .element(screen.getByRole("region", { name: "Media review" }))
      .not.toBeInTheDocument();
  });

  it("reviews media outside the thread's gallery by its own URL, not in a new tab", async () => {
    using _page = visit(`/guest?share=${SHARE_ID}`);
    using _fetch = vi
      .spyOn(window, "fetch")
      .mockImplementation(async () => new Response(null, { status: 204 }));
    using open = vi.spyOn(window, "open").mockImplementation(() => null);
    const thought = {
      // Its own run, so the "Worked for" fold another test opened stays closed here.
      ...itemBase("thought", 1, "run-media"),
      type: "reasoning",
      text: "![delta](/work/delta.png)",
      streaming: false,
    } satisfies OrchestrationV2TurnItem;
    using _stream = vi
      .spyOn(window, "EventSource")
      .mockImplementation(
        fakeEventSource(
          opening(
            [run("run-media", 1, "completed")],
            [
              { ...items[0]!, runId: RunId.make("run-media") },
              thought,
              reply("done", 2, "Done.", "run-media"),
            ],
          ),
        ) as never,
      );
    await page.viewport(1200, 900);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <GuestPage />
      </AppAtomRegistryProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: /Worked for/ }));
    const row = '[data-work-entry-id="thought"] [aria-expanded="false"]';
    await vi.waitFor(() => expect(screen.container.querySelector(row)).not.toBeNull());
    screen.container.querySelector<HTMLElement>(row)?.click();
    await vi.waitFor(() =>
      expect(screen.container.querySelectorAll("img[role=button]")).toHaveLength(1),
    );
    await userEvent.click(screen.getByRole("button", { name: "Preview delta" }));
    await expect.element(screen.getByRole("region", { name: "Media review" })).toBeVisible();
    await expect.element(screen.getByText("1 / 1")).toBeVisible();
    expect(open).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
  });

  it("peeks the pending question in a bottom sheet on a narrow screen", async () => {
    using _page = visit(`/guest?share=${SHARE_ID}`);
    using _stream = vi.spyOn(window, "EventSource").mockImplementation(reviewStream());
    await page.viewport(500, 900);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <GuestPage />
      </AppAtomRegistryProvider>,
    );

    await waitForImages(screen.container);
    await userEvent.click(screen.getByRole("button", { name: "Preview beta" }));
    await userEvent.click(screen.getByRole("button", { name: "How much should I change?" }));
    await expect.element(screen.getByRole("region", { name: "Media review" })).toBeVisible();

    await expect.element(screen.getByRole("button", { name: /Everything/ })).toBeVisible();
  });

  it("keeps the same text retyped while the send is pending", async () => {
    using _page = visit(`/guest?share=${SHARE_ID}`);
    const post = Promise.withResolvers<Response>();
    using fetchSpy = vi
      .spyOn(window, "fetch")
      .mockImplementation((url) =>
        url === `/api/guest/messages?share=${SHARE_ID}`
          ? post.promise
          : Promise.resolve(new Response(null, { status: 204 })),
      );
    using _stream = vi
      .spyOn(window, "EventSource")
      .mockImplementation(fakeEventSource(opening([run("run-1", 1, "completed")], items)) as never);
    await using screen = await render(<GuestPage />);

    const composer = screen.getByRole("textbox");
    await userEvent.fill(composer, "Same text");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        `/api/guest/messages?share=${SHARE_ID}`,
        expect.objectContaining({ method: "POST" }),
      ),
    );
    await userEvent.clear(composer);
    await userEvent.fill(composer, "Same text");

    await act(() => post.resolve(new Response(null, { status: 204 })));
    await expect.element(composer).toHaveValue("Same text");
  });

  it("loads earlier guest turns past notifications until reaching the earlier user message", async () => {
    using _page = visit(`/guest?share=${SHARE_ID}`);
    const notice: OrchestrationV2TurnItem = {
      ...itemBase("notice-1", 1),
      type: "notification",
      source: { kind: "monitor" },
      outcome: "completed",
      summary: "Checks finished",
    };
    const prompt: OrchestrationV2TurnItem = {
      ...itemBase("prompt-0", 0),
      type: "user_message",
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make("prompt-0"),
      inputIntent: "turn_start",
      text: "Original user request",
      attachments: [],
    };
    const row = (item: OrchestrationV2TurnItem) => ({
      position: 0,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: item.id,
      item,
    });
    const cursors: string[] = [];
    using _fetch = vi.spyOn(window, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(`${GUEST_HISTORY_ROUTE}?`)) {
        const cursor = new URL(url, window.location.origin).searchParams.get("cursor")!;
        cursors.push(cursor);
        const page: OrchestrationV2ThreadHistoryPage =
          cursor === "cursor-2"
            ? {
                snapshotSequence: 1,
                items: [row(notice)],
                nextCursor: "cursor-1",
                hasMoreHistory: true,
                hasEarlierUserMessage: true,
              }
            : {
                snapshotSequence: 1,
                items: [row(prompt)],
                nextCursor: null,
                hasMoreHistory: false,
              };
        return new Response(encodeHistoryPage(page), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(null, { status: 204 });
    });
    using _stream = vi.spyOn(window, "EventSource").mockImplementation(
      fakeEventSource(
        opening([run("run-1", 1, "completed")], [reply("tail", 2, "Latest reply")], {
          historyCursor: "cursor-2",
        }),
      ) as never,
    );
    await using screen = await render(<GuestPage />);
    await expect.element(screen.getByText("Latest reply")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Load earlier turns" }));
    await expect.element(screen.getByText("Original user request")).toBeInTheDocument();
    expect(cursors).toEqual(["cursor-2", "cursor-1"]);
  });
});
