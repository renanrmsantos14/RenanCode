import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  CLOUD_ENDPOINT_RUNTIME_CONFIG,
  decodeRuntimeConfig,
  RELAY_URL_SECRET,
} from "../cloud/config.ts";

const ENDPOINT_KEY = /^[0-9a-f]{16}$/;

export function relayHookBaseUrl(input: {
  readonly relayUrl: string;
  readonly tunnelName: string | undefined;
}): string | null {
  const endpointKey = input.tunnelName?.split("-").at(-1);
  const relayUrl = input.relayUrl.replace(/\/+$/, "");
  if (relayUrl === "" || endpointKey === undefined || !ENDPOINT_KEY.test(endpointKey)) {
    return null;
  }
  return `${relayUrl}/v1/hooks/${endpointKey}`;
}

export interface RelayHookBase {
  readonly relayHookBaseUrl: string | null;
}

/**
 * This machine's public `${relay}/v1/hooks/<endpointKey>` base, read on each use because Connect
 * can come and go while the server runs. Null without a managed tunnel.
 */
export class RelayHookOrigin extends Context.Reference<Effect.Effect<RelayHookBase>>(
  "t3/relay/RelayHookOrigin",
  { defaultValue: () => Effect.succeed({ relayHookBaseUrl: null }) },
) {}

export const layer = Layer.effect(
  RelayHookOrigin,
  Effect.gen(function* () {
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    return Effect.gen(function* () {
      const [relayUrl, tunnelConfig] = yield* Effect.all([
        secrets.get(RELAY_URL_SECRET),
        secrets.get(CLOUD_ENDPOINT_RUNTIME_CONFIG),
      ]).pipe(Effect.orElseSucceed(() => [Option.none(), Option.none()] as const));
      if (Option.isNone(relayUrl) || Option.isNone(tunnelConfig)) {
        return { relayHookBaseUrl: null };
      }
      const config = decodeRuntimeConfig(new TextDecoder().decode(tunnelConfig.value));
      return {
        relayHookBaseUrl: relayHookBaseUrl({
          relayUrl: new TextDecoder().decode(relayUrl.value),
          tunnelName: Option.isSome(config) ? config.value.tunnelName : undefined,
        }),
      };
    });
  }),
);
