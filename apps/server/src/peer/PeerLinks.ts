import {
  AuthMcpClientAccess,
  AuthMcpRegistrationError,
  AuthMcpTokenError,
  MCP_PEER_LINK_RENEWAL_GRANT,
  MCP_PEER_LINK_SOFTWARE_ID,
  PEER_LINK_MAX_LIFETIME_DAYS,
} from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ExecutionEnvironmentCapabilities,
  type ExecutionEnvironmentDescriptor,
  WakeOnLanTarget,
} from "@t3tools/contracts/environment";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import {
  type PeerLink,
  type PeerLinkCreateInput,
  type PeerLinkName,
  type PeerLinkSummary,
  type PeerLinkWakeResult,
  PeerLinkError,
} from "@t3tools/contracts/peerLink";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as NodeNet from "node:net";
import { isLocalLoopbackHost, isTailnetHost } from "@t3tools/shared/hostClassification";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerNameLookup from "./PeerNameLookup.ts";
import { sendWakePackets } from "./WakeOnLan.ts";

const PeerHttpApi = HttpApi.make(EnvironmentHttpApi.identifier)
  .add(EnvironmentHttpApi.groups.metadata)
  .add(EnvironmentHttpApi.groups.mcpOAuth)
  .annotateMerge(EnvironmentHttpApi.annotations);

/** The redirect registered for a link. Nothing ever listens there: the code comes back in the response. */
const LINK_REDIRECT_URI = "http://127.0.0.1/t3code-peer-link";
/**
 * How long a peer's descriptor or MCP handshake may take before a route counts
 * as unreachable. A tailnet or relayed route to a machine that is waking up takes longer.
 */
export const probeTimeout = (origin: string) =>
  isLocalLoopbackHost(new URL(origin).hostname) ? Duration.seconds(3) : Duration.seconds(10);
/** How long a listing waits on a link's addresses; a real call still gives a waking peer `probeTimeout`. */
const LIST_PROBE_TIMEOUT = Duration.seconds(3);
/**
 * One failing peer holds up the whole listing, so this is shorter than a real call's retry delay.
 * It must still outlast a network drop of up to 0.4 s, or a live peer lists as unreachable.
 */
const LIST_PROBE_RETRY_DELAY = Duration.millis(500);

/** Node's TLS verification code in a failed request's cause chain, if any. */
const certificateErrorCode = (error: unknown) => {
  let current = error;
  for (let depth = 0; depth < 6 && Predicate.isObject(current); depth++) {
    if (
      Predicate.hasProperty(current, "code") &&
      typeof current.code === "string" &&
      /CERT|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)|INVALID_(CA|PURPOSE)|PATH_LENGTH_EXCEEDED|HOSTNAME_MISMATCH/.test(
        current.code,
      )
    )
      return current.code;
    current = Predicate.hasProperty(current, "cause") ? current.cause : undefined;
  }
  return undefined;
};

/** A usable link: where to reach the peer and the token to send there. */
export interface ResolvedPeerLink {
  readonly link: PeerLink;
  /** The first address that answered as this peer. */
  readonly url: string;
  readonly token: string;
  /** What the peer said it can do when it answered. */
  readonly capabilities: ExecutionEnvironmentCapabilities;
}

/** What a link's session is called in the peer's Connections, before this environment's label. */
export const LINK_CLIENT_NAME_PREFIX = "RenanCode · ";

/**
 * Links from this environment to others. Linking signs this environment in to
 * the peer's `/mcp` as an outside agent with a pairing code from the peer, the
 * same MCP OAuth flow an outside agent uses, without a browser. The peer's
 * session token is kept in the server secret store; the table keeps the rest.
 */
export class PeerLinks extends Context.Service<
  PeerLinks,
  {
    /** Why links are off here, when a managed policy switches them off; links stay unlinkable. */
    readonly disabled?: string | undefined;
    readonly link: (input: PeerLinkCreateInput) => Effect.Effect<PeerLink, PeerLinkError>;
    /**
     * Links like `link`, except that a machine whose link has not expired is
     * left as it is, with its pairing code unused.
     */
    readonly linkUnlessLinked: (
      input: PeerLinkCreateInput,
    ) => Effect.Effect<{ readonly link: PeerLink; readonly alreadyLinked: boolean }, PeerLinkError>;
    readonly list: Effect.Effect<ReadonlyArray<PeerLinkSummary>, PeerLinkError>;
    /** One link as `list` shows it, asking only that peer. */
    readonly summary: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Option.Option<PeerLinkSummary>, PeerLinkError>;
    /** The unexpired links' names, from what is stored, without asking any peer. */
    readonly names: Effect.Effect<ReadonlyArray<PeerLinkName>, PeerLinkError>;
    /** The stored link, without asking the peer whether it answers. */
    readonly get: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Option.Option<PeerLink>, PeerLinkError>;
    /** Forgets the link here, then asks the peer to end the link's session. */
    readonly unlink: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<{ readonly removed: boolean; readonly endedThere: boolean }, PeerLinkError>;
    /** An address that answers as the linked peer, with its token, ready to call. */
    readonly resolve: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<ResolvedPeerLink, PeerLinkError>;
    /** Records the outcome of a call, so listing shows whether the peer answered last time. */
    readonly recordOutcome: (
      environmentId: EnvironmentId,
      outcome: { readonly error: string | null },
    ) => Effect.Effect<void>;
    /** Sends Wake-on-LAN packets to the peer, at the cards it shared when it last answered. */
    readonly wake: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<PeerLinkWakeResult, PeerLinkError>;
    /** Records a later end the peer gives the link's session: using a link renews it there. */
    readonly recordExpiry: (
      environmentId: EnvironmentId,
      expiresAt: DateTime.Utc,
    ) => Effect.Effect<void>;
  }
>()("t3/peer/PeerLinks") {}

interface PeerLinkRow {
  readonly environment_id: string;
  readonly secret_name: string;
  readonly label: string;
  readonly urls_json: string;
  readonly access: string;
  readonly linked_at: string;
  readonly expires_at: string;
  readonly last_reached_at: string | null;
  readonly last_error: string | null;
  readonly fenced: number;
  readonly wake_json: string | null;
}

const decodeUrls = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodeUrls = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeAccess = Schema.decodeUnknownEffect(AuthMcpClientAccess);
const decodeWakeTarget = Schema.decodeUnknownEffect(Schema.fromJsonString(WakeOnLanTarget));
const encodeWakeTarget = Schema.encodeSync(Schema.fromJsonString(WakeOnLanTarget));
const wakeJsonOf = (peer: ExecutionEnvironmentDescriptor) =>
  peer.wakeOnLan === undefined ? null : encodeWakeTarget(peer.wakeOnLan);

/** Fails with a fixed storage error that keeps its cause; the log gets the details. */
const failStorage = (cause: unknown) =>
  Effect.logWarning("Peer link storage failed", cause).pipe(
    Effect.andThen(
      Effect.fail(
        new PeerLinkError({
          reason: "storage",
          message:
            "Linked environments could not be read or saved here. The server log has details.",
          cause,
        }),
      ),
    ),
  );

/** Whether credentials sent to `url` cross the network unencrypted. */
const sendsInClear = (url: string | URL) => {
  const { protocol, hostname } = url instanceof URL ? url : new URL(url);
  return protocol === "http:" && !isLocalLoopbackHost(hostname) && !isTailnetHost(hostname);
};

/**
 * An RFC 1918 address, as a home or office LAN hands out. Not the shared
 * 100.64.0.0/10 space carrier-grade NAT uses, nor link-local or test ranges:
 * plain http to those can cross networks the user doesn't control.
 */
const isLanAddress = (host: string) =>
  NodeNet.isIPv4(host) && /^(?:10|172\.(?:1[6-9]|2\d|3[01])|192\.168)\./.test(host);

/**
 * The base URL a peer is reached at, normalised to its origin. The pairing
 * code and then the link's token travel to it, so plain http off this machine
 * and the tailnet is accepted only to a LAN address. A name is refused: DNS
 * could resolve it to a public address.
 */
const peerOrigin = (url: string) => {
  const parsed = URL.parse(url);
  if (parsed === null || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    return Effect.fail(
      new PeerLinkError({
        reason: "unreachable",
        // Never the address as given: it may hold a username, password or query.
        message: "That address is not an http or https address.",
      }),
    );
  }
  if (sendsInClear(parsed) && !isLanAddress(parsed.hostname)) {
    return Effect.fail(
      new PeerLinkError({
        reason: "unreachable",
        message: `${parsed.origin} is plain http to an address outside the private LAN ranges (10.x, 172.16-31.x, 192.168.x), so the link's credentials could travel unencrypted across networks you don't control. Use its https address, its Tailscale name (.ts.net), or its address on your LAN.`,
      }),
    );
  }
  return Effect.succeed(parsed.origin);
};

/**
 * The origins a link may use. Plain http counts only when nothing encrypted is
 * offered, so an unreachable encrypted address never sends a pairing code or
 * token in clear.
 */
const preferEncrypted = (origins: ReadonlyArray<string>) => {
  const encrypted = origins.filter((origin) => !sendsInClear(origin));
  return encrypted.length > 0 ? encrypted : origins;
};

/** The system error under a failed connection, such as ECONNREFUSED or ENOTFOUND. */
const connectionCode = (cause: unknown) =>
  [cause, Predicate.hasProperty(cause, "cause") ? cause.cause : undefined]
    .map((error) => (Predicate.hasProperty(error, "code") ? error.code : undefined))
    .find(Predicate.isString);

/** What a silent linked peer reads as, wherever it is told. */
export const didNotAnswer = (peer: {
  readonly label: string;
  readonly urls: ReadonlyArray<string>;
}) => `${peer.label} did not answer at ${peer.urls.join(", ")}.`;

/**
 * No address of a linked peer answered as that peer. It names the peer and the addresses tried,
 * so a caller that says more about the failure builds its own sentence from them. Clients
 * receive it as the `PeerLinkError` it is.
 */
export class LinkedPeerSilent extends PeerLinkError.extend<LinkedPeerSilent>("LinkedPeerSilent")({
  label: Schema.String,
  urls: Schema.Array(Schema.String),
}) {
  static at(peer: { readonly label: string; readonly urls: ReadonlyArray<string> }) {
    return new LinkedPeerSilent({
      reason: "unreachable",
      message: didNotAnswer(peer),
      label: peer.label,
      urls: peer.urls,
    });
  }
}
export const isLinkedPeerSilent = Schema.is(LinkedPeerSilent);

/** Why `origin` did not answer as RenanCode, short enough for a toast. Never echoes a body. */
const probeFailure = (
  origin: string,
  error: HttpClientError.HttpClientError | Schema.SchemaError | Cause.TimeoutError,
  timeout: Duration.Duration,
) => {
  const unreachable = (message: string) => new PeerLinkError({ reason: "unreachable", message });
  const certificate = certificateErrorCode(error);
  if (certificate !== undefined) {
    return unreachable(`${origin} presented a certificate this machine rejected (${certificate}).`);
  }
  if (Cause.isTimeoutError(error)) {
    return unreachable(`${origin} did not answer within ${Duration.toSeconds(timeout)} seconds.`);
  }
  if (HttpClientError.isHttpClientError(error) && error.reason._tag === "TransportError") {
    const code = connectionCode(error.reason.cause);
    return unreachable(
      code === undefined ? `${origin} did not answer.` : `${origin} did not answer (${code}).`,
    );
  }
  return new PeerLinkError({
    reason: "not_a_t3_environment",
    message: `${origin} answered, but not as a RenanCode environment this version understands.`,
  });
};

/** Whether a host is this machine's own loopback. Tests serve their peers there, so they narrow it. */
export const LoopbackHost = Context.Reference<(host: string) => boolean>(
  "t3/peer/PeerLinks/LoopbackHost",
  { defaultValue: () => isLocalLoopbackHost },
);

const DAY_MS = Duration.toMillis(Duration.days(1));
/** A peer's token lives this long, which a renewal's lead time is measured against. */
const TOKEN_VALIDITY_MS = 30 * DAY_MS;
/** A link renews when less than this, or a third of the token's validity, remains. */
const RENEWAL_LEAD_MS = 7 * DAY_MS;
/** A final token ends within this of the lifetime cap; clock skew and latency fit in it. */
const LIFETIME_CAP_TOLERANCE_MS = Duration.toMillis(Duration.minutes(1));

const isTokenError = Schema.is(AuthMcpTokenError);

/**
 * Whether a link's token is within its renewal window and the link can still
 * live longer. The first token's validity is `expiresAt - linkedAt`; every
 * renewal after it is a full token.
 */
const renewalDue = (link: Pick<PeerLink, "linkedAt" | "expiresAt">, now: DateTime.DateTime) => {
  const linkedAt = link.linkedAt.epochMilliseconds;
  const expiresAt = link.expiresAt.epochMilliseconds;
  const validity = Math.min(expiresAt - linkedAt, TOKEN_VALIDITY_MS);
  const lead = Math.min(RENEWAL_LEAD_MS, validity / 3);
  return (
    expiresAt > now.epochMilliseconds &&
    expiresAt - now.epochMilliseconds < lead &&
    expiresAt + LIFETIME_CAP_TOLERANCE_MS < linkedAt + PEER_LINK_MAX_LIFETIME_DAYS * DAY_MS
  );
};

/** Whether a peer holds a linked agent to its limits and keeps its work within its link. */
const linkLimitsHold = (peer: { readonly capabilities: ExecutionEnvironmentCapabilities }) =>
  peer.capabilities.mcpModeLimitHeader === true && peer.capabilities.linkFence === true;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const httpClient = yield* HttpClient.HttpClient;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const isOwnLoopback = yield* LoopbackHost;
  const disabled = managedCapabilityDenial(serverSettings.managedPolicy, "linkedEnvironments");

  /** A fresh name for one link's token; the row records it. */
  const newSecretName = random.randomBytes(16).pipe(
    Effect.map((bytes) => `peer-link-${Hex.encode(bytes)}`),
    Effect.orDie,
  );

  // Only the origin `peerOrigin` checked may receive a pairing code or token:
  // a redirect could forward them anywhere, including plain http.
  // Their connections look names up through the peer gate, so names the resolver does not
  // answer cannot hold up other outbound requests.
  const clock = yield* Clock.clockWith(Effect.succeed);
  const peerNameResolver =
    (yield* PeerNameLookup.Resolver) ??
    (yield* Effect.acquireRelease(
      Effect.all({
        executable: HostProcess.ExecutablePath,
        isExecutable: HostProcess.IsExecutable,
        environment: HostProcess.Environment,
        platform: HostProcess.Platform,
      }).pipe(Effect.map(PeerNameLookup.makeWorkerResolver)),
      (resolver) => Effect.sync(resolver.close),
    ));
  const peerNames = PeerNameLookup.make(peerNameResolver, () => clock.currentTimeMillisUnsafe());
  const peerFetch = yield* Effect.acquireRelease(
    Effect.sync(() => PeerNameLookup.makeFetch(peerNames.lookup)),
    (made) => Effect.promise(() => made.close()),
  );
  const peerHttpClient = HttpClient.transform(httpClient, (response) =>
    response.pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provideService(FetchHttpClient.Fetch, peerFetch.fetch),
    ),
  );

  const clientFor = (origin: string) =>
    HttpApiClient.make(PeerHttpApi, { baseUrl: origin }).pipe(
      Effect.provideService(HttpClient.HttpClient, peerHttpClient),
    );

  /** The environment answering at `origin`, or why nothing there answers as RenanCode. */
  const probe = (origin: string, retryDelay = Duration.seconds(1)) => {
    const timeout = probeTimeout(origin);
    return clientFor(origin).pipe(
      Effect.flatMap((client) => client.metadata.descriptor()),
      // A brief network drop must not list a live peer as down; the timeout still bounds both tries.
      Effect.retry({
        times: 1,
        schedule: Schedule.spaced(retryDelay),
        while: (error) => certificateErrorCode(error) === undefined,
      }),
      Effect.timeout(timeout),
      // No cause: a decode error can carry the response body to the client.
      Effect.mapError((error) => probeFailure(origin, error, timeout)),
    );
  };

  /** Whether `url` answers as `environmentId`, counting any failure as no. */
  const answersAs = Effect.fn("PeerLinks.answersAs")(function* (
    url: string,
    environmentId: EnvironmentId,
    retryDelay?: Duration.Duration,
  ) {
    const found = yield* probe(url, retryDelay).pipe(Effect.option);
    return Option.filter(found, (peer) => peer.environmentId === environmentId);
  });

  // What each row holds for waking its peer, so a peer that answers unchanged costs no write.
  const storedWake = new Map<string, string | null>();

  const toLink = Effect.fn("PeerLinks.toLink")(function* (row: PeerLinkRow) {
    storedWake.set(row.environment_id, row.wake_json);
    return {
      environmentId: EnvironmentId.make(row.environment_id),
      label: row.label,
      urls: yield* decodeUrls(row.urls_json),
      access: yield* decodeAccess(row.access),
      linkedAt: DateTime.makeUnsafe(row.linked_at),
      // Its token predates link fencing, so the peer would not fence its work:
      // like an expired link, only a new pairing code brings it back.
      expiresAt: DateTime.makeUnsafe(row.fenced === 1 ? row.expires_at : row.linked_at),
      lastReachedAt: row.last_reached_at === null ? null : DateTime.makeUnsafe(row.last_reached_at),
      lastError: row.last_error,
      canWake: row.wake_json !== null,
    } satisfies PeerLink;
  }, Effect.catch(failStorage));

  const readRows = sql<PeerLinkRow>`
    SELECT * FROM peer_environment_links ORDER BY label, environment_id
  `.pipe(NodeSqliteClient.readOnly, Effect.catch(failStorage));

  const readRow = (environmentId: EnvironmentId) =>
    sql<PeerLinkRow>`
      SELECT * FROM peer_environment_links WHERE environment_id = ${environmentId}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.catch(failStorage),
      Effect.map((rows) => Option.fromNullishOr(rows[0])),
    );

  /** Signs in to the peer's `/mcp` with a pairing code: register, decide, exchange. */
  const signIn = Effect.fn("PeerLinks.signIn")(
    function* (origin: string, input: PeerLinkCreateInput, clientName: string) {
      const client = yield* clientFor(origin);
      // Only the peer's own refusals are rejections. A dropped connection or
      // an answer this version cannot read is classified below.
      const registered = yield* client.mcpOAuth
        .register({
          payload: {
            client_name: clientName,
            redirect_uris: [LINK_REDIRECT_URI],
            software_id: MCP_PEER_LINK_SOFTWARE_ID,
          },
        })
        .pipe(
          // A plain Schema.Error has no tag to catch by.
          Effect.catchIf(Schema.is(AuthMcpRegistrationError), (error) =>
            Effect.fail(
              new PeerLinkError({
                reason: "pairing_rejected",
                message: `The peer refused to register this environment: ${error.message}`,
              }),
            ),
          ),
        );
      const verifier = Base64Url.encode(yield* random.randomBytes(32));
      const challenge = Base64Url.encode(
        yield* digest.digest(Digest.sha256, new TextEncoder().encode(verifier)).pipe(Effect.orDie),
      );
      const state = Base64Url.encode(yield* random.randomBytes(16));
      const resource = `${origin}/mcp`;
      const decided = yield* client.mcpOAuth
        .decision({
          headers: {},
          payload: {
            authorization: {
              response_type: "code",
              client_id: registered.client_id,
              redirect_uri: LINK_REDIRECT_URI,
              code_challenge: challenge,
              code_challenge_method: "S256",
              state: Redacted.make(state),
              resource,
            },
            decision: { _tag: "pairing-code", access: input.access, code: input.pairingCode },
          },
        })
        .pipe(
          Effect.catchTags({
            AuthMcpApprovalError: (error) =>
              Effect.fail(
                new PeerLinkError({ reason: "pairing_rejected", message: error.message }),
              ),
          }),
        );
      const redirect = URL.parse(decided.redirectTo);
      if (redirect === null) {
        return yield* new PeerLinkError({
          reason: "incompatible",
          message: `${origin} answered the sign-in with an address this version cannot read. Update both environments.`,
        });
      }
      const code = redirect.searchParams.get("code");
      if (code === null || redirect.searchParams.get("state") !== state) {
        return yield* new PeerLinkError({
          reason: "pairing_rejected",
          message:
            redirect.searchParams.get("error_description") ??
            "The peer did not approve the link. Check the pairing code and try again.",
        });
      }
      return yield* client.mcpOAuth
        .token({
          payload: {
            grant_type: "authorization_code",
            code: Redacted.make(code),
            redirect_uri: LINK_REDIRECT_URI,
            client_id: registered.client_id,
            code_verifier: Redacted.make(verifier),
            resource,
          },
        })
        .pipe(
          Effect.catchIf(Schema.is(AuthMcpTokenError), (error) =>
            Effect.fail(
              new PeerLinkError({
                reason: "pairing_rejected",
                message: `The peer refused the sign-in: ${error.message}`,
              }),
            ),
          ),
        );
    },
    (effect, origin) =>
      effect.pipe(
        // Endpoint errors are mapped above; what is left is the transport or an
        // answer this version cannot decode.
        Effect.catchTags({
          SchemaError: (cause) =>
            Effect.fail(
              new PeerLinkError({
                reason: "incompatible",
                message: `${origin} answered in a shape this version does not understand. Update both environments.`,
                cause,
              }),
            ),
          HttpClientError: (cause) =>
            Effect.fail(
              new PeerLinkError({
                reason: "unreachable",
                message: `${origin} stopped answering while linking.`,
                cause,
              }),
            ),
        }),
      ),
  );

  /**
   * The addresses that answer as `environmentId`, in the order given, with
   * what the first one answered. Addresses this environment would not send
   * credentials to are skipped; when none answers as it, the failure says why
   * for each.
   */
  const answeringAs = Effect.fn("PeerLinks.answeringAs")(function* (
    urls: ReadonlyArray<string>,
    environmentId: EnvironmentId,
    name: string,
  ) {
    const [valid, invalid] = Arr.separate(
      yield* Effect.forEach(urls, (url) =>
        Effect.gen(function* () {
          const origin = yield* peerOrigin(url);
          // Loopback is this machine, where anything may answer as the one picked.
          if (isOwnLoopback(new URL(origin).hostname)) {
            return yield* new PeerLinkError({
              reason: "unreachable",
              message: `${origin} is this machine, not ${name}.`,
            });
          }
          return origin;
        }).pipe(Effect.result),
      ),
    );
    // Each address is kept once, even when two spellings share an origin.
    const offered = [...new Set(valid)];
    const candidates = preferEncrypted(offered);
    const skipped = offered.filter((origin) => !candidates.includes(origin));
    const checked = yield* Effect.forEach(
      candidates,
      (origin) =>
        Effect.gen(function* () {
          const descriptor = yield* probe(origin);
          if (descriptor.environmentId !== environmentId) {
            return yield* new PeerLinkError({
              reason: "unreachable",
              message: `${origin} answered as another environment, ${descriptor.label}.`,
              answeredAs: descriptor.label,
            });
          }
          return { origin, descriptor };
        }).pipe(Effect.result),
      { concurrency: "unbounded" },
    );
    const [matching, unanswered] = Arr.separate(checked);
    const first = matching[0];
    if (first === undefined) {
      const failures = [...invalid, ...unanswered];
      if (skipped.length > 0) {
        failures.push(
          new PeerLinkError({
            reason: "unreachable",
            message: `Refused to fall back to plain http (${skipped.join(", ")}) while an encrypted address is configured. Enter the LAN address explicitly if you intend to link over plain http.`,
          }),
        );
      }
      const answeredAs = failures.find((failure) => failure.answeredAs !== undefined)?.answeredAs;
      return yield* new PeerLinkError({
        reason: "unreachable",
        message: `This environment could not reach ${name}: ${failures.map((failure) => failure.message).join(" ")}`,
        ...(answeredAs === undefined ? {} : { answeredAs }),
      });
    }
    return {
      primary: first.origin,
      peer: first.descriptor,
      origins: matching.map((found) => found.origin),
    };
  });

  /** The peer at `url`, with every address checked for credentials first. */
  const answeringAt = Effect.fn("PeerLinks.answeringAt")(function* (urls: ReadonlyArray<string>) {
    const offered = [...new Set(yield* Effect.forEach(urls, peerOrigin))];
    const typed = offered[0]!;
    // Loopback names this machine, so it is no encrypted route to one at a LAN address.
    const origins = preferEncrypted(
      sendsInClear(typed)
        ? offered.filter((origin) => !isOwnLoopback(new URL(origin).hostname))
        : offered,
    );
    // An encrypted address wins over a plain-http one typed first, which may well be offline.
    const candidates = origins.includes(typed) ? [typed] : origins;
    return yield* Effect.firstSuccessOf(
      candidates.map((primary) =>
        probe(primary).pipe(Effect.map((peer) => ({ primary, peer, origins }))),
      ),
    );
  });

  const linkWith = Effect.fn("PeerLinks.link")(function* (
    input: PeerLinkCreateInput,
    keepLinked: boolean,
  ) {
    if (disabled !== undefined) {
      return yield* new PeerLinkError({ reason: "disabled", message: disabled });
    }
    const urls = [input.url, ...(input.alternateUrls ?? [])];
    // The user picked a machine: link through the addresses that answer as
    // it, so one that now answers as another never receives the pairing code.
    const { primary, peer, origins } =
      input.expectedEnvironmentId === undefined
        ? yield* answeringAt(urls)
        : yield* answeringAs(
            urls,
            input.expectedEnvironmentId,
            input.expectedLabel ?? input.expectedEnvironmentId,
          );
    const row = yield* readRow(peer.environmentId);
    const stored = Option.isSome(row) ? yield* toLink(row.value) : undefined;
    const current =
      stored !== undefined && DateTime.isGreaterThan(stored.expiresAt, yield* DateTime.now)
        ? stored
        : undefined;
    if (keepLinked && current !== undefined) return { link: current, alreadyLinked: true };
    // Never downgrade a stored encrypted link (active or expired) to plain http,
    // even when picked by environmentId: the user must forget it first.
    if (
      stored !== undefined &&
      sendsInClear(primary) &&
      stored.urls.some((url) => !sendsInClear(url))
    ) {
      return yield* new PeerLinkError({
        reason: "pairing_rejected",
        message: `${stored.label} is already linked over an encrypted address (${stored.urls.join(", ")}), so it will not be replaced with plain http (${primary}). Forget that link first if you intend to switch to plain http.`,
      });
    }
    // Anything can answer as a linked machine, so an address alone renews its
    // link only where the link already reaches it, and never moves it.
    if (
      input.expectedEnvironmentId === undefined &&
      current !== undefined &&
      !current.urls.includes(primary)
    ) {
      return yield* new PeerLinkError({
        reason: "pairing_rejected",
        message: `${primary} answers as ${current.label}, which is already linked at another address. If ${current.label} moved, forget that link first.`,
      });
    }
    const self = yield* environment.getDescriptor;
    if (peer.environmentId === self.environmentId) {
      return yield* new PeerLinkError({
        reason: "self",
        message: "That address is this environment.",
      });
    }
    if (!linkLimitsHold(peer)) {
      return yield* new PeerLinkError({
        reason: "incompatible",
        message: `${peer.label} runs a RenanCode version that cannot keep a linked agent's limits. Update it, then link again.`,
      });
    }
    const issued = yield* signIn(primary, input, `${LINK_CLIENT_NAME_PREFIX}${self.label}`);
    const now = yield* DateTime.now;
    const linked: PeerLink = {
      environmentId: peer.environmentId,
      label: peer.label,
      urls: origins,
      access: input.access,
      linkedAt: now,
      expiresAt: DateTime.add(now, { seconds: issued.expires_in }),
      lastReachedAt: now,
      lastError: null,
      canWake: peer.wakeOnLan !== undefined,
    };
    const wakeJson = wakeJsonOf(peer);
    // The token goes under a name of its own before the row points at it,
    // so the row and its token are replaced together.
    const secretName = yield* newSecretName;
    yield* secrets
      .set(secretName, new TextEncoder().encode(issued.access_token))
      .pipe(Effect.catch(failStorage));
    // A token no row names could never be removed.
    const previous = yield* Effect.gen(function* () {
      const urlsJson = yield* encodeUrls(origins).pipe(Effect.catch(failStorage));
      const { previous, landed } = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const previous = yield* readRow(peer.environmentId);
            // Another link can land during the sign-in, and plain http must not replace it unchecked.
            const landed = sendsInClear(primary)
              ? Option.filter(
                  previous,
                  ({ secret_name }) => Option.isNone(row) || secret_name !== row.value.secret_name,
                )
              : Option.none();
            if (Option.isNone(landed)) {
              yield* sql`
                INSERT INTO peer_environment_links (
                  environment_id, secret_name, label, urls_json, access, linked_at, expires_at,
                  last_reached_at, last_error, fenced, wake_json
                ) VALUES (
                  ${linked.environmentId}, ${secretName}, ${linked.label}, ${urlsJson}, ${linked.access},
                  ${DateTime.formatIso(linked.linkedAt)}, ${DateTime.formatIso(linked.expiresAt)},
                  ${DateTime.formatIso(now)}, NULL, 1, ${wakeJson}
                )
                ON CONFLICT (environment_id) DO UPDATE SET
                  secret_name = excluded.secret_name,
                  fenced = excluded.fenced,
                  label = excluded.label,
                  urls_json = excluded.urls_json,
                  access = excluded.access,
                  linked_at = excluded.linked_at,
                  expires_at = excluded.expires_at,
                  last_reached_at = excluded.last_reached_at,
                  last_error = NULL,
                  wake_json = excluded.wake_json
              `;
            }
            return { previous, landed };
          }),
        )
        .pipe(Effect.catchTags({ SqlError: failStorage }));
      if (Option.isSome(landed)) {
        // It may be encrypted, and this link's other addresses never saw the token.
        yield* revokeAtPeer(peer.environmentId, landed.value.urls_json, issued.access_token);
        return yield* new PeerLinkError({
          reason: "pairing_rejected",
          message: `${peer.label} was linked again while this link was being made, so plain http (${primary}) did not replace it.`,
        });
      }
      storedWake.set(linked.environmentId, wakeJson);
      return previous;
    }).pipe(Effect.onError(() => secrets.remove(secretName).pipe(Effect.ignore)));
    // Linking again replaces the old token and ends its session there, through the address that
    // just signed in: the old ones may be offline or plain http, and new alternates are unproven.
    // A racing link may leave its own behind; it is unused either way.
    if (Option.isSome(previous) && previous.value.secret_name !== secretName) {
      const token = yield* secrets
        .get(previous.value.secret_name)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      yield* secrets.remove(previous.value.secret_name).pipe(Effect.ignore);
      if (Option.isSome(token)) {
        yield* revokeAtPeer(
          peer.environmentId,
          yield* encodeUrls([primary]).pipe(Effect.catch(failStorage)),
          new TextDecoder().decode(token.value),
        );
      }
    }
    return { link: linked, alreadyLinked: false };
  });

  const link: PeerLinks["Service"]["link"] = (input) =>
    linkWith(input, false).pipe(Effect.map((result) => result.link));
  const linkUnlessLinked: PeerLinks["Service"]["linkUnlessLinked"] = (input) =>
    linkWith(input, true);

  /** A peer's label follows its machine name, so the link takes the one its own address answers with. */
  const withLabel = (link: PeerLink, label: string) =>
    label === link.label
      ? Effect.succeed(link)
      : sql`
          UPDATE peer_environment_links SET label = ${label}
          WHERE environment_id = ${link.environmentId}
        `.pipe(Effect.ignoreCause({ log: true }), Effect.as({ ...link, label }));

  /** Keeps what the peer shares for waking it, or forgets it once the peer stops sharing it. */
  const rememberWake = (link: PeerLink, peer: ExecutionEnvironmentDescriptor) => {
    const wakeJson = wakeJsonOf(peer);
    const updated = { ...link, canWake: wakeJson !== null };
    if (storedWake.get(link.environmentId) === wakeJson) return Effect.succeed(updated);
    return sql`
      UPDATE peer_environment_links SET wake_json = ${wakeJson}
      WHERE environment_id = ${link.environmentId}
    `.pipe(
      Effect.tap(() => Effect.sync(() => storedWake.set(link.environmentId, wakeJson))),
      Effect.ignoreCause({ log: true }),
      Effect.as(updated),
    );
  };

  // One renewal at a time per link, so a slow peer holds up only its own.
  const renewalLocks = new Map<string, Semaphore.Semaphore>();
  const renewalLockOf = (environmentId: string) => {
    const existing = renewalLocks.get(environmentId);
    if (existing) return existing;
    const created = Semaphore.makeUnsafe(1);
    renewalLocks.set(environmentId, created);
    return created;
  };

  /** The peer's API, sending `token` as its bearer. */
  const clientWithBearer = (origin: string, token: string) =>
    HttpApiClient.make(PeerHttpApi, { baseUrl: origin }).pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        peerHttpClient.pipe(HttpClient.mapRequest(HttpClientRequest.bearerToken(token))),
      ),
    );

  /** Asks the peer for a renewed token, or to retire the one it replaced. */
  const requestRenewal = (origin: string, bearer: string, previousToken: string | undefined) =>
    clientWithBearer(origin, bearer).pipe(
      Effect.flatMap((client) =>
        client.mcpOAuth.token({
          payload: {
            grant_type: MCP_PEER_LINK_RENEWAL_GRANT,
            resource: `${origin}/mcp`,
            ...(previousToken === undefined
              ? {}
              : { previous_token: Redacted.make(previousToken) }),
          },
        }),
      ),
      Effect.timeout(probeTimeout(origin)),
    );

  /**
   * Swaps in a renewed token when the link's is near its end, where its peer
   * answered at `origin`. Never fails: a refusal is recorded and an offline
   * peer ignored, and either way the current token keeps working. The peer
   * revokes the old session only after the new token is saved here.
   */
  const renewIfDue = Effect.fn("PeerLinks.renewIfDue")(function* (
    link: PeerLink,
    origin: string,
    peer: Pick<ExecutionEnvironmentDescriptor, "capabilities">,
  ) {
    type Renewed = { readonly token: string; readonly expiresAt: DateTime.Utc };
    const none = Option.none<Renewed>();
    if (peer.capabilities.linkRenewal !== true || !renewalDue(link, yield* DateTime.now)) {
      return none;
    }
    return yield* renewalLockOf(link.environmentId).withPermits(1)(
      Effect.gen(function* () {
        // Another call may have renewed while this one waited.
        const row = yield* readRow(link.environmentId);
        if (Option.isNone(row)) return none;
        const latest = yield* toLink(row.value);
        if (!renewalDue(latest, yield* DateTime.now)) return none;
        const stored = yield* secrets.get(row.value.secret_name).pipe(Effect.catch(failStorage));
        if (Option.isNone(stored)) return none;
        const current = new TextDecoder().decode(stored.value);
        const requested = yield* requestRenewal(origin, current, undefined).pipe(Effect.result);
        if (Result.isFailure(requested)) {
          if (isTokenError(requested.failure)) {
            yield* sql`
              UPDATE peer_environment_links
              SET last_error = ${`${link.label} refused to renew the link: ${requested.failure.message}`}
              WHERE environment_id = ${link.environmentId}
            `.pipe(Effect.ignoreCause({ log: true }));
          }
          return none;
        }
        const issued = requested.success;
        const now = yield* DateTime.now;
        const expiresAt = DateTime.add(now, { seconds: issued.expires_in });
        const secretName = yield* newSecretName;
        // The row switches tokens only if it still names the one this renewed.
        const swapped = yield* Effect.gen(function* () {
          yield* secrets
            .set(secretName, new TextEncoder().encode(issued.access_token))
            .pipe(Effect.catch(failStorage));
          const updated = yield* sql<{ environment_id: string }>`
            UPDATE peer_environment_links
            SET secret_name = ${secretName}, expires_at = ${DateTime.formatIso(expiresAt)},
              last_reached_at = ${DateTime.formatIso(now)}, last_error = NULL
            WHERE environment_id = ${link.environmentId} AND secret_name = ${row.value.secret_name}
            RETURNING environment_id
          `.pipe(Effect.catch(failStorage));
          return updated.length > 0;
        }).pipe(
          Effect.onError(() => secrets.remove(secretName).pipe(Effect.ignore)),
          Effect.catch((error) =>
            Effect.logWarning("Could not save a renewed peer link token", error).pipe(
              Effect.as(false),
            ),
          ),
        );
        if (!swapped) {
          yield* secrets.remove(secretName).pipe(Effect.ignore);
          return none;
        }
        yield* secrets.remove(row.value.secret_name).pipe(Effect.ignore);
        yield* requestRenewal(origin, issued.access_token, current).pipe(
          Effect.ignoreCause({ log: true }),
        );
        return Option.some<Renewed>({ token: issued.access_token, expiresAt });
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not renew a peer link", error).pipe(Effect.as(none)),
        ),
      ),
    );
  });

  const statusOf = Effect.fn("PeerLinks.statusOf")(function* (
    link: PeerLink,
    now: DateTime.Utc,
  ): Effect.fn.Return<PeerLinkSummary> {
    const expired = DateTime.isLessThanOrEqualTo(link.expiresAt, now);
    if (disabled !== undefined) {
      return { ...link, status: expired ? "expired" : "unreachable", lastError: disabled };
    }
    if (expired) return { ...link, status: "expired" };
    // A race over no addresses never settles.
    if (link.urls.length === 0) return { ...link, status: "unreachable" };
    const answered = yield* Effect.raceAll(
      link.urls.map((url) =>
        answersAs(url, link.environmentId, LIST_PROBE_RETRY_DELAY).pipe(
          Effect.flatMap(Effect.fromOption),
          Effect.map((peer) => ({ url, peer })),
        ),
      ),
    ).pipe(Effect.timeoutOption(LIST_PROBE_TIMEOUT), Effect.orElseSucceed(Option.none));
    if (Option.isNone(answered)) return { ...link, status: "unreachable" };
    const { url, peer } = answered.value;
    const renewed = yield* renewIfDue(link, url, peer);
    const current = Option.isSome(renewed) ? { ...link, expiresAt: renewed.value.expiresAt } : link;
    return {
      ...(yield* rememberWake(yield* withLabel(current, peer.label), peer)),
      status: "reachable",
    };
  });

  const list: PeerLinks["Service"]["list"] = Effect.gen(function* () {
    const links = yield* Effect.forEach(yield* readRows, toLink);
    const now = yield* DateTime.now;
    return yield* Effect.forEach(links, (link) => statusOf(link, now), {
      concurrency: "unbounded",
    });
  });

  const names: PeerLinks["Service"]["names"] = Effect.gen(function* () {
    const links = yield* Effect.forEach(yield* readRows, toLink);
    const now = yield* DateTime.now;
    return links.flatMap((link) =>
      DateTime.isGreaterThan(link.expiresAt, now)
        ? [{ environmentId: link.environmentId, label: link.label }]
        : [],
    );
  });

  const get: PeerLinks["Service"]["get"] = (environmentId) =>
    readRow(environmentId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeedNone,
          onSome: (row) => Effect.asSome(toLink(row)),
        }),
      ),
    );

  const summary: PeerLinks["Service"]["summary"] = Effect.fn("PeerLinks.summary")(
    function* (environmentId) {
      const link = yield* get(environmentId);
      if (Option.isNone(link)) return Option.none();
      return Option.some(yield* statusOf(link.value, yield* DateTime.now));
    },
  );

  /** Best effort: a peer that is gone or too old to revoke lets its session expire instead. */
  const revokeAtPeer = Effect.fn("PeerLinks.revokeAtPeer")(
    function* (environmentId: EnvironmentId, urlsJson: string, token: string) {
      const urls = yield* decodeUrls(urlsJson);
      // A race over no addresses never settles.
      if (urls.length === 0) return false;
      yield* Effect.raceAll(
        urls.map((url) =>
          // An address can change hands after linking; only the linked peer may see the token.
          answersAs(url, environmentId).pipe(
            Effect.flatMap(Effect.fromOption),
            Effect.andThen(clientFor(url)),
            Effect.flatMap((client) =>
              client.mcpOAuth
                .revoke({ payload: { token: Redacted.make(token) } })
                .pipe(Effect.timeout(probeTimeout(url))),
            ),
          ),
        ),
      );
      return true;
    },
    Effect.catchCause((cause) =>
      Effect.logDebug("The unlinked peer did not revoke the link's session", { cause }).pipe(
        Effect.as(false),
      ),
    ),
  );

  const unlink: PeerLinks["Service"]["unlink"] = Effect.fn("PeerLinks.unlink")(
    function* (environmentId) {
      const deleted = yield* sql<{ secret_name: string; urls_json: string }>`
        DELETE FROM peer_environment_links WHERE environment_id = ${environmentId}
        RETURNING secret_name, urls_json
      `.pipe(Effect.catch(failStorage));
      let endedThere = false;
      for (const row of deleted) {
        // Unreadable only skips the revocation; the secret is still removed below.
        const token = yield* secrets
          .get(row.secret_name)
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not read the unlinked peer's token", { cause }).pipe(
                Effect.as(Option.none()),
              ),
            ),
          );
        yield* secrets.remove(row.secret_name).pipe(Effect.catch(failStorage));
        if (Option.isSome(token)) {
          endedThere = yield* revokeAtPeer(
            environmentId,
            row.urls_json,
            new TextDecoder().decode(token.value),
          );
        }
      }
      return { removed: deleted.length > 0, endedThere };
    },
  );

  const resolve: PeerLinks["Service"]["resolve"] = Effect.fn("PeerLinks.resolve")(
    function* (environmentId) {
      if (disabled !== undefined) {
        return yield* new PeerLinkError({ reason: "disabled", message: disabled });
      }
      const notLinked = new PeerLinkError({
        reason: "unknown_link",
        message: `This environment is not linked to ${environmentId}. t3_environment_links lists the linked ones.`,
      });
      let row = yield* readRow(environmentId);
      if (Option.isNone(row)) return yield* notLinked;
      let link = yield* toLink(row.value);
      let stored: Option.Option<Uint8Array> = Option.none();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (DateTime.isLessThanOrEqualTo(link.expiresAt, yield* DateTime.now)) {
          return yield* new PeerLinkError({
            reason: "expired",
            message: `The link to ${link.label} expired. Link it again with a new pairing code from ${link.label}.`,
          });
        }
        stored = yield* secrets.get(row.value.secret_name).pipe(Effect.catch(failStorage));
        if (Option.isSome(stored)) break;
        const latest = yield* readRow(environmentId);
        // An unlink between the two reads removes the row before its secret.
        if (Option.isNone(latest)) return yield* notLinked;
        // A concurrent link renewal rotates the secret_name and removes the previous secret.
        if (latest.value.secret_name !== row.value.secret_name) {
          row = latest;
          link = yield* toLink(row.value);
          continue;
        }
        return yield* new PeerLinkError({
          reason: "unknown_link",
          message: `The link to ${link.label} lost its credential. Link it again.`,
        });
      }
      if (Option.isNone(stored)) {
        return yield* new PeerLinkError({
          reason: "unknown_link",
          message: `The link to ${link.label} lost its credential. Link it again.`,
        });
      }
      // The token goes only to an address that still answers as this peer,
      // so one that now answers as another machine never receives it. The
      // addresses race, so a silent one never delays one that answers.
      const answered =
        link.urls.length === 0
          ? Option.none()
          : yield* Effect.raceAll(
              link.urls.map((url) =>
                answersAs(url, environmentId).pipe(
                  Effect.flatMap(Effect.fromOption),
                  Effect.map((peer) => ({ url, peer })),
                ),
              ),
            ).pipe(Effect.option);
      if (Option.isNone(answered)) {
        return yield* LinkedPeerSilent.at(link);
      }
      const { url, peer } = answered.value;
      // A link made before the peer had to fence linked work, or a peer moved
      // back to such a version, would carry work past those limits.
      if (!linkLimitsHold(peer)) {
        return yield* new PeerLinkError({
          reason: "incompatible",
          message: `${link.label} runs a RenanCode version that cannot keep a linked agent's limits. Update it, then link again.`,
        });
      }
      const renewed = yield* renewIfDue(link, url, peer);
      return {
        link: yield* rememberWake(
          yield* withLabel(
            Option.isSome(renewed) ? { ...link, expiresAt: renewed.value.expiresAt } : link,
            peer.label,
          ),
          peer,
        ),
        url,
        token: Option.isSome(renewed)
          ? renewed.value.token
          : new TextDecoder().decode(stored.value),
        capabilities: peer.capabilities,
      };
    },
  );

  const wake: PeerLinks["Service"]["wake"] = Effect.fn("PeerLinks.wake")(function* (environmentId) {
    if (disabled !== undefined) {
      return yield* new PeerLinkError({ reason: "disabled", message: disabled });
    }
    const row = yield* readRow(environmentId);
    if (Option.isNone(row)) {
      return yield* new PeerLinkError({
        reason: "unknown_link",
        message: `This environment is not linked to ${environmentId}.`,
      });
    }
    const { label, wake_json: wakeJson } = row.value;
    if (wakeJson === null) {
      return yield* new PeerLinkError({
        reason: "incompatible",
        message: `${label} does not allow waking it. Turn on Wake-on-LAN in ${label}'s settings while it is on.`,
      });
    }
    const target = yield* decodeWakeTarget(wakeJson).pipe(Effect.catch(failStorage));
    const sent = yield* sendWakePackets(target).pipe(
      Effect.mapError(
        (cause) =>
          new PeerLinkError({
            reason: "unreachable",
            message: `Could not send the wake packet to ${label} from this machine.`,
            cause,
          }),
      ),
    );
    if (sent === 0) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message: `Could not send the wake packet to ${label} from this machine.`,
      });
    }
    yield* Effect.logInfo("Sent Wake-on-LAN packets to a linked environment", {
      environmentId,
      sent,
    });
    return { sent };
  });

  const recordOutcome: PeerLinks["Service"]["recordOutcome"] = (environmentId, outcome) =>
    DateTime.now.pipe(
      Effect.flatMap((now) =>
        outcome.error === null
          ? sql`
              UPDATE peer_environment_links
              SET last_reached_at = ${DateTime.formatIso(now)}, last_error = NULL
              WHERE environment_id = ${environmentId}
            `
          : sql`
              UPDATE peer_environment_links SET last_error = ${outcome.error}
              WHERE environment_id = ${environmentId}
            `,
      ),
      Effect.asVoid,
      Effect.ignoreCause({ log: true }),
    );

  const recordExpiry: PeerLinks["Service"]["recordExpiry"] = (environmentId, expiresAt) =>
    sql`
      UPDATE peer_environment_links SET expires_at = ${DateTime.formatIso(expiresAt)}
      WHERE environment_id = ${environmentId} AND expires_at < ${DateTime.formatIso(expiresAt)}
    `.pipe(Effect.asVoid, Effect.ignoreCause({ log: true }));

  return PeerLinks.of({
    disabled,
    link,
    linkUnlessLinked,
    list,
    summary,
    names,
    get,
    unlink,
    resolve,
    wake,
    recordOutcome,
    recordExpiry,
  });
});

export const layer = Layer.effect(PeerLinks, make);
