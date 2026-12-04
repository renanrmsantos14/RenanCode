import type { ActionsRefreshEvent } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

/**
 * Where a change to a CI run is announced: the webhook route and run mutations publish,
 * `actions.subscribeRefreshes` streams. A separate service so neither depends on the other.
 */
export class ActionsRefreshes extends Context.Service<
  ActionsRefreshes,
  {
    readonly publish: (event: ActionsRefreshEvent) => Effect.Effect<void>;
    readonly stream: Stream.Stream<ActionsRefreshEvent>;
    /** Changes whenever a refresh is published for the repository, so a read can tell it is stale. */
    readonly version: (ref: { readonly host: string; readonly repository: string }) => number;
  }
>()("t3/actions/ActionsRefreshes") {}

export const layer = Layer.effect(
  ActionsRefreshes,
  Effect.gen(function* () {
    const events = yield* PubSub.sliding<ActionsRefreshEvent>(256);
    const versions = new Map<string, number>();
    const keyOf = (ref: { readonly host: string; readonly repository: string }) =>
      `${ref.host.toLowerCase()}\0${ref.repository.toLowerCase()}`;
    return {
      publish: (event) =>
        Effect.sync(() => versions.set(keyOf(event), (versions.get(keyOf(event)) ?? 0) + 1)).pipe(
          Effect.andThen(PubSub.publish(events, event)),
          Effect.asVoid,
        ),
      stream: Stream.fromPubSub(events),
      version: (ref) => versions.get(keyOf(ref)) ?? 0,
    } satisfies ActionsRefreshes["Service"];
  }),
);
