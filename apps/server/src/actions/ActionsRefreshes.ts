import type { ActionsRefreshEvent } from "@t3tools/contracts/actions";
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
  }
>()("t3/actions/ActionsRefreshes") {}

export const layer = Layer.effect(
  ActionsRefreshes,
  Effect.gen(function* () {
    const events = yield* PubSub.sliding<ActionsRefreshEvent>(256);
    return {
      publish: (event) => PubSub.publish(events, event).pipe(Effect.asVoid),
      stream: Stream.fromPubSub(events),
    } satisfies ActionsRefreshes["Service"];
  }),
);
