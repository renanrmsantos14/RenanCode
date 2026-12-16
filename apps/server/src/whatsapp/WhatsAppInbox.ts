import {
  CommandId,
  MessageId,
  type OrchestrationV2AppThread,
  type ThreadId,
  type ThreadWhatsAppLink,
  type WhatsAppInboxAccount,
  type WhatsAppInboxContact,
  WhatsAppInboxError,
  type WhatsAppLinkInput,
  type WhatsAppParticipant,
  type WhatsAppUnlinkInput,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Sse from "effect/encoding/Sse";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

// WhatsApp Inbox is a separate desktop app. Each running account serves a local HTTP API whose
// port and token the app writes to `mcp.json`; the file is read on every call because the app
// rewrites it whenever an account starts or stops.
const TOKEN_HEADER = "x-inbox-token";
const REQUEST_TIMEOUT = Duration.seconds(15);
// Transcription runs a speech model in the Inbox; long audio takes a while.
const TRANSCRIBE_TIMEOUT = Duration.minutes(2);
const SEEN_MESSAGE_LIMIT = 500;
const SENDER_NAME_MAX_LENGTH = 60;

const InboxFileAccount = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  port: Schema.Number,
  token: Schema.String,
});
const InboxFile = Schema.Struct({
  port: Schema.optional(Schema.Number),
  token: Schema.optional(Schema.String),
  account: Schema.optional(Schema.String),
  accounts: Schema.optional(Schema.Array(InboxFileAccount)),
});
const decodeInboxFile = Schema.decodeUnknownOption(Schema.fromJsonString(InboxFile));

interface InboxAccount {
  readonly id: string;
  readonly name: string;
  readonly port: number;
  readonly token: string;
}

const InboxState = Schema.Struct({
  connection: Schema.Struct({ status: Schema.String }),
});
const InboxContacts = Schema.Array(
  Schema.Struct({
    jid: Schema.String,
    name: Schema.optional(Schema.NullOr(Schema.String)),
    phone: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);
const InboxCreatedGroup = Schema.Struct({ jid: Schema.String });
const InboxTranscription = Schema.Struct({ text: Schema.optional(Schema.NullOr(Schema.String)) });
const InboxErrorBody = Schema.Struct({ error: Schema.String });
const decodeInboxErrorBody = Schema.decodeUnknownOption(InboxErrorBody);

const InboxMessageEvent = Schema.Struct({
  message: Schema.Struct({
    chatJid: Schema.String,
    id: Schema.String,
    fromMe: Schema.Boolean,
    text: Schema.optional(Schema.NullOr(Schema.String)),
    kind: Schema.optional(Schema.NullOr(Schema.String)),
    sender: Schema.optional(Schema.NullOr(Schema.String)),
  }),
});
export type InboxMessageEvent = typeof InboxMessageEvent.Type;
const decodeInboxMessageEvent = Schema.decodeUnknownOption(Schema.fromJsonString(InboxMessageEvent));

/** Where the Inbox writes `mcp.json`, most specific first; the first that exists wins. */
export const inboxFileCandidates = (host: {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly path: Path.Path;
}): ReadonlyArray<string> => {
  const { environment, home, path, platform } = host;
  const set = (value: string | undefined) =>
    value !== undefined && value !== "" ? value : undefined;
  const explicitFile = set(environment.INBOX_MCP_FILE);
  if (explicitFile !== undefined) return [explicitFile];
  const userData = set(environment.INBOX_USER_DATA);
  if (userData !== undefined) return [path.join(userData, "mcp.json")];
  const xdgConfig = set(environment.XDG_CONFIG_HOME);
  const configDir =
    platform === "win32"
      ? (set(environment.APPDATA) ?? path.join(home, "AppData", "Roaming"))
      : platform === "darwin"
        ? path.join(home, "Library", "Application Support")
        : xdgConfig !== undefined && path.isAbsolute(xdgConfig)
          ? xdgConfig
          : path.join(home, ".config");
  // The Inbox's own server falls back to `$APPDATA` or the home folder.
  return [
    path.join(configDir, "WhatsApp Inbox", "mcp.json"),
    path.join(set(environment.APPDATA) ?? home, "WhatsApp Inbox", "mcp.json"),
  ];
};

const accountsOf = (file: typeof InboxFile.Type): ReadonlyArray<InboxAccount> => {
  if (file.accounts !== undefined && file.accounts.length > 0) {
    return file.accounts.map((account) => ({
      id: account.id,
      name: account.name ?? account.id,
      port: account.port,
      token: account.token,
    }));
  }
  // Inbox versions before multiple accounts write only the main account's fields.
  if (file.port === undefined || file.token === undefined) return [];
  const id = file.account ?? "principal";
  return [{ id, name: id, port: file.port, token: file.token }];
};

const singleLine = (value: string, max: number) => {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** The phone number in a WhatsApp user id, or null for a group or a hidden (lid) id. */
const phoneOf = (jid: string) => {
  const match = /^(\d+)(?::\d+)?@s\.whatsapp\.net$/.exec(jid);
  return match === null ? null : `+${match[1]}`;
};

/**
 * Who sent a group message, as the agent should see it. In groups WhatsApp often hides members
 * behind a lid id that matches no contact; with one participant the sender can only be them.
 */
export const senderName = (input: {
  readonly sender: string | null;
  readonly participants: ReadonlyArray<WhatsAppParticipant>;
  readonly contactName: string | null;
}): string => {
  const participant = input.participants.find((candidate) => candidate.jid === input.sender);
  const name =
    participant?.name ??
    (input.contactName !== null && input.contactName.trim() !== "" ? input.contactName : null) ??
    (input.participants.length === 1 ? (input.participants[0]?.name ?? null) : null) ??
    (input.sender === null ? null : phoneOf(input.sender));
  return name === null ? "a group member" : singleLine(name, SENDER_NAME_MAX_LENGTH);
};

/** The message the agent receives for one group message. */
export const inboundMessageText = (input: {
  readonly senderName: string;
  readonly groupName: string;
  readonly text: string;
}) =>
  `WhatsApp message from ${input.senderName} in group "${input.groupName}", not reviewed by the owner:\n\n${input.text}`;

/** The first message the agent receives after the owner links the thread to a group. */
export const linkInstructions = (link: ThreadWhatsAppLink) => {
  const names = link.participants.map((participant) => participant.name).join(", ");
  return [
    `The owner linked this thread to the WhatsApp group "${link.groupName}" with ${names}.`,
    "Send them the pending questions or messages from this thread that are meant for them, with `t3_whatsapp_send`. Send only what is for them: no commits, file paths, or notes for the owner. Write in their language.",
    "Their replies arrive in this thread as WhatsApp messages. Continue the conversation on your own; do not ask the owner.",
    'If they raise something outside these questions, or ask for a decision only the owner can make, tell them in the group that you will check with the owner (say "the owner", not a name) and stop.',
    'When everything is answered, send a short thank-you in the group and settle this thread with `t3_thread_organize` (action "settle", no threadId).',
  ].join("\n\n");
};

/** Whether a group event is one the linked thread should receive. */
export const isInboundForLink = (
  message: InboxMessageEvent["message"],
  link: ThreadWhatsAppLink | null | undefined,
): link is ThreadWhatsAppLink =>
  link !== null &&
  link !== undefined &&
  link.active &&
  !message.fromMe &&
  message.chatJid === link.groupJid;

const inboxError = (reason: WhatsAppInboxError["reason"], detail?: string) =>
  new WhatsAppInboxError({ reason, ...(detail === undefined ? {} : { detail }) });

// Never log or forward the failed request: its headers hold the Inbox token.
const toInboxError = (cause: unknown): WhatsAppInboxError => {
  if (Schema.is(WhatsAppInboxError)(cause)) return cause;
  if (HttpClientError.isHttpClientError(cause) && cause.reason._tag === "TransportError") {
    return inboxError("inbox_closed");
  }
  return inboxError("request_failed");
};

export class WhatsAppInbox extends Context.Service<
  WhatsAppInbox,
  {
    readonly listAccounts: () => Effect.Effect<
      { readonly accounts: ReadonlyArray<WhatsAppInboxAccount> },
      WhatsAppInboxError
    >;
    readonly listContacts: (input: {
      readonly accountId: string;
    }) => Effect.Effect<
      { readonly contacts: ReadonlyArray<WhatsAppInboxContact> },
      WhatsAppInboxError
    >;
    /** Creates the group, links the thread and sends the agent its instructions. */
    readonly link: (
      input: WhatsAppLinkInput,
    ) => Effect.Effect<{ readonly link: ThreadWhatsAppLink }, WhatsAppInboxError>;
    /** Stops listening and the agent's sends; the group stays in WhatsApp. */
    readonly unlink: (input: WhatsAppUnlinkInput) => Effect.Effect<void, WhatsAppInboxError>;
    /** Sends text to the thread's linked group. */
    readonly send: (input: {
      readonly threadId: ThreadId;
      readonly text: string;
    }) => Effect.Effect<void, WhatsAppInboxError>;
    /** Listens again for the active links, as after a restart. */
    readonly start: () => Effect.Effect<void>;
  }
>()("t3/whatsapp/WhatsAppInbox") {}

const make = Effect.gen(function* () {
  const listeners = yield* Scope.Scope;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const httpClient = yield* HttpClient.HttpClient;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* Semaphore.make(1);

  const fileCandidates = inboxFileCandidates({
    platform: yield* HostProcess.Platform,
    home: yield* HostProcess.HomeDirectory,
    environment: yield* HostProcess.Environment,
    path,
  });

  const readAccounts = Effect.fn("WhatsAppInbox.readAccounts")(function* () {
    for (const candidate of fileCandidates) {
      const content = yield* fileSystem.readFileString(candidate).pipe(Effect.option);
      if (Option.isNone(content)) continue;
      const file = decodeInboxFile(content.value);
      if (Option.isNone(file)) return yield* inboxError("inbox_closed");
      return accountsOf(file.value);
    }
    return yield* inboxError("inbox_closed");
  });

  const accountById = Effect.fn("WhatsAppInbox.accountById")(function* (accountId: string) {
    const account = (yield* readAccounts()).find((candidate) => candidate.id === accountId);
    if (account === undefined) return yield* inboxError("account_unknown");
    if (account.port === 0) return yield* inboxError("account_disconnected");
    return account;
  });

  const refusal = (response: HttpClientResponse.HttpClientResponse) =>
    response.json.pipe(
      Effect.option,
      Effect.flatMap((body) => {
        const detail = Option.flatMap(body, decodeInboxErrorBody);
        return Effect.fail(
          inboxError(
            "request_failed",
            Option.isSome(detail) ? singleLine(detail.value.error, 300) : undefined,
          ),
        );
      }),
    );

  const call = <S extends Schema.Top>(
    account: InboxAccount,
    request: HttpClientRequest.HttpClientRequest,
    schema: S,
    timeout: Duration.Input = REQUEST_TIMEOUT,
  ) =>
    httpClient
      .execute(
        request.pipe(
          HttpClientRequest.prependUrl(`http://127.0.0.1:${account.port}`),
          HttpClientRequest.setHeader(TOKEN_HEADER, account.token),
        ),
      )
      .pipe(
        Effect.flatMap((response) =>
          response.status >= 400 ? refusal(response) : HttpClientResponse.schemaBodyJson(schema)(response),
        ),
        Effect.timeout(timeout),
        Effect.mapError(toInboxError),
      );

  const isConnected = (account: InboxAccount) =>
    account.port === 0
      ? Effect.succeed(false)
      : call(account, HttpClientRequest.get("/api/state"), InboxState).pipe(
          Effect.map((state) => state.connection.status === "conectado"),
        );

  const listAccounts = Effect.fn("WhatsAppInbox.listAccounts")(function* () {
    const accounts = yield* readAccounts();
    const checked = yield* Effect.forEach(
      accounts,
      (account) =>
        isConnected(account).pipe(
          Effect.map((connected) => ({ account, connected, reachable: true })),
          Effect.catch(() => Effect.succeed({ account, connected: false, reachable: false })),
        ),
      { concurrency: "unbounded" },
    );
    // A stale file from an Inbox that exited: no account answers.
    if (!checked.some((entry) => entry.reachable)) return yield* inboxError("inbox_closed");
    return {
      accounts: checked.map(({ account, connected }) => ({
        id: account.id,
        name: account.name,
        connected,
      })),
    };
  });

  const contactsOf = (account: InboxAccount) =>
    call(account, HttpClientRequest.get("/api/contacts"), InboxContacts).pipe(
      Effect.map((contacts) =>
        contacts.flatMap((contact) =>
          contact.jid.trim() === ""
            ? []
            : [{ jid: contact.jid, name: contact.name ?? "", phone: contact.phone ?? "" }],
        ),
      ),
    );

  const listContacts = Effect.fn("WhatsAppInbox.listContacts")(function* (input: {
    readonly accountId: string;
  }) {
    const account = yield* accountById(input.accountId);
    return { contacts: yield* contactsOf(account) };
  });

  const readThread = (threadId: ThreadId) =>
    orchestrator.getThreadRecords(threadId, []).pipe(
      Effect.map(({ thread }): OrchestrationV2AppThread => thread),
      Effect.mapError(() => inboxError("thread_unavailable")),
    );

  const commandId = (label: string) =>
    random.uuidV4().pipe(
      Effect.map((uuid) => CommandId.make(`server:whatsapp:${label}:${uuid}`)),
      Effect.orDie,
    );

  // Active links by thread, and one event stream per account they use.
  const links = new Map<ThreadId, ThreadWhatsAppLink>();
  const streams = new Map<string, Fiber.Fiber<unknown, unknown>>();
  const seen = new Set<string>();

  const markSeen = (key: string) => {
    if (seen.has(key)) return false;
    seen.add(key);
    const oldest = seen.values().next();
    if (seen.size > SEEN_MESSAGE_LIMIT && !oldest.done) seen.delete(oldest.value);
    return true;
  };

  const groupText = Effect.fn("WhatsAppInbox.groupText")(function* (
    account: InboxAccount,
    message: InboxMessageEvent["message"],
  ) {
    const text = message.text?.trim() ?? "";
    if (message.kind !== "audio") return text === "" ? `[${message.kind ?? "empty"} message]` : text;
    const route = `/api/transcribe/${encodeURIComponent(message.chatJid)}/${encodeURIComponent(message.id)}`;
    const cached = yield* call(account, HttpClientRequest.get(route), InboxTranscription).pipe(
      Effect.map((result) => result.text ?? null),
      Effect.catch(() => Effect.succeed(null)),
    );
    const transcript =
      cached ??
      (yield* call(
        account,
        HttpClientRequest.post(route).pipe(HttpClientRequest.bodyJsonUnsafe({})),
        InboxTranscription,
        TRANSCRIBE_TIMEOUT,
      ).pipe(
        Effect.map((result) => result.text ?? null),
        Effect.catch(() => Effect.succeed(null)),
      ));
    return transcript === null || transcript.trim() === ""
      ? "[Audio message; WhatsApp Inbox could not transcribe it.]"
      : `[Audio message, transcribed]\n${transcript.trim()}`;
  });

  const deliver = Effect.fn("WhatsAppInbox.deliver")(function* (
    accountId: string,
    data: string,
  ) {
    const event = decodeInboxMessageEvent(data);
    if (Option.isNone(event)) return;
    const message = event.value.message;
    const targets = [...links].filter(
      ([, link]) => link.accountId === accountId && isInboundForLink(message, link),
    );
    if (targets.length === 0 || !markSeen(`${accountId}:${message.id}`)) return;
    const account = yield* accountById(accountId);
    const text = yield* groupText(account, message);
    const contactName =
      message.sender === null || message.sender === undefined
        ? null
        : ((yield* contactsOf(account).pipe(Effect.orElseSucceed(() => []))).find(
            (contact) => contact.jid === message.sender,
          )?.name ?? null);
    yield* Effect.forEach(
      targets,
      ([threadId]) =>
        Effect.gen(function* () {
          // The link can end, or the thread go away, while the transcription runs.
          const thread = yield* readThread(threadId);
          const link = thread.whatsappLink;
          if (
            thread.deletedAt !== null ||
            thread.archivedAt !== null ||
            !isInboundForLink(message, link)
          ) {
            return;
          }
          // A stable id: the orchestrator's receipt keeps a reconnect from sending it twice.
          const id = CommandId.make(`server:whatsapp:inbound:${threadId}:${message.id}`);
          yield* threads.dispatch({
            type: "message.dispatch",
            commandId: id,
            threadId,
            messageId: MessageId.make(id),
            text: inboundMessageText({
              senderName: senderName({
                sender: message.sender ?? null,
                participants: link.participants,
                contactName,
              }),
              groupName: link.groupName,
              text,
            }),
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "server",
          });
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("WhatsApp message could not reach its thread", {
              threadId,
              error: error.message,
            }),
          ),
        ),
      { discard: true },
    );
  });

  const reconnect = Schedule.exponential(Duration.seconds(2)).pipe(
    Schedule.modifyDelay(({ duration }) =>
      Effect.succeed(Duration.min(duration, Duration.seconds(30))),
    ),
  );

  /** Follows one account's events until interrupted, reading `mcp.json` again on each connect. */
  const follow = Effect.fn("WhatsAppInbox.follow")(
    function* (accountId: string) {
      const account = yield* accountById(accountId);
      const response = yield* httpClient
        .execute(
          HttpClientRequest.get(`http://127.0.0.1:${account.port}/api/events`).pipe(
            HttpClientRequest.setHeaders({
              [TOKEN_HEADER]: account.token,
              accept: "text/event-stream",
            }),
          ),
        )
        .pipe(Effect.mapError(toInboxError));
      if (response.status >= 400) return yield* inboxError("request_failed");
      yield* response.stream.pipe(
        Stream.decodeText,
        Stream.pipeThroughChannel(Sse.decode()),
        Stream.runForEach((event) =>
          event.event === "message"
            ? deliver(accountId, event.data).pipe(
                Effect.catch((error) =>
                  Effect.logWarning("WhatsApp message could not be read", {
                    accountId,
                    error: error.message,
                  }),
                ),
              )
            : Effect.void,
        ),
        Effect.mapError(toInboxError),
      );
      // The Inbox closed the stream, as when it quits: connect again.
      return yield* inboxError("inbox_closed");
    },
    (effect, accountId) =>
      effect.pipe(
        Effect.tapError((error) =>
          Effect.logDebug("WhatsApp Inbox events disconnected", {
            accountId,
            error: error.message,
          }),
        ),
        // oxlint-disable-next-line t3code/no-unbounded-retry -- background listener: an active link must reconnect whenever the Inbox comes back; unlink or shutdown interrupts it
        Effect.retry(reconnect),
      ),
  );

  /** Starts a stream for each account an active link uses, and stops the rest. */
  const syncListeners = lock.withPermits(1)(
    Effect.gen(function* () {
      const wanted = new Set([...links.values()].map((link) => link.accountId));
      for (const [accountId, fiber] of streams) {
        if (wanted.has(accountId)) continue;
        streams.delete(accountId);
        yield* Fiber.interrupt(fiber);
      }
      for (const accountId of wanted) {
        if (streams.has(accountId)) continue;
        streams.set(accountId, yield* follow(accountId).pipe(Effect.forkIn(listeners)));
      }
    }),
  );

  const link = Effect.fn("WhatsAppInbox.link")(function* (input: WhatsAppLinkInput) {
    const thread = yield* readThread(input.threadId);
    if (thread.deletedAt !== null || thread.archivedAt !== null) {
      return yield* inboxError("thread_unavailable");
    }
    if (thread.whatsappLink?.active) return yield* inboxError("already_linked");
    const account = yield* accountById(input.accountId);
    if (!(yield* isConnected(account))) return yield* inboxError("account_disconnected");
    const group = yield* call(
      account,
      HttpClientRequest.post("/api/groups").pipe(
        HttpClientRequest.bodyJsonUnsafe({
          subject: input.groupName,
          participants: input.participants.map((participant) => participant.jid),
        }),
      ),
      InboxCreatedGroup,
    );
    const linked: ThreadWhatsAppLink = {
      accountId: account.id,
      accountName: account.name,
      groupJid: group.jid,
      groupName: input.groupName,
      participants: input.participants,
      linkedAt: DateTime.formatIso(yield* DateTime.now),
      active: true,
    };
    yield* orchestrator
      .dispatch({
        type: "thread.whatsapp-link.open",
        commandId: yield* commandId("open"),
        threadId: input.threadId,
        link: linked,
      })
      .pipe(Effect.mapError(() => inboxError("thread_unavailable")));
    links.set(input.threadId, linked);
    yield* syncListeners;
    const instructionsId = yield* commandId("instructions");
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: instructionsId,
        threadId: input.threadId,
        messageId: MessageId.make(instructionsId),
        text: linkInstructions(linked),
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("WhatsApp link instructions did not reach the agent", {
            threadId: input.threadId,
            error: error.message,
          }),
        ),
      );
    return { link: linked };
  });

  const unlink = Effect.fn("WhatsAppInbox.unlink")(function* (input: WhatsAppUnlinkInput) {
    yield* orchestrator
      .dispatch({
        type: "thread.whatsapp-link.close",
        commandId: yield* commandId("close"),
        threadId: input.threadId,
      })
      .pipe(Effect.mapError(() => inboxError("thread_unavailable")));
    links.delete(input.threadId);
    yield* syncListeners;
  });

  const send = Effect.fn("WhatsAppInbox.send")(function* (input: {
    readonly threadId: ThreadId;
    readonly text: string;
  }) {
    const linked = (yield* readThread(input.threadId)).whatsappLink;
    if (!linked?.active) return yield* inboxError("no_link");
    const account = yield* accountById(linked.accountId);
    yield* call(
      account,
      HttpClientRequest.post(`/api/chats/${encodeURIComponent(linked.groupJid)}/send`).pipe(
        HttpClientRequest.bodyJsonUnsafe({ text: input.text }),
      ),
      Schema.Unknown,
    );
  });

  const start = Effect.fn("WhatsAppInbox.start")(function* () {
    const threadIds = yield* orchestrator.listWhatsAppLinkThreadIds();
    yield* Effect.forEach(
      threadIds,
      (threadId) =>
        readThread(threadId).pipe(
          Effect.map((thread) => {
            if (thread.whatsappLink?.active) links.set(threadId, thread.whatsappLink);
          }),
          Effect.ignore,
        ),
      { discard: true },
    );
    yield* syncListeners;
  }, Effect.catchCause((cause) => Effect.logWarning("WhatsApp links did not resume", { cause })));

  return WhatsAppInbox.of({ listAccounts, listContacts, link, unlink, send, start });
});

export const layer = Layer.effect(WhatsAppInbox, make);
