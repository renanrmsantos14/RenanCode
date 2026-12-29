import {
  AuthAccessReadScope,
  type AuthSessionState,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatWholeSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Stream from "effect/Stream";

import type {
  EnvironmentConnectionPresentation,
  EnvironmentPresentation,
} from "../connection/presentation.ts";
import { offersLinkedEnvironments } from "../linkRequest.ts";
import { thrownErrorMessage } from "../errors/index.ts";
import type { createPeerLinkEnvironmentAtoms } from "./peerLinks.ts";
import type { AtomCommand } from "./runtime.ts";

/** A machine resuming from sleep answers within seconds; one booting takes a minute or two. */
const RECONNECT_AFTER_WAKE_MS = [8_000, 20_000, 45_000, 75_000, 105_000] as const;
const WAKE_TIMEOUT_MS = 120_000;

type WakeAttempt =
  | { readonly phase: "sending" }
  /** The packet is out, which does not prove the machine woke: only its connection does. */
  | { readonly phase: "waking"; readonly startedAt: number }
  | { readonly phase: "unanswered" }
  | { readonly phase: "failed"; readonly error: unknown };

export type MachineWakeStatus = { readonly phase: "hidden" | "offered" } | WakeAttempt;

const HIDDEN: MachineWakeStatus = { phase: "hidden" };
const OFFERED: MachineWakeStatus = { phase: "offered" };

/** Whether a machine that is asleep would look like this; a first connection attempt is not yet. */
const mayBeAsleep = (connection: EnvironmentConnectionPresentation | null): boolean =>
  connection !== null &&
  (connection.phase === "offline" ||
    connection.phase === "error" ||
    connection.phase === "reconnecting") &&
  connection.awaitingApproval !== true &&
  connection.signInMissing !== true;

/** Turning on a sleeping machine through a connected one linked to it on the same network. */
export function createMachineWakeAtoms<R, E, SE, RE>(input: {
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
  readonly connectionAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentConnectionPresentation | null>;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, SE>>;
  readonly peerLinks: Pick<
    ReturnType<typeof createPeerLinkEnvironmentAtoms<R, E>>,
    "list" | "wake"
  >;
  readonly retryNow: AtomCommand<EnvironmentId, void, RE>;
}) {
  /**
   * The connected environment that can wake this one. Reads links only while watched, since
   * listing them asks every linked machine whether it answers.
   */
  const routeAtom = Atom.family((targetId: EnvironmentId) =>
    Atom.make((get): EnvironmentId | null => {
      for (const [hostId, host] of get(input.presentationsAtom)) {
        if (
          hostId === targetId ||
          host.connection.phase !== "connected" ||
          !offersLinkedEnvironments(host.serverConfig)
        ) {
          continue;
        }
        const session = AsyncResult.getOrElse(get(input.sessionStateAtom(hostId)), () => null);
        if (
          session === null ||
          !sessionGrantsScope(session, AuthAccessReadScope) ||
          !get(input.peerLinks.wake.permissionAtom(hostId))
        ) {
          continue;
        }
        const links = AsyncResult.getOrElse(
          get(input.peerLinks.list({ environmentId: hostId, input: {} })),
          () => null,
        );
        if (links?.links.some((link) => link.environmentId === targetId && link.canWake === true)) {
          return hostId;
        }
      }
      return null;
    }).pipe(Atom.withLabel(`machine-wake:route:${targetId}`)),
  );

  // Kept alive so leaving the screen and coming back still shows the wake under way.
  const attemptAtom = Atom.family((targetId: EnvironmentId) =>
    Atom.make<WakeAttempt | null>(null).pipe(
      Atom.keepAlive,
      Atom.withLabel(`machine-wake:attempt:${targetId}`),
    ),
  );

  const statusAtom = Atom.family((targetId: EnvironmentId) =>
    Atom.make((get): MachineWakeStatus => {
      const connection = get(input.connectionAtom(targetId));
      if (connection === null || connection.phase === "connected") return HIDDEN;
      const attempt = get(attemptAtom(targetId));
      if (attempt?.phase === "sending" || attempt?.phase === "waking") return attempt;
      if (!mayBeAsleep(connection) || get(routeAtom(targetId)) === null) return HIDDEN;
      return attempt ?? OFFERED;
    }).pipe(Atom.withLabel(`machine-wake:status:${targetId}`)),
  );

  /** Asks to reconnect until the machine answers, since its reconnect backoff can be minutes long. */
  const follow = Effect.fn("MachineWake.follow")(function* (
    registry: AtomRegistry.AtomRegistry,
    targetId: EnvironmentId,
    attempt: WakeAttempt,
  ) {
    const attempts = attemptAtom(targetId);
    const settled = AtomRegistry.toStream(registry, input.connectionAtom(targetId)).pipe(
      Stream.filter((connection) => connection === null || connection.phase === "connected"),
      Stream.runHead,
      Effect.tap(() => Effect.sync(() => registry.set(attempts, null))),
    );
    const retry = Effect.gen(function* () {
      let elapsed = 0;
      for (const delay of RECONNECT_AFTER_WAKE_MS) {
        yield* Effect.sleep(delay - elapsed);
        elapsed = delay;
        yield* input.retryNow.run(registry, targetId).pipe(Effect.ignore, Effect.forkChild);
      }
      yield* Effect.sleep(WAKE_TIMEOUT_MS - elapsed);
      if (registry.get(attempts) === attempt) registry.set(attempts, { phase: "unanswered" });
      // A machine that answers late still clears the notice.
      return yield* Effect.never;
    });
    const replaced = AtomRegistry.toStream(registry, attempts).pipe(
      Stream.filter((current) => current !== attempt && current?.phase !== "unanswered"),
      Stream.runHead,
    );
    yield* Effect.raceAllFirst([settled, retry, replaced]);
  });

  /** Resolves once the packet is sent, or `false` when nothing can send it or one is under way. */
  const wake: AtomCommand<
    EnvironmentId,
    boolean,
    Effect.Error<ReturnType<typeof input.peerLinks.wake.run>>
  > = {
    label: "machine-wake",
    run: Effect.fn("MachineWake.wake")(function* (registry, targetId) {
      const attempts = attemptAtom(targetId);
      const route = registry.get(routeAtom(targetId));
      const current = registry.get(attempts)?.phase;
      if (route === null || current === "sending" || current === "waking") return false;
      registry.set(attempts, { phase: "sending" });
      yield* input.peerLinks.wake
        .run(registry, { environmentId: route, input: { environmentId: targetId } })
        .pipe(
          Effect.tapError((error) =>
            Effect.sync(() => registry.set(attempts, { phase: "failed", error })),
          ),
          Effect.onInterrupt(() => Effect.sync(() => registry.set(attempts, null))),
        );
      const attempt: WakeAttempt = {
        phase: "waking",
        startedAt: yield* Clock.currentTimeMillis,
      };
      registry.set(attempts, attempt);
      yield* follow(registry, targetId, attempt).pipe(Effect.forkDetach);
      return true;
    }),
  };

  return { routeAtom, statusAtom, wake };
}

/** What a machine's row says about its wake, or null when there is nothing to add to its status. */
export function machineWakeText(
  status: MachineWakeStatus,
  now: number,
  resolve: M = mSource,
): string | null {
  switch (status.phase) {
    case "hidden":
    case "offered":
      return null;
    case "sending":
      return resolve(msg("Sending the wake signal…"));
    case "waking":
      return resolve(
        msg`Turning on… ${{ elapsed: formatWholeSecondsDuration(now - status.startedAt, resolve) }}`,
      );
    case "unanswered":
      return resolve(msg("No answer after 2 minutes"));
    case "failed":
      return (
        thrownErrorMessage(status.error, resolve) ?? resolve(msg("The wake packet was not sent."))
      );
  }
}

/** The wake button's label while it can be pressed, or null when the row has none. */
export function machineWakeAction(status: MachineWakeStatus, resolve: M = mSource): string | null {
  switch (status.phase) {
    case "offered":
      return resolve(msg({ context: "button, starts a computer that is asleep" })`Turn on`);
    case "unanswered":
    case "failed":
      return resolve(msg("Try again"));
    default:
      return null;
  }
}
