import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";

import type * as ServerSecretStore from "../auth/ServerSecretStore.ts";

/** Fixed id in `/api/hooks/:hookId/:token`; the token is per machine. */
export const HOOK_ID = "gh-pr";

const TOKEN_SECRET = "github-pull-request-webhook-token";
const SIGNING_SECRET = "github-pull-request-webhook-secret";

type Secrets = ServerSecretStore.ServerSecretStore["Service"];

const randomHex = (secrets: Secrets, name: string) =>
  secrets.getOrCreateRandom(name, 32).pipe(Effect.map((bytes) => Hex.encode(bytes)));

/** The URL token of this machine's hook, created on first use. */
export const hookToken = (secrets: Secrets) => randomHex(secrets, TOKEN_SECRET);

/** The HMAC secret GitHub signs this machine's deliveries with. */
export const hookSigningSecret = (secrets: Secrets) => randomHex(secrets, SIGNING_SECRET);
