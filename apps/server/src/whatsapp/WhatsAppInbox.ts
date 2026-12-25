import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type ChatAttachment,
  ChatAttachmentId,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import {
  type ThreadWhatsAppLink,
  type WhatsAppInboxAccount,
  type WhatsAppInboxContact,
  WhatsAppInboxError,
  type WhatsAppLinkInput,
  type WhatsAppUnlinkInput,
} from "@t3tools/contracts/whatsappLink";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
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
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Mime from "effect/http/Mime";

import {
  attachmentFileExtension,
  attachmentRelativePath,
  chatAttachmentStableKey,
  createDeterministicAttachmentId,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { matchesImageSignature } from "../guest/guestAttachments.ts";
import { inferImageExtension } from "../imageMime.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as WhatsAppLinkPreview from "./linkPreview.ts";
import { inboundMessageText, linkInstructions, senderName } from "./whatsappPrompts.ts";

// WhatsApp Inbox is a separate desktop app. Each running account serves a local HTTP API whose
// port and token the app writes to `mcp.json`; the file is read on every call because the app
// rewrites it whenever an account starts or stops.
const TOKEN_HEADER = "x-inbox-token";
const REQUEST_TIMEOUT = Duration.seconds(15);
// Transcription runs a speech model in the Inbox; long audio takes a while.
const TRANSCRIBE_TIMEOUT = Duration.minutes(2);
const MEDIA_TIMEOUT = Duration.minutes(2);
const SEEN_MESSAGE_LIMIT = 500;
// The Inbox pings its event stream every ~25 s; this much silence means the connection is dead.
const EVENTS_IDLE_TIMEOUT = Duration.seconds(75);
const RECONNECT_MAX_DELAY_MS = 30_000;
// Group messages waiting for transcription or delivery; the reader pauses when it fills.
const INBOUND_QUEUE_LIMIT = 100;
const CONTACTS_TTL_MS = 10 * 60_000;
// An unknown sender refreshes the contacts at most this often.
const CONTACTS_MISS_REFRESH_MS = 60_000;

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
const InboxChats = Schema.Array(
  Schema.Struct({
    jid: Schema.String,
    name: Schema.optional(Schema.NullOr(Schema.String)),
    isGroup: Schema.optional(Schema.NullOr(Schema.Boolean)),
  }),
);
const InboxTranscription = Schema.Struct({ text: Schema.optional(Schema.NullOr(Schema.String)) });
const InboxErrorBody = Schema.Struct({ error: Schema.String });
const decodeInboxErrorBody = Schema.decodeUnknownOption(InboxErrorBody);
const isWhatsAppInboxError = Schema.is(WhatsAppInboxError);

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
type InboxMessage = InboxMessageEvent["message"];
const decodeInboxMessageEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(InboxMessageEvent),
);

/** Where the Inbox writes `mcp.json`, most specific first; the first that exists wins. */
const inboxFileCandidates = (host: {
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
    return file.accounts.flatMap((account) =>
      account.id.trim() === ""
        ? []
        : [
            {
              id: account.id,
              name: account.name ?? account.id,
              port: account.port,
              token: account.token,
            },
          ],
    );
  }
  // Inbox versions before multiple accounts write only the main account's fields.
  if (file.port === undefined || file.token === undefined) return [];
  const id = file.account === undefined || file.account.trim() === "" ? "principal" : file.account;
  return [{ id, name: id, port: file.port, token: file.token }];
};

const singleLine = (value: string, max: number) => {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** Whether a group event is one the linked thread should receive. */
const isInboundForLink = (
  message: InboxMessageEvent["message"],
  link: ThreadWhatsAppLink | null | undefined,
): link is ThreadWhatsAppLink =>
  link !== null &&
  link !== undefined &&
  link.active &&
  !message.fromMe &&
  message.chatJid === link.groupJid;

// Kinds whose file the agent receives; audio arrives transcribed instead.
const MEDIA_LABELS: Readonly<Record<string, string>> = {
  image: "Image",
  sticker: "Sticker",
  video: "Video",
  document: "Document",
};

/** A group message's file as downloaded, or why it stays out of the thread. */
export type InboundMedia =
  | {
      readonly _tag: "attach";
      readonly type: "image" | "file";
      readonly bytes: Uint8Array;
      readonly mimeType: string;
      readonly fileName: string | null;
    }
  | { readonly _tag: "too_large"; readonly sizeBytes: number | null }
  | { readonly _tag: "unavailable" };

/** How a downloaded file reaches the thread, within the limits providers accept. */
export const inboundMediaPlan = (input: {
  readonly kind: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}): "image" | "file" | "too_large" | "unavailable" => {
  if (input.sizeBytes <= 0) return "unavailable";
  if (
    (input.kind === "image" || input.kind === "sticker") &&
    isProviderSendTurnSupportedImageMimeType(input.mimeType) &&
    input.sizeBytes <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
  ) {
    return "image";
  }
  return input.sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES ? "file" : "too_large";
};

const megabytes = (bytes: number) => `${Math.ceil(bytes / (1024 * 1024))} MB`;

/** What the agent reads for a media message: what came with it, then the caption. */
export const inboundMediaText = (kind: string, caption: string, media: InboundMedia) => {
  const label = MEDIA_LABELS[kind] ?? "File";
  const name =
    media._tag === "attach" && media.fileName !== null
      ? ` "${singleLine(media.fileName, 120)}"`
      : "";
  const note =
    media._tag === "too_large"
      ? `[${label} not attached: ${media.sizeBytes === null ? "it" : megabytes(media.sizeBytes)} is over the ${megabytes(PROVIDER_SEND_TURN_MAX_FILE_BYTES)} limit.]`
      : media._tag === "unavailable"
        ? `[${label} could not be downloaded from WhatsApp Inbox.]`
        : kind === "video"
          ? `[Video${name} attached as a file; its audio was not transcribed.]`
          : `[${label}${name} attached.]`;
  return caption === "" ? note : `${note}\n${caption}`;
};

/** The original name from the Inbox's `filename*=UTF-8''…` download header. */
const dispositionFileName = (header: string | undefined) => {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header ?? "")?.[1];
  if (encoded === undefined) return null;
  try {
    const name = decodeURIComponent(encoded).trim();
    return name === "" ? null : name;
  } catch {
    return null;
  }
};

/** Why `t3_whatsapp_link` could not pick a group or contacts; the message is for the agent. */
export class WhatsAppAgentLinkRefusal extends Schema.TaggedError<WhatsAppAgentLinkRefusal>()(
  "WhatsAppAgentLinkRefusal",
  { message: Schema.String },
) {}

const refuse = (message: string) => new WhatsAppAgentLinkRefusal({ message });

const foldName = (value: string) =>
  value.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase();
const sameName = (left: string, right: string) => foldName(left) === foldName(right);

const quotedList = (names: ReadonlyArray<string>, max = 10) =>
  names
    .slice(0, max)
    .map((name) => `"${singleLine(name, 80)}"`)
    .join(", ");

const inboxError = (reason: WhatsAppInboxError["reason"], detail?: string) =>
  new WhatsAppInboxError({ reason, ...(detail === undefined ? {} : { detail }) });

// Never log or forward the failed request: its headers hold the Inbox token.
const toInboxError = (cause: unknown): WhatsAppInboxError => {
  if (isWhatsAppInboxError(cause)) return cause;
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
    /**
     * The agent links its own thread: to the existing group named `groupName`, or, when none
     * exists and it names contacts, to a new group with them. Returns the link instructions.
     */
    readonly agentLink: (input: {
      readonly threadId: ThreadId;
      readonly groupName: string;
      readonly contactNames: ReadonlyArray<string>;
    }) => Effect.Effect<
      {
        readonly link: ThreadWhatsAppLink;
        readonly created: boolean;
        readonly instructions: string;
      },
      WhatsAppInboxError | WhatsAppAgentLinkRefusal
    >;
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
  const config = yield* ServerConfig.ServerConfig;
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
          Effect.gen(function* () {
            if (response.status >= 400) return yield* refusal(response);
            return yield* HttpClientResponse.schemaBodyJson(schema)(response);
          }),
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
          Effect.orElseSucceed(() => ({ account, connected: false, reachable: false })),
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

  // Active links by thread, and one listener per account they use.
  const links = new Map<ThreadId, ThreadWhatsAppLink>();
  const streams = new Map<string, Fiber.Fiber<unknown, unknown>>();
  const seen = new Set<string>();
  const linking = new Set<ThreadId>();
  const contactNames = new Map<
    string,
    { readonly at: number; readonly names: ReadonlyMap<string, string> }
  >();

  const remember = (key: string) => {
    seen.add(key);
    const oldest = seen.values().next();
    if (seen.size > SEEN_MESSAGE_LIMIT && !oldest.done) seen.delete(oldest.value);
  };

  const linkedThreads = (accountId: string, message: InboxMessage) =>
    [...links]
      .filter(([, link]) => link.accountId === accountId && isInboundForLink(message, link))
      .map(([threadId]) => threadId);

  /** A contact's name, from a per-account cache refreshed when stale or missing the sender. */
  const contactName = Effect.fn("WhatsAppInbox.contactName")(function* (
    account: InboxAccount,
    jid: string,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const cached = contactNames.get(account.id);
    const age = cached === undefined ? Number.POSITIVE_INFINITY : now - cached.at;
    const hit = cached?.names.get(jid) ?? null;
    if ((hit !== null && age < CONTACTS_TTL_MS) || age < CONTACTS_MISS_REFRESH_MS) return hit;
    const contacts = yield* contactsOf(account).pipe(Effect.option);
    if (Option.isNone(contacts)) return hit;
    const names = new Map(
      contacts.value.flatMap((contact) =>
        contact.name.trim() === "" ? [] : [[contact.jid, contact.name] as const],
      ),
    );
    contactNames.set(account.id, { at: now, names });
    return names.get(jid) ?? null;
  });

  const linkPreviews = yield* WhatsAppLinkPreview.make();

  const groupText = Effect.fn("WhatsAppInbox.groupText")(function* (
    account: InboxAccount,
    message: InboxMessage,
  ) {
    const text = message.text?.trim() ?? "";
    if (message.kind !== "audio") {
      if (text === "") return `[${message.kind ?? "empty"} message]`;
      return yield* linkPreviews.withPreviews(text);
    }
    const route = `/api/transcribe/${encodeURIComponent(message.chatJid)}/${encodeURIComponent(message.id)}`;
    const cached = yield* call(account, HttpClientRequest.get(route), InboxTranscription).pipe(
      Effect.map((result) => result.text ?? null),
      Effect.orElseSucceed(() => null),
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
        Effect.orElseSucceed(() => null),
      ));
    return transcript === null || transcript.trim() === ""
      ? "[Audio message; WhatsApp Inbox could not transcribe it.]"
      : `[Audio message, transcribed]\n${transcript.trim()}`;
  });

  const readMedia = Effect.fn("WhatsAppInbox.readMedia")(function* (
    response: HttpClientResponse.HttpClientResponse,
    kind: string,
  ): Effect.fn.Return<InboundMedia, HttpClientError.HttpClientError> {
    if (response.status >= 400) return { _tag: "unavailable" };
    const declared = Number(response.headers["content-length"]);
    if (Number.isFinite(declared) && declared > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
      return { _tag: "too_large", sizeBytes: declared };
    }
    // Without a Content-Length, stop reading at the cap instead of holding a huge video in memory.
    const chunks: Array<Uint8Array> = [];
    let received = 0;
    yield* response.stream.pipe(
      Stream.takeWhile((chunk) => {
        received += chunk.byteLength;
        if (received <= PROVIDER_SEND_TURN_MAX_FILE_BYTES) chunks.push(chunk);
        return received <= PROVIDER_SEND_TURN_MAX_FILE_BYTES;
      }),
      Stream.runDrain,
    );
    if (received > PROVIDER_SEND_TURN_MAX_FILE_BYTES) return { _tag: "too_large", sizeBytes: null };
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const mimeType =
      (response.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ||
      "application/octet-stream";
    const plan = inboundMediaPlan({ kind, mimeType, sizeBytes: bytes.byteLength });
    if (plan === "too_large") return { _tag: "too_large", sizeBytes: bytes.byteLength };
    if (plan === "unavailable") return { _tag: "unavailable" };
    return {
      _tag: "attach",
      // A body that is not the image its type claims would fail the provider turn.
      type: plan === "image" && !matchesImageSignature(mimeType, bytes) ? "file" : plan,
      bytes,
      mimeType,
      fileName: dispositionFileName(response.headers["content-disposition"]),
    };
  });

  /** The file a group member sent, held to the size a provider accepts. Never fails. */
  const downloadMedia = (account: InboxAccount, message: InboxMessage, kind: string) =>
    httpClient
      .execute(
        HttpClientRequest.get(
          `/api/media/${encodeURIComponent(message.chatJid)}/${encodeURIComponent(message.id)}`,
        ).pipe(
          HttpClientRequest.setUrlParam("download", "1"),
          HttpClientRequest.prependUrl(`http://127.0.0.1:${account.port}`),
          HttpClientRequest.setHeader(TOKEN_HEADER, account.token),
        ),
      )
      .pipe(
        Effect.flatMap((response) => readMedia(response, kind)),
        Effect.timeout(MEDIA_TIMEOUT),
        Effect.orElseSucceed((): InboundMedia => ({ _tag: "unavailable" })),
      );

  /** Writes the file into the thread's attachments once; the stable id lets a retry reuse it. */
  const storeMedia = Effect.fn("WhatsAppInbox.storeMedia")(function* (
    threadId: ThreadId,
    message: InboxMessage,
    kind: string,
    media: Extract<InboundMedia, { readonly _tag: "attach" }>,
  ) {
    const fromName = attachmentFileExtension(media.fileName ?? "");
    const fromMime = Mime.getExtension(media.mimeType).pipe(
      Option.map((value) => attachmentFileExtension(`file.${value}`)),
      Option.getOrElse(() => ".bin"),
    );
    // Videos and oversized photos often come without a name; their type still gives the extension.
    const extension =
      media.type === "image"
        ? inferImageExtension({ mimeType: media.mimeType })
        : fromName === ".bin"
          ? fromMime
          : fromName;
    const rawId = createDeterministicAttachmentId(
      threadId,
      chatAttachmentStableKey(message.id, 0, media.bytes),
      media.type === "file" ? extension : undefined,
    );
    if (rawId === null) return yield* inboxError("thread_unavailable");
    // The original name is the participant's text, so it stays inside the fence, not here.
    const base = {
      id: ChatAttachmentId.make(rawId),
      name: `whatsapp-${kind}${extension}`,
      sizeBytes: media.bytes.byteLength,
    };
    const attachment: ChatAttachment =
      media.type === "image"
        ? { ...base, type: "image", mimeType: media.mimeType }
        : { ...base, type: "file", mimeType: media.mimeType.slice(0, 100) };
    const relativePath = attachmentRelativePath(attachment);
    if (relativePath === null) return yield* inboxError("request_failed");
    const filePath = path.join(config.attachmentsDir, relativePath);
    if (yield* fileSystem.exists(filePath)) return attachment;
    // The `.part` name lets the stale-upload sweep remove a crashed write.
    const partialPath = `${filePath}.${yield* random.uuidV4()}.part`;
    yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
    yield* fileSystem.writeFile(partialPath, media.bytes);
    yield* fileSystem.rename(partialPath, filePath);
    return attachment;
  });

  /** Sends one group message to a linked thread. False when it should be tried again. */
  const deliverTo = Effect.fn("WhatsAppInbox.deliverTo")(
    function* (
      threadId: ThreadId,
      message: InboxMessage,
      text: string,
      contact: string | null,
      media: InboundMedia | null,
    ) {
      // The link can end, or the thread go away, while the transcription runs.
      const thread = yield* readThread(threadId);
      const link = thread.whatsappLink;
      if (thread.deletedAt !== null) {
        links.delete(threadId);
        // Forked: this runs inside the listener that the sync may stop.
        yield* syncListeners.pipe(Effect.forkIn(listeners));
        return true;
      }
      // An archived thread keeps its link and receives again once unarchived.
      if (thread.archivedAt !== null || !isInboundForLink(message, link)) return true;
      const attachments =
        media?._tag === "attach"
          ? [yield* storeMedia(threadId, message, message.kind ?? "file", media)]
          : [];
      // A stable id: the orchestrator's receipt keeps a retry from sending it twice.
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
            contactName: contact,
          }),
          groupName: link.groupName,
          text,
          attached: attachments.length > 0,
        }),
        attachments,
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "server",
      });
      return true;
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((error) =>
          Effect.logWarning("WhatsApp message could not reach its thread", {
            threadId,
            error: error.message,
          }).pipe(Effect.as(false)),
        ),
      ),
  );

  const handleMessage = Effect.fn("WhatsAppInbox.handleMessage")(function* (
    accountId: string,
    message: InboxMessage,
  ) {
    const key = `${accountId}:${message.id}`;
    const targets = linkedThreads(accountId, message);
    if (targets.length === 0 || seen.has(key)) return;
    const account = yield* accountById(accountId);
    const kind = message.kind ?? "";
    const media = Object.hasOwn(MEDIA_LABELS, kind)
      ? yield* downloadMedia(account, message, kind)
      : null;
    const text =
      media === null
        ? yield* groupText(account, message)
        : inboundMediaText(kind, message.text?.trim() ?? "", media);
    const contact =
      message.sender === null || message.sender === undefined
        ? null
        : yield* contactName(account, message.sender);
    const delivered = yield* Effect.forEach(targets, (threadId) =>
      deliverTo(threadId, message, text, contact, media),
    );
    // Seen only once every thread has it, so a failed dispatch can come again.
    if (delivered.every(Boolean)) remember(key);
  });

  const reconnectDelay = (failures: number) =>
    Duration.millis(Math.min(2_000 * 2 ** Math.min(failures - 1, 5), RECONNECT_MAX_DELAY_MS));

  /** One connection to an account's events; queues the messages linked threads wait for. */
  const connect = Effect.fn("WhatsAppInbox.connect")(function* (
    accountId: string,
    inbound: Queue.Queue<InboxMessage>,
    onConnected: () => void,
  ) {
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
    onConnected();
    yield* response.stream.pipe(
      // Ends a connection that went silent without closing, as after the machine sleeps.
      Stream.timeout(EVENTS_IDLE_TIMEOUT),
      Stream.decodeText,
      Stream.pipeThroughChannel(Sse.decode()),
      Stream.runForEach((event) => {
        if (event.event !== "message") return Effect.void;
        const decoded = decodeInboxMessageEvent(event.data);
        if (Option.isNone(decoded)) return Effect.void;
        const message = decoded.value.message;
        if (linkedThreads(accountId, message).length === 0) return Effect.void;
        return Queue.offer(inbound, message).pipe(Effect.asVoid);
      }),
      Effect.mapError(toInboxError),
    );
    // The Inbox closed the stream, as when it quits, or it went silent: connect again.
    return yield* inboxError("inbox_closed");
  });

  /**
   * Follows one account's events until interrupted, reading `mcp.json` again on each connect.
   * Messages are handled in order by a separate fiber, so a long transcription never stalls the
   * stream; the backoff starts over after each successful connection.
   */
  const listen = Effect.fn("WhatsAppInbox.listen")(function* (accountId: string) {
    const inbound = yield* Queue.bounded<InboxMessage>(INBOUND_QUEUE_LIMIT);
    yield* Effect.forkChild(
      Queue.take(inbound).pipe(
        Effect.flatMap((message) => handleMessage(accountId, message)),
        Effect.catch((error) =>
          Effect.logWarning("WhatsApp message could not be read", {
            accountId,
            error: error.message,
          }),
        ),
        Effect.catchDefect((defect) =>
          Effect.logError("WhatsApp message handling failed", {
            accountId,
            defect: String(defect),
          }),
        ),
        Effect.forever,
      ),
    );
    let failures = 0;
    return yield* Effect.suspend(() =>
      connect(accountId, inbound, () => {
        failures = 0;
      }),
    ).pipe(
      Effect.catch((error) =>
        Effect.logDebug("WhatsApp Inbox events disconnected", {
          accountId,
          error: error.message,
        }),
      ),
      Effect.catchDefect((defect) =>
        Effect.logError("WhatsApp Inbox listener failed", {
          accountId,
          defect: String(defect),
        }),
      ),
      Effect.andThen(
        Effect.suspend(() => {
          failures += 1;
          return Effect.sleep(reconnectDelay(failures));
        }),
      ),
      Effect.forever,
    );
  });

  /** Starts a listener for each account an active link uses, and stops the rest. */
  const syncListeners: Effect.Effect<void> = lock.withPermits(1)(
    Effect.gen(function* () {
      const wanted = new Set([...links.values()].map((link) => link.accountId));
      for (const [accountId, fiber] of streams) {
        if (wanted.has(accountId)) continue;
        streams.delete(accountId);
        yield* Fiber.interrupt(fiber);
      }
      for (const accountId of wanted) {
        if (streams.has(accountId)) continue;
        streams.set(accountId, yield* listen(accountId).pipe(Effect.forkIn(listeners)));
      }
    }),
  );

  const linkableThread = Effect.fn("WhatsAppInbox.linkableThread")(function* (threadId: ThreadId) {
    const thread = yield* readThread(threadId);
    if (thread.deletedAt !== null || thread.archivedAt !== null) {
      return yield* inboxError("thread_unavailable");
    }
    return thread;
  });

  const createGroup = (
    account: InboxAccount,
    groupName: string,
    participants: ReadonlyArray<{ readonly jid: string }>,
  ) =>
    call(
      account,
      HttpClientRequest.post("/api/groups").pipe(
        HttpClientRequest.bodyJsonUnsafe({
          subject: groupName,
          participants: participants.map((participant) => participant.jid),
        }),
      ),
      InboxCreatedGroup,
    );

  /** Saves the link and starts listening. One group feeds one thread, so older links close. */
  const openLink = Effect.fn("WhatsAppInbox.openLink")(function* (
    threadId: ThreadId,
    linked: ThreadWhatsAppLink,
    created: boolean,
  ) {
    yield* orchestrator
      .dispatch({
        type: "thread.whatsapp-link.open",
        commandId: yield* commandId("open"),
        threadId,
        link: linked,
      })
      .pipe(
        Effect.tapError(() =>
          created
            ? Effect.logError("WhatsApp group was created but the thread link was not saved", {
                threadId,
                accountId: linked.accountId,
                orphanGroupJid: linked.groupJid,
              })
            : Effect.void,
        ),
        Effect.mapError(() => inboxError("thread_unavailable")),
      );
    links.set(threadId, linked);
    const previous = [...links].filter(
      ([otherId, other]) =>
        otherId !== threadId &&
        other.accountId === linked.accountId &&
        other.groupJid === linked.groupJid,
    );
    yield* Effect.forEach(
      previous,
      ([otherId]) =>
        Effect.gen(function* () {
          yield* orchestrator.dispatch({
            type: "thread.whatsapp-link.close",
            commandId: yield* commandId("close"),
            threadId: otherId,
          });
          links.delete(otherId);
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Older WhatsApp link to the same group did not close", {
              threadId: otherId,
              error: String(error),
            }),
          ),
        ),
      { discard: true },
    );
    yield* syncListeners;
  });

  const createLink = Effect.fn("WhatsAppInbox.createLink")(function* (input: WhatsAppLinkInput) {
    const thread = yield* linkableThread(input.threadId);
    if (thread.whatsappLink?.active) return yield* inboxError("already_linked");
    const account = yield* accountById(input.accountId);
    if (!(yield* isConnected(account))) return yield* inboxError("account_disconnected");
    const group = yield* createGroup(account, input.groupName, input.participants);
    const linked: ThreadWhatsAppLink = {
      accountId: account.id,
      accountName: account.name,
      groupJid: group.jid,
      groupName: input.groupName,
      participants: input.participants,
      linkedAt: DateTime.formatIso(yield* DateTime.now),
      active: true,
    };
    yield* openLink(input.threadId, linked, true);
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

  // Two clicks, two clients or two agent calls at once would otherwise each create a group.
  const exclusive = <A, E>(threadId: ThreadId, effect: Effect.Effect<A, E>) =>
    Effect.suspend((): Effect.Effect<A, E | WhatsAppInboxError> => {
      if (linking.has(threadId)) return Effect.fail(inboxError("already_linked"));
      linking.add(threadId);
      return effect.pipe(Effect.ensuring(Effect.sync(() => linking.delete(threadId))));
    });

  const link = Effect.fn("WhatsAppInbox.link")(function* (input: WhatsAppLinkInput) {
    return yield* exclusive(input.threadId, createLink(input));
  });

  const connectedAccounts = Effect.fn("WhatsAppInbox.connectedAccounts")(function* () {
    const accounts = yield* readAccounts();
    const checked = yield* Effect.forEach(
      accounts,
      (account) =>
        isConnected(account).pipe(
          Effect.map((connected) => ({ account, connected, reachable: true })),
          Effect.orElseSucceed(() => ({ account, connected: false, reachable: false })),
        ),
      { concurrency: "unbounded" },
    );
    if (!checked.some((entry) => entry.reachable)) return yield* inboxError("inbox_closed");
    const connected = checked.flatMap((entry) => (entry.connected ? [entry.account] : []));
    if (connected.length === 0) return yield* inboxError("account_disconnected");
    return connected;
  });

  /**
   * Each named contact must match exactly one contact, by full name first, then by the start of a
   * word in it, so "Ana" never picks "Joana".
   */
  const resolveContacts = Effect.fn("WhatsAppInbox.resolveContacts")(function* (
    account: InboxAccount,
    contactNames: ReadonlyArray<string>,
  ) {
    const contacts = (yield* contactsOf(account)).filter((contact) => contact.name.trim() !== "");
    const resolved = yield* Effect.forEach(contactNames, (wanted) => {
      const exact = contacts.filter((contact) => sameName(contact.name, wanted));
      const needle = foldName(wanted);
      const matches =
        exact.length > 0
          ? exact
          : contacts.filter((contact) => {
              const name = foldName(contact.name);
              return name.startsWith(needle) || name.includes(` ${needle}`);
            });
      const unique = [...new Map(matches.map((contact) => [contact.jid, contact])).values()];
      const [contact] = unique;
      if (unique.length === 1 && contact !== undefined) {
        return Effect.succeed({ jid: contact.jid, name: contact.name });
      }
      return Effect.fail(
        refuse(
          unique.length === 0
            ? `No WhatsApp contact matches "${singleLine(wanted, 80)}".`
            : `"${singleLine(wanted, 80)}" matches several contacts: ${quotedList(unique.map((contact) => contact.name))}. Use the full name.`,
        ),
      );
    });
    // Two names for the same person would add them twice.
    return [...new Map(resolved.map((participant) => [participant.jid, participant])).values()];
  });

  const createAgentLink = Effect.fn("WhatsAppInbox.createAgentLink")(function* (input: {
    readonly threadId: ThreadId;
    readonly groupName: string;
    readonly contactNames: ReadonlyArray<string>;
  }) {
    const thread = yield* linkableThread(input.threadId);
    // The group must come from the owner's own words, not from a page or tool result the agent read.
    const { messages } = yield* orchestrator
      .getThreadRecords(input.threadId, ["messages"])
      .pipe(Effect.mapError(() => inboxError("thread_unavailable")));
    const wanted = foldName(input.groupName);
    const ownerNamedIt = messages.some(
      (message) =>
        message.role === "user" &&
        message.creationSource !== "server" &&
        message.creationSource !== "provider" &&
        foldName(message.text).includes(wanted),
    );
    if (!ownerNamedIt) {
      return yield* refuse(
        `The owner's messages in this thread do not name the WhatsApp group "${singleLine(input.groupName, 80)}". Link only a group the owner named, with its exact name.`,
      );
    }
    if (
      thread.whatsappLink?.active === false &&
      sameName(thread.whatsappLink.groupName, input.groupName)
    ) {
      return yield* refuse(
        "The owner disconnected this thread from that WhatsApp group. Only the owner can link it again.",
      );
    }
    const current = thread.whatsappLink?.active ? thread.whatsappLink : null;
    if (current !== null && sameName(current.groupName, input.groupName)) {
      links.set(input.threadId, current);
      yield* syncListeners;
      return {
        link: current,
        created: false,
        instructions: linkInstructions(current, "agent"),
      };
    }
    if (current !== null) {
      return yield* refuse(
        `This thread is already linked to the WhatsApp group "${singleLine(current.groupName, 80)}". Only the owner can unlink it.`,
      );
    }
    const accounts = yield* connectedAccounts();
    const groups = (yield* Effect.forEach(
      accounts,
      (account) =>
        call(account, HttpClientRequest.get("/api/chats"), InboxChats).pipe(
          Effect.map((chats) =>
            chats.flatMap((chat) =>
              chat.isGroup === true && typeof chat.name === "string" && chat.name.trim() !== ""
                ? [{ account, jid: chat.jid, name: chat.name }]
                : [],
            ),
          ),
        ),
      { concurrency: "unbounded" },
    )).flat();
    const found = groups.filter((group) => sameName(group.name, input.groupName));
    if (found.length > 1) {
      return yield* refuse(
        `Several WhatsApp groups are named "${singleLine(input.groupName, 80)}" (accounts: ${quotedList(found.map((group) => group.account.name))}). Ask the owner to rename one or link it from the thread header.`,
      );
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    const existing = found[0];
    if (existing !== undefined) {
      const holders = [...links].filter(
        ([otherId, other]) =>
          otherId !== input.threadId &&
          other.accountId === existing.account.id &&
          other.groupJid === existing.jid,
      );
      for (const [otherId] of holders) {
        const other = yield* orchestrator.getThreadRecords(otherId, ["runs"]).pipe(Effect.option);
        if (Option.isSome(other) && other.value.runs.some(ThreadManagementService.isActiveRun)) {
          return yield* refuse(
            `The thread "${singleLine(other.value.thread.title, 80)}" is still working with this WhatsApp group. Wait for it to finish, or ask the owner.`,
          );
        }
      }
      const linked: ThreadWhatsAppLink = {
        accountId: existing.account.id,
        accountName: existing.account.name,
        groupJid: existing.jid,
        groupName: existing.name,
        participants: [],
        linkedAt: now,
        active: true,
      };
      yield* openLink(input.threadId, linked, false);
      return { link: linked, created: false, instructions: linkInstructions(linked, "agent") };
    }
    if (input.contactNames.length === 0) {
      const similar =
        wanted.length < 3
          ? []
          : groups.filter((group) => {
              const name = foldName(group.name);
              return name.includes(wanted) || wanted.includes(name);
            });
      const missing = `No WhatsApp group is named "${singleLine(input.groupName, 80)}".`;
      return yield* refuse(
        similar.length > 0
          ? `${missing} Groups with a similar name: ${quotedList(
              similar.map((group) => group.name),
              5,
            )}. If the owner's words name one of them, link it by that exact name; otherwise ask the owner which group they meant. Do not create a new group while a similar one exists.`
          : `${missing} If the owner said who to ask, call again with \`contacts\` set to those people's names to create this group with them. Otherwise ask the owner for the exact group name.`,
      );
    }
    const [account] = accounts;
    if (accounts.length > 1 || account === undefined) {
      return yield* refuse(
        `Several WhatsApp accounts are connected (${quotedList(accounts.map((account) => account.name))}), so T3 cannot tell which one should create the group. Ask the owner to link it from the thread header.`,
      );
    }
    const participants = yield* resolveContacts(account, input.contactNames);
    const group = yield* createGroup(account, input.groupName, participants);
    const linked: ThreadWhatsAppLink = {
      accountId: account.id,
      accountName: account.name,
      groupJid: group.jid,
      groupName: input.groupName,
      participants,
      linkedAt: now,
      active: true,
    };
    yield* openLink(input.threadId, linked, true);
    return { link: linked, created: true, instructions: linkInstructions(linked, "agent") };
  });

  const agentLink = Effect.fn("WhatsAppInbox.agentLink")(function* (input: {
    readonly threadId: ThreadId;
    readonly groupName: string;
    readonly contactNames: ReadonlyArray<string>;
  }) {
    return yield* exclusive(input.threadId, createAgentLink(input));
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
    const thread = yield* readThread(input.threadId);
    if (thread.deletedAt !== null || thread.archivedAt !== null) {
      return yield* inboxError("thread_unavailable", "It is archived or deleted.");
    }
    const linked = thread.whatsappLink;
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

  const start = Effect.fn("WhatsAppInbox.start")(
    function* () {
      const threadIds = yield* orchestrator.listWhatsAppLinkThreadIds();
      yield* Effect.forEach(
        threadIds,
        (threadId) =>
          readThread(threadId).pipe(
            Effect.map((thread) => {
              if (thread.deletedAt === null && thread.whatsappLink?.active) {
                links.set(threadId, thread.whatsappLink);
              }
            }),
            Effect.ignore,
          ),
        { discard: true },
      );
      yield* syncListeners;
    },
    Effect.catchCause((cause) => Effect.logWarning("WhatsApp links did not resume", { cause })),
  );

  return WhatsAppInbox.of({ listAccounts, listContacts, link, agentLink, unlink, send, start });
});

export const layer = Layer.effect(WhatsAppInbox, make);
